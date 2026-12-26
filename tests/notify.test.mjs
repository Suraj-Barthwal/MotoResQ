// Notifications in the app, on devices and by email. Plays the browser's push service and the mail company on this machine.
import assert from 'node:assert/strict'
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { account, crew, database, SUPABASE, until } from './helpers.mjs'

const at = { lat: 30.2450, lng: 78.0950 }, spot = { lat: 30.2460, lng: 78.0960 }
let db, pump, pushKey
const pushes = [], answers = { push: [] }, servers = []
const mailsTo = async (who) => (await (await fetch(`${SUPABASE}/mail`)).json()).filter((m) => m.to[0] === who.email && m.key)
const listen = (port, handle) => new Promise((ok) => { const s = createServer((req, res) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => handle(req, Buffer.concat(parts), res)) }); servers.push(s); s.listen(port, '127.0.0.1', () => ok(s.address().port)) })
let port

const hmac = (k, d) => createHmac('sha256', k).update(d).digest(), hkdf = (salt, ikm, info, n) => hmac(hmac(salt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, n)
/** One browser. It can read only what was encrypted for it. */
function browser() {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys()
  const auth = randomBytes(16), id = randomUUID(), endpoint = `http://127.0.0.1:${port}/push/${id}:x`
  const read = (body) => {
    const salt = body.subarray(0, 16), n = body[20], theirs = body.subarray(21, 21 + n), sealed = body.subarray(21 + n)
    const ikm = hkdf(auth, ecdh.computeSecret(theirs), Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), theirs]), 32)
    const d = createDecipheriv('aes-128-gcm', hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12))
    d.setAuthTag(sealed.subarray(-16))
    const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()])
    assert.equal(plain.at(-1), 2)
    return JSON.parse(plain.subarray(0, -1))
  }
  return { endpoint, sub: { endpoint, p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') }, got: () => pushes.filter((p) => p.url === `/push/${id}:x`).map((p) => ({ ...read(p.body), headers: p.headers })) }
}
const join = async (who) => { const b = browser(); const r = await who.call('POST', '/v1/push-subscriptions', b.sub); assert.equal(r.status, 201, JSON.stringify(r.body)); return b }
const list = async (who) => (await who.call('GET', '/v1/notifications')).body
const kinds = async (who, trip) => (await list(who)).notifications.filter((n) => n.trip_id === trip).map((n) => n.kind).reverse()
const ask = async (c, method = 'cash') => {
  const r = await c.call('POST', '/v1/trips', { service_id: 'fuel', item_id: 'petrol', quantity: 2, ...spot, payment_method: method, provider_id: pump.id }, { 'Idempotency-Key': randomUUID() })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body
}
const take = async (t) => {
  const o = await until('the offer', async () => (await pump.owner.call('GET', '/v1/provider/offers')).body.offers.find((x) => x.trip_id === t.id))
  assert.equal((await pump.owner.call('POST', `/v1/offers/${o.id}/accept`)).status, 200)
  assert.equal((await pump.owner.call('POST', `/v1/trips/${t.id}/driver`, { driver_id: pump.drivers[0].driverId })).status, 200)
}
const finish = async (c, t) => {
  const pin = (await c.call('GET', `/v1/trips/${t.id}`)).body.pin
  for (const to of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived', 'in_service', 'completed'])
    assert.equal((await pump.drivers[0].call('POST', `/v1/trips/${t.id}/advance`, { to, ...(to === 'in_service' ? { pin } : {}) })).status, 200)
}

before(async () => {
  port = await listen(0, (req, body, res) => { pushes.push({ url: req.url, headers: req.headers, body }); res.statusCode = answers.push.shift() ?? 201; res.end() })
  db = await database()
  pump = await crew(db, 'Bell & <b>Pump</b>', at)
  pushKey = (await list(pump.owner)).push_key
})
after(async () => {
  await db.query('update public.providers set online = false where id = $1', [pump.id])
  await db.end()
  servers.forEach((s) => { s.closeAllConnections(); s.close() })
})

test('each person hears what concerns them, on the list and on their device', async () => {
  const c = await account('Asha')
  const [mine, theirs, drivers] = await Promise.all([join(c), join(pump.owner), join(pump.drivers[0])])
  const t = await ask(c)
  const ring = await until('the pump’s phone rings', () => theirs.got()[0], 3)
  assert.deepEqual([ring.kind, ring.trip_id, ring.data.need, ring.data.code], ['new_request', t.id, 'Out of fuel', t.code])
  assert.ok(Number(ring.headers.ttl) <= 30 && Number(ring.headers.ttl) > 0)
  assert.deepEqual([ring.headers['content-encoding'], ring.headers.urgency], ['aes128gcm', 'high'])
  // The push service accepts only messages signed with the key the browser was given.
  const [, jwt, k] = ring.headers.authorization.match(/^vapid t=(\S+), k=(\S+)$/), [h, p, s] = jwt.split('.'), raw = Buffer.from(k, 'base64url')
  assert.equal(k, pushKey)
  const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } })
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')))
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).aud, `http://127.0.0.1:${port}`)

  await take(t); await finish(c, t)
  await until('the last message arrives', () => mine.got().some((x) => x.kind === 'completed'))
  assert.deepEqual((await kinds(c, t.id)).filter((x) => x !== 'nearly_there'), ['accepted', 'on_the_way', 'arrived', 'completed'])
  assert.deepEqual(await kinds(pump.owner, t.id), ['new_request', 'job_done'])
  assert.deepEqual(await kinds(pump.drivers[0], t.id), ['new_job'])
  assert.deepEqual(drivers.got().map((x) => x.kind), ['new_job'])
  assert.ok(!JSON.stringify([mine.got(), theirs.got(), drivers.got()]).match(/\+91|"pin"|address/)) // nothing private on a lock screen
})

