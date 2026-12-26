// The public demo's server: a guest can do the whole customer side, nothing else is open, and it never runs on the real database.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { API, database, env, guest, serve, start } from './demo-site.mjs'

const at = { lat: 30.3245, lng: 78.0418 }
let stop, db
const until = async (what, check, seconds = 40) => { for (const end = Date.now() + seconds * 1000; ;) { const v = await check(); if (v) return v; assert.ok(Date.now() < end, `Timed out waiting for ${what}`); await new Promise((ok) => setTimeout(ok, 250)) } }
const pay = (what, body) => fetch(`${API}/demo-pay/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
before(async () => { stop = await start(); db = await database() })
after(async () => { await db.end(); stop() })

test('a guest asks, pays with a pretend card, gets a receipt and rates; own words are not kept', async () => {
  const g = await guest()
  const { providers } = (await g.call('GET', `/v1/providers/nearby?service_id=fuel&item_id=petrol&quantity=3&lat=${at.lat}&lng=${at.lng}`)).body
  assert.ok(providers.length && providers.every((p) => p.is_demo))
  const t = await g.call('POST', '/v1/trips', { service_id: 'fuel', item_id: 'petrol', quantity: 3, ...at, payment_method: 'card', provider_id: providers[0].id, note: 'call me on 9876543210' }, { 'Idempotency-Key': randomUUID() })
  assert.equal(t.status, 201, JSON.stringify(t.body))
  const p = await g.call('POST', `/v1/trips/${t.body.id}/payment`, {})
  assert.equal(p.status, 200, JSON.stringify(p.body))
  assert.equal((await pay('confirm', { client_secret: p.body.client_secret, card: '4242424242424242' })).status, 422)
  assert.equal((await pay('confirm', { client_secret: p.body.client_secret, card: '4000003560000008' })).status, 200)
  await g.call('POST', `/v1/trips/${t.body.id}/payment/check`, {})
  const done = await until('the demo driver to finish', async () => { const x = (await g.call('GET', `/v1/trips/${t.body.id}`)).body; return x.status === 'completed' && x })
  const receipt = await until('the receipt', async () => { const r = await g.call('GET', `/v1/trips/${t.body.id}/receipt`); return r.status === 200 && r.body.paid_paise && r.body })
  assert.equal(receipt.paid_paise, done.total_paise)
  assert.equal((await g.call('POST', `/v1/trips/${t.body.id}/ratings`, { stars: 5, comment: 'my own words' })).status, 200)
  const kept = (await db.query('select t.note, (select max(comment) from public.ratings r where r.trip_id = t.id) as comment from public.trips t where id = $1', [t.body.id])).rows[0]
  assert.deepEqual(kept, { note: null, comment: null })
})

test('everything but the customer side is closed', async () => {
  const g = await guest()
  const id = randomUUID()
  for (const [method, path, body] of [['POST', '/v1/provider', {}], ['PATCH', '/v1/me', { full_name: 'x' }], ['POST', '/v1/me/vehicles', {}], ['POST', '/v1/invites/accept', {}], ['GET', '/v1/admin/users'], ['POST', `/v1/admin/users/${id}/admin`, {}], ['PUT', '/v1/driver/online', { online: true }],
    ['POST', `/v1/trips/${id}/messages`, {}], ['POST', `/v1/trips/${id}/photo`, {}], ['POST', `/v1/trips/${id}/report`, {}], ['POST', `/v1/trips/${id}/advance`, {}], ['POST', '/v1/push-subscriptions', {}], ['GET', '/v1/provider/offers']]) {
    const r = await g.call(method, path, body)
    assert.deepEqual([path, r.status, r.body.error.code], [path, 403, 'demo_closed'])
  }
  for (const what of ['fault', 'hooks', 'ready', '..%2F_test%2Ffault', 'x']) assert.ok([403, 404].includes((await pay(what, {})).status), what)
  assert.equal((await fetch(`${API}/_test/fault`, { method: 'POST' })).status, 404)
  const js = await fetch(`${API}/demo-pay/stripe.js`)
  assert.match(js.headers.get('content-type'), /javascript/)
  assert.ok((await js.text()).includes(`"${API}/demo-pay"`))
  // Guests cannot see each other's trips.
  const other = (await db.query('select id from public.trips limit 1')).rows[0]
  assert.equal((await g.call('GET', `/v1/trips/${other.id}`)).status, 404)
})

test('the reset erases every visitor and restores the providers', async () => {
  await guest()
  await db.query('update public.providers set online = false; update public.provider_items set stock = 0')
  await db.query('select private.demo_reset()')
  const n = (await db.query(`select (select count(*) from auth.users)::int as users, (select count(*) from public.profiles)::int as profiles, (select count(*) from public.trips)::int as trips, (select count(*) from public.payments)::int as payments,
    (select count(*) from public.providers where online)::int as online, (select min(stock) from public.provider_items)::int as stock`)).rows[0]
  assert.ok(n.online > 10)
  assert.deepEqual({ ...n, online: 0 }, { users: 0, profiles: 0, trips: 0, payments: 0, online: 0, stock: 500 })
})

test('a demo server refuses the real database, and a normal server refuses the demo one', async () => {
  const real = env().DATABASE_URL
  const ends = (more) => new Promise((ok) => { const s = serve({ PORT: '8789', ...more }, 'pipe'); let text = ''; s.stdout.on('data', (d) => { text += d }); s.stderr.on('data', (d) => { text += d }); const t = setTimeout(() => { s.kill('SIGKILL'); ok({ code: 'still running', text }) }, 8000); s.on('exit', (code) => { clearTimeout(t); ok({ code, text }) }) })
  const [a, b] = await Promise.all([ends({ DATABASE_URL: real }), ends({ APP_ENV: 'development', PORT: '8790' })])
  assert.deepEqual([a.code, b.code], [1, 1])
  assert.match(a.text, /this is not a demo database/); assert.match(b.text, /this is a demo database/)
})
