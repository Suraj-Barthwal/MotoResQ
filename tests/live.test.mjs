// Live tracking, chat, sharing, photos and ratings, against the real Supabase Realtime and Storage services.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { createClient } from '@supabase/supabase-js'
import { account, API, crew, database, SUPABASE, until } from './helpers.mjs'

const spot = { lat: 30.3780, lng: 78.0850 }, base = { lat: 30.3700, lng: 78.0780 }
let db
const made = [], clients = []
before(async () => { db = await database() })
after(async () => {
  await db.query('update public.providers set online = false where id = any($1)', [made.map((p) => p.id)])
  await db.query("update public.trips set status = 'cancelled_by_customer', ended_at = now() where private.trip_is_open(status) and provider_id = any($1)", [made.map((p) => p.id)])
  await Promise.all(clients.map((c) => c.realtime.disconnect()))
  await db.end()
})

const client = (who) => {
  const c = createClient(SUPABASE, 'sb_publishable_local', { auth: { persistSession: false }, accessToken: async () => who.token })
  clients.push(c)
  return c
}
/** Listens like the app does and remembers what arrives, and when. */
async function listen(who, topic) {
  const heard = []
  const c = client(who)
  await c.realtime.setAuth()
  const status = await new Promise((done) => c.channel(topic, { config: { private: true } })
    .on('broadcast', { event: '*' }, (m) => heard.push({ event: m.event, at: Date.now(), ...m.payload }))
    .subscribe((s, e) => { if (s !== 'CLOSED') done(e && s !== 'CHANNEL_ERROR' ? e.message : s) }))
  return { heard, status, next: (event, ok = () => true, seconds = 5) => until(`${event} arrives on ${topic}`, async () => heard.find((h) => h.event === event && ok(h)), seconds) }
}
async function job({ drivers = 1, name = 'Live Pump' } = {}) {
  const p = await crew(db, name, base, { drivers })
  made.push(p)
  const c = await account('Asha')
  await c.call('PATCH', '/v1/me', { phone: '+91 98765 43210' })
  const t = await c.call('POST', '/v1/trips', { service_id: 'fuel', item_id: 'petrol', quantity: 3, ...spot, payment_method: 'cash', provider_id: p.id }, { 'Idempotency-Key': randomUUID() })
  assert.equal(t.status, 201, JSON.stringify(t.body))
  const id = t.body.id
  const offer = (await p.owner.call('GET', '/v1/provider/offers')).body.offers[0]
  assert.equal((await p.owner.call('POST', `/v1/offers/${offer.id}/accept`)).status, 200)
  const give = (d) => p.owner.call('POST', `/v1/trips/${id}/driver`, { driver_id: d.driverId })
  assert.equal((await give(p.drivers[0])).status, 200)
  const go = async (to, extra = {}) => { const r = await p.drivers[0].call('POST', `/v1/trips/${id}/advance`, { to, ...extra }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body }
  const seen = (who = c) => who.call('GET', `/v1/trips/${id}`).then((r) => r.body)
  return { id, c, p, d: p.drivers[0], give, go, seen }
}
const send = (d, at, more = {}) => d.call('POST', '/v1/driver/locations', { positions: [{ ...at, recorded_at: new Date().toISOString(), accuracy_m: 8, ...more }] })
const decode = (s) => { const out = []; let i = 0, a = 0, b = 0; const n = () => { let v = 0, k = 0, c; do { c = s.charCodeAt(i++) - 63; v |= (c & 31) << k; k += 5 } while (c >= 32); return v & 1 ? ~(v >> 1) : v >> 1 }; while (i < s.length) { a += n(); b += n(); out.push({ lat: a / 1e5, lng: b / 1e5 }) } return out }
/** The driver cannot have jumped, so tests that move far say that the last fix is a while ago. */
const later = (d) => db.query("update public.driver_locations set received_at = now() - interval '10 minutes', recorded_at = now() - interval '10 minutes' where driver_id = $1", [d.driverId])

test('the driver moves and the customer and provider see it within 2 seconds, nobody else does', async () => {
  const { id, c, p, d, go } = await job()
  const [cust, prov, spy] = await Promise.all([listen(c, `user:${c.id}`), listen(p.owner, `provider:${p.id}`), listen(await account('spy'), `user:${c.id}`)])
  assert.equal(cust.status, 'SUBSCRIBED')
  assert.equal(prov.status, 'SUBSCRIBED')
  assert.notEqual(spy.status, 'SUBSCRIBED')
  await go('en_route_to_pickup')
  assert.equal((await cust.next('changed', (h) => h.status === 'en_route_to_pickup')).trip_id, id)
  await go('picked_up')
  await go('en_route_to_customer')
  const route = (await d.call('GET', `/v1/trips/${id}/route`)).body
  const line = decode(route.polyline)
  assert.ok(line.length > 5 && route.steps.length >= 2, JSON.stringify(route.steps))
  assert.equal(route.steps.at(-1).turn, 'arrive')
  assert.equal(route.steps.at(-1).at_m, route.total_m)
  assert.deepEqual((await c.call('GET', `/v1/trips/${id}/route`)).body.steps, [])

  let last = Infinity
  const delays = []
  // Points about 200 m apart, as after half a minute of driving.
  const metres = (a, b) => Math.hypot((a.lat - b.lat) * 111195, (a.lng - b.lng) * 111195 * Math.cos(a.lat * Math.PI / 180))
  const stops = [0]
  line.forEach((p, i) => { if (metres(p, line[stops.at(-1)]) > 200) stops.push(i) })
  for (const i of stops.slice(1, 6)) {
    const from = Date.now()
    const r = await send(d, line[i], { heading: 42 })
    assert.equal(r.status, 200)
    const got = await cust.next('position', (h) => Math.abs(h.lat - line[i].lat) < 1e-6 && h.at >= from)
    await prov.next('position', (h) => Math.abs(h.lat - line[i].lat) < 1e-6)
    delays.push(got.at - from)
    assert.ok(got.at - from < 2000, `${got.at - from} ms`)
    assert.equal(got.heading, 42)
    assert.ok(got.distance_m < last, `${got.distance_m} after ${last}`)
    last = got.distance_m
  }
  console.log(`# position to customer: ${delays.join(', ')} ms`)
  assert.deepEqual(spy.heard, [])
  // The same facts without Realtime, for whoever has just opened or refreshed the page.
  const v = await (await c.call('GET', `/v1/trips/${id}`)).body
  assert.equal(v.live.distance_m, last)
  assert.ok(v.eta_seconds <= v.live.eta_seconds)
})

test('leaving the route brings a new one; one bad reading does not', async () => {
  const { id, c, d, go } = await job()
  for (const s of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer']) await go(s)
  const first = (await c.call('GET', `/v1/trips/${id}/route`)).body
  const away = { lat: base.lat - 0.012, lng: base.lng - 0.012 }
  await later(d)
  assert.equal((await send(d, away)).body.live.route_version, first.route_version, 'one reading is not enough')
  const now = (await send(d, away)).body.live
  assert.ok(now.route_version > first.route_version)
  const second = (await c.call('GET', `/v1/trips/${id}/route`)).body
  assert.notEqual(second.polyline, first.polyline)
  // A jump no vehicle could make is not believed.
  await send(d, { lat: 30.29, lng: 78.00 })
  const { rows } = await db.query('select extensions.st_y(location::extensions.geometry) as lat from public.driver_locations where driver_id = $1', [d.driverId])
  assert.ok(Math.abs(rows[0].lat - away.lat) < 1e-6)
})

test('positions queued without signal fill in the trace, thinned out, and only the newest counts as now', async () => {
  const { id, c, d, go, seen } = await job()
  await go('en_route_to_pickup')
  await db.query("update public.trips set accepted_at = now() - interval '10 minutes' where id = $1", [id])
  await later(d)
  const t0 = Date.now() - 5 * 60000
  const queue = Array.from({ length: 60 }, (_, i) => ({ lat: base.lat + i * 1e-5, lng: base.lng, recorded_at: new Date(t0 + i * 5000).toISOString() }))
  const post = () => d.call('POST', '/v1/driver/locations', { positions: [{ lat: 'x' }, ...queue] })
  assert.equal((await post()).status, 200)
  const count = async () => Number((await db.query('select count(*) from public.trip_locations where trip_id = $1', [id])).rows[0].count)
  const kept = await count()
  assert.ok(kept >= 18 && kept <= 22, String(kept))
  await post()
  assert.equal(await count(), kept, 'sending the queue again adds nothing')
  assert.ok(Math.abs((await seen()).live.lat - queue.at(-1).lat) < 1e-6)
  // Lost signal: the time to arrival stops instead of running down to zero.
  await db.query("update public.driver_locations set received_at = now() - interval '5 minutes' where driver_id = $1", [d.driverId])
  await db.query("update public.trip_live set updated_at = now() - interval '5 minutes', eta_seconds = 400 where trip_id = $1", [id])
  const v = await seen()
  assert.equal(v.eta_seconds, 370)
  assert.ok(v.live.seconds_ago >= 299)
  assert.ok(c.id)
})

test('someone who leaves the trip stops receiving it', async () => {
  const { id, c, p, give, go } = await job({ drivers: 2 })
  const [one, two] = p.drivers
  const [old, fresh] = await Promise.all([listen(one, `user:${one.id}`), listen(two, `user:${two.id}`)])
  assert.equal((await give(two)).status, 200)
  await old.next('changed', (h) => h.trip_id === id)
  await fresh.next('changed', (h) => h.status === 'driver_assigned')
  const before = old.heard.length
  await two.call('POST', `/v1/trips/${id}/advance`, { to: 'en_route_to_pickup' })
  await c.call('POST', `/v1/trips/${id}/messages`, { body: 'My flat number is 12', client_id: randomUUID() })
  await fresh.next('message')
  assert.equal(old.heard.length, before)
  assert.equal((await one.call('GET', `/v1/trips/${id}/messages`)).status, 404)
  assert.equal((await one.call('GET', `/v1/trips/${id}/route`)).status, 404)
  assert.ok(go)
})

test('chat reaches the other side once, in any script, and closes with the trip', async () => {
  const { id, c, d, p } = await job()
  const [cust, drv] = await Promise.all([listen(c, `user:${c.id}`), listen(d, `user:${d.id}`)])
  const key = randomUUID()
  const say = (who, body, client_id = randomUUID()) => who.call('POST', `/v1/trips/${id}/messages`, { body, client_id })
  const [a, b] = [await say(c, 'पेट्रोल पंप के सामने <b>', key), await say(c, 'पेट्रोल पंप के सामने <b>', key)]
  assert.deepEqual([a.status, b.status, a.body.id === b.body.id], [201, 200, true])
  const got = await drv.next('message')
  assert.deepEqual([got.message.body, got.message.from], ['पेट्रोल पंप के सामने <b>', 'customer'])
  await say(d, 'Two minutes')
  assert.equal((await cust.next('message', (h) => h.message.from === 'driver')).message.body, 'Two minutes')
  assert.deepEqual((await p.owner.call('GET', `/v1/trips/${id}/messages`)).body.messages.map((m) => m.from), ['customer', 'driver'])
  assert.equal(drv.heard.filter((h) => h.event === 'message' && h.message.from === 'customer').length, 1)
  for (const bad of [{}, { body: '  ', client_id: key }, { body: 'x'.repeat(1001), client_id: randomUUID() }, { body: 'x', client_id: 'a' }]) assert.equal((await c.call('POST', `/v1/trips/${id}/messages`, bad)).status, 422)
  assert.equal((await say(await account('stranger'), 'hello')).status, 404)
  await c.call('POST', `/v1/trips/${id}/cancel`, {})
  assert.equal((await say(c, 'late')).body.error.code, 'chat_closed')
})

test('a share link shows little, expires, and can be stopped', async () => {
  const { id, c, d, go, seen } = await job()
  await go('en_route_to_pickup')
  await d.call('POST', '/v1/driver/locations', { positions: [{ ...base, recorded_at: new Date().toISOString() }] })
  assert.equal((await d.call('POST', `/v1/trips/${id}/share`)).status, 404)
  const link = await c.call('POST', `/v1/trips/${id}/share`)
  assert.equal(link.status, 201)
  const token = link.body.url.split('#')[1]
  assert.match(link.body.url, /\/share#[\w-]{43}$/)
  const view = async (t = token) => { const r = await fetch(`${API}/v1/share/view`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) }); return { status: r.status, body: await r.json() } }
  const v = await view()
  assert.equal(v.status, 200)
  assert.equal(v.body.driver.plate, 'UK07ZZ0000')
  assert.ok(v.body.live.polyline && v.body.live.eta_seconds > 0)
  const pin = (await seen()).pin
  for (const secret of ['+91', pin, 'paise', 'note', c.id, id]) assert.ok(!JSON.stringify(v.body).replace(/"(lat|lng|polyline\w*|heading|eta_seconds|distance_m)":("[^"]*"|[\d.-]+)/g, '').includes(secret), secret)
  assert.equal((await view('x'.repeat(43))).status, 404)
  assert.equal((await db.query("select 1 from public.share_links where token_hash = decode(encode(convert_to($1, 'utf8'), 'hex'), 'hex')", [token])).rowCount, 0)
  await db.query("update public.share_links set expires_at = now() - interval '1 second' where trip_id = $1", [id])
  assert.equal((await view()).status, 404)
  const again = (await c.call('POST', `/v1/trips/${id}/share`)).body.url.split('#')[1]
  assert.equal((await view(again)).status, 200)
  await c.call('DELETE', `/v1/trips/${id}/share`)
  assert.equal((await view(again)).status, 404)
  // Once it is over the page says so and shows no places.
  const last = (await c.call('POST', `/v1/trips/${id}/share`)).body.url.split('#')[1]
  await c.call('POST', `/v1/trips/${id}/cancel`, {})
  const end = (await view(last)).body
  assert.deepEqual([end.status, end.at, end.live, end.driver], ['cancelled_by_customer', null, null, null])
  assert.equal((await c.call('POST', `/v1/trips/${id}/share`)).status, 409)
})

test('photos are private, belong to their owner, and open only for people on the trip', async () => {
  const { id, c, d, p, go, seen } = await job()
  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
  const up = (who, path, bucket = 'trip-photos') => client(who).storage.from(bucket).upload(path, jpg, { contentType: 'image/jpeg' })
  const mine = `${c.id}/${randomUUID()}.jpg`, theirs = `${d.id}/${randomUUID()}.jpg`, face = `${d.id}/${randomUUID()}.jpg`
  for (const r of await Promise.all([up(c, mine), up(d, theirs), up(d, face, 'avatars')])) assert.equal(r.error, null)
  assert.ok((await up(c, `${d.id}/x.jpg`)).error, 'not into another folder')
  assert.ok((await client(c).storage.from('trip-photos').upload(`${c.id}/a.svg`, '<svg/>', { contentType: 'image/svg+xml' })).error, 'pictures only')
  assert.ok((await client(c).storage.from('trip-photos').download(mine)).error, 'no reading without a signed link')

  const put = (who, path) => who.call('POST', `/v1/trips/${id}/photo`, { path })
  assert.equal((await put(c, mine)).body.photos.problem, true)
  assert.equal((await put(c, theirs)).status, 422)
  assert.equal((await put(c, `${c.id}/${randomUUID()}.jpg`)).status, 422)
  assert.equal((await put(c, `${c.id}/../${theirs}`)).status, 422)
  assert.equal((await put(d, theirs)).status, 409, 'too early for a proof photo')
  assert.equal((await d.call('PUT', '/v1/driver/photo', { path: face })).status, 200)
  const see = async (who) => (await who.call('GET', `/v1/trips/${id}/photos`)).body
  const v = await see(d)
  assert.equal(v.proof, null)
  for (const url of [v.problem, v.driver]) {
    const r = await fetch(url)
    assert.equal(r.status, 200, url)
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), jpg)
  }
  assert.equal((await fetch(v.problem.replace(/token=.*/, 'token=x'))).ok, false)
  assert.equal((await (await account('stranger')).call('GET', `/v1/trips/${id}/photos`)).status, 404)
  const pin = (await seen()).pin
  for (const s of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived']) await go(s)
  await go('in_service', { pin })
  assert.equal((await put(d, theirs)).status, 200)
  await go('completed')
  assert.equal((await see(p.owner)).problem, null, 'the place is private again')
  assert.ok((await see(c)).proof)
})

test('both sides rate once, and the driver sees the day', async () => {
  const { id, c, d, p, go, seen } = await job()
  const rate = (who, stars, comment) => who.call('POST', `/v1/trips/${id}/ratings`, { stars, ...(comment ? { comment } : {}) })
  assert.equal((await rate(c, 5)).status, 409)
  const pin = (await seen()).pin
  for (const s of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived']) await go(s)
  await go('in_service', { pin })
  const end = await go('completed')
  assert.equal((await rate(c, 4.5)).status, 422)
  assert.equal((await rate(c, 6)).status, 422)
  assert.equal((await rate(c, 4, 'Quick')).body.my_stars, 4)
  await rate(c, 1)
  assert.equal((await rate(d, 5)).body.my_stars, 5)
  const v = await seen()
  assert.deepEqual([v.my_stars, v.provider.rating, v.driver.rating, v.driver.rating_count], [4, 4, 4, 1])
  assert.deepEqual((await db.query('select rating_sum, rating_count from public.profiles where id = $1', [c.id])).rows[0], { rating_sum: 5, rating_count: 1 })
  assert.equal((await rate(await account('stranger'), 1)).status, 404)
  const day = (await d.call('GET', '/v1/driver/today')).body
  assert.deepEqual([day.jobs, day.cash_paise], [1, end.total_paise])
  // Once it is over, nobody learns where it was or how to call.
  assert.deepEqual([v.live, v.driver.phone], [null, null])
  assert.deepEqual([(await seen(p.owner)).lat, (await seen(p.owner)).customer.phone], [null, null])
})

test('a rough reading keeps the driver present but never moves them', async () => {
  const p = await crew(db, 'Rough Pump', { lat: 30.3245, lng: 78.0418 })
  made.push(p)
  const d = p.drivers[0], good = { lat: 30.2653, lng: 78.0085 }
  await later(d)
  assert.equal((await send(d, good)).status, 200)
  const where = async () => (await db.query('select extensions.st_y(location::extensions.geometry) as lat, accuracy_m, received_at from public.driver_locations where driver_id = $1', [d.driverId])).rows[0]
  const before = await where()
  assert.equal((await send(d, { lat: 30.3237, lng: 78.0098 }, { accuracy_m: 6000 })).status, 200)
  const after = await where()
  assert.equal(after.lat, good.lat)
  assert.equal(after.accuracy_m, 8)
  assert.ok(after.received_at > before.received_at)
})