test('messages reach the others, not the writer', async () => {
  const c = await account('Asha'), t = await ask(c)
  await take(t)
  await c.call('POST', `/v1/trips/${t.id}/messages`, { body: 'I am by the blue gate', client_id: randomUUID() })
  assert.equal((await kinds(c, t.id)).includes('message'), false)
  for (const who of [pump.owner, pump.drivers[0]]) {
    const n = (await list(who)).notifications.find((x) => x.trip_id === t.id && x.kind === 'message')
    assert.deepEqual(n.data, { from: 'customer', text: 'I am by the blue gate' })
  }
  await c.call('POST', `/v1/trips/${t.id}/cancel`, { fee_paise: 0 })
  assert.ok((await kinds(pump.owner, t.id)).includes('cancelled') && (await kinds(pump.drivers[0], t.id)).includes('cancelled'))
  assert.equal((await kinds(c, t.id)).includes('cancelled'), false)
})

test('the list: unread count, pages, and nobody else can touch it', async () => {
  const c = await account('Asha'), other = await account('Other')
  await db.query("insert into public.notifications (user_id, kind, created_at) select $1, 'accepted', now() - make_interval(mins => i) from generate_series(1, 45) i", [c.id])
  let page = await list(c)
  assert.deepEqual([page.notifications.length, page.unread], [20, 45])
  const seen = new Set(page.notifications.map((n) => n.id))
  await other.call('POST', '/v1/notifications/read', { up_to: page.notifications[0].id })
  assert.equal((await list(c)).unread, 45)
  await c.call('POST', '/v1/notifications/read', { up_to: page.notifications[4].id })
  assert.equal((await list(c)).unread, 4)
  while (page.next_cursor) { page = (await c.call('GET', `/v1/notifications?cursor=${page.next_cursor}`)).body; page.notifications.forEach((n) => seen.add(n.id)) }
  assert.equal(seen.size, 45)
  assert.equal((await list(other)).notifications.length, 0)
  assert.equal((await c.call('GET', "/v1/notifications?cursor=1'or")).status, 422)
})

test('devices: bad addresses refused, dead ones dropped, failures tried again, signing out stops them', async () => {
  const c = await account('Asha'), other = await account('Other'), b = browser()
  for (const endpoint of ['https://evil.test/x', 'http://169.254.169.254/latest', 'https://fcm.googleapis.com@evil.test/x']) assert.equal((await c.call('POST', '/v1/push-subscriptions', { ...b.sub, endpoint })).status, 422)
  assert.equal((await c.call('POST', '/v1/push-subscriptions', { ...b.sub, auth: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAA' })).status, 422)
  const mine = await join(c)
  const poke = () => db.query("insert into public.notifications (user_id, kind, push_at) values ($1, 'accepted', now())", [c.id])
  answers.push = [503]
  await poke()
  await until('it is tried again', () => mine.got().length === 2, 15)
  assert.equal(mine.got()[0].id, mine.got()[1].id)
  await other.call('DELETE', '/v1/push-subscriptions', { endpoint: mine.endpoint })
  assert.equal((await db.query('select 1 from public.push_subscriptions where user_id = $1', [c.id])).rowCount, 1)
  // The same browser, now used by someone else.
  assert.equal((await other.call('POST', '/v1/push-subscriptions', mine.sub)).status, 201)
  await poke(); await new Promise((r) => setTimeout(r, 2500))
  assert.equal(mine.got().length, 2)
  assert.equal((await other.call('DELETE', '/v1/push-subscriptions', { endpoint: mine.endpoint })).status, 200)
  await join(c)
  answers.push = [410]
  await poke()
  await until('the dead device is forgotten', async () => !(await db.query('select 1 from public.push_subscriptions where user_id = $1', [c.id])).rowCount)
})

test('a receipt is emailed once, also after a failure, with names made safe', async () => {
  const c = await account('mailfail'), t = await ask(c)
  await take(t); await finish(c, t)
  const of = () => mailsTo(c)
  await until('the first try', async () => (await of()).length === 1)
  await db.query("update public.emails set next_try_at = now() where trip_id = $1", [t.id])
  await until('the second try', async () => (await of()).length === 2)
  const [a, b] = await of(), paid = (await c.call('GET', `/v1/trips/${t.id}/receipt`)).body.paid_paise / 100
  assert.ok(a.key && a.key === b.key)
  assert.ok(b.subject.includes(`₹${paid.toLocaleString('en-IN')}`), b.subject)
  assert.ok(b.body.includes('Bell &amp; &lt;b&gt;Pump&lt;/b&gt;') && !b.body.includes('<b>Pump') && b.body.includes(t.code) && b.text.includes(`/trip/${t.id}/receipt`))
  await new Promise((r) => setTimeout(r, 4500))
  assert.equal((await of()).length, 2)
  assert.equal((await db.query('select status from public.emails where trip_id = $1', [t.id])).rows[0].status, 'sent')
})

test('an unpaid trip is mentioned once', async () => {
  const c = await account('Asha'), t = await ask(c, 'online')
  await take(t); await finish(c, t)
  const n = await until('the reminder', async () => (await list(c)).notifications.find((x) => x.kind === 'payment_due'))
  assert.equal(n.data.amount_paise, t.total_paise)
  await new Promise((r) => setTimeout(r, 4500))
  assert.equal((await kinds(c, t.id)).filter((x) => x === 'payment_due').length, 1)
  assert.equal((await mailsTo(c)).length, 0)
})
