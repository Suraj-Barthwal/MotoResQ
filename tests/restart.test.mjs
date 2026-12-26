// Kills the server without warning during an offer and checks that nothing is lost.
// Starts its own copy, so stop the normal server first: both would work through the same deadlines.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { account, API, card, crew, database, stripe, until } from './helpers.mjs'

const root = new URL('..', import.meta.url)
const settings = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]))
const program = process.env.SERVER_BINARY ?? 'server/build/motoresq_server' + (process.platform === 'win32' ? '.exe' : '')
const alive = () => fetch(`${API}/ready`).then((r) => r.ok, () => false)
let server, db, a, b
async function start(extra = {}) {
  server = spawn(program, { cwd: root, env: { ...process.env, ...settings, DEMO_MODE: 'false', ...extra }, stdio: 'ignore' })
  await until('the server is ready', alive)
}
async function kill() {
  if (server.exitCode !== null || server.signalCode !== null) return
  const gone = new Promise((r) => server.once('exit', r))
  server.kill('SIGKILL')
  await gone
}

/** Ends every trip by hand. The server would withdraw the offers too; a pump with one waiting counts as busy. */
async function clear() {
  await db.query("update public.trip_offers set status = 'withdrawn' where status = 'pending'")
  await db.query("update public.trips set status = 'cancelled_by_customer', ended_at = now() where private.trip_is_open(status)")
}

before(async () => {
  assert.equal(await alive(), false, 'Stop the server first; this test starts its own')
  await start()
  db = await database()
  await db.query("update public.providers set online = false where name in ('First Pump', 'Second Pump')") // left by a run that was cut short
  ;[a, b] = await Promise.all([crew(db, 'First Pump', { lat: 30.3790, lng: 78.0860 }), crew(db, 'Second Pump', { lat: 30.3700, lng: 78.0780 })])
})
after(async () => {
  await db.query('update public.providers set online = false where id = any($1)', [[a.id, b.id]])
  await db.query("update public.platform_settings set value = '30' where key = 'offer_seconds'")
  await db.end()
  await kill()
})

test('an offer and its deadline survive a crash', async () => {
  await db.query("update public.platform_settings set value = '4' where key = 'offer_seconds'")
  const c = await account('customer')
  const t = (await c.call('POST', '/v1/trips', { service_id: 'fuel', item_id: 'petrol', quantity: 2, lat: 30.3780, lng: 78.0850, payment_method: 'cash', provider_id: a.id }, { 'Idempotency-Key': randomUUID() })).body
  assert.equal(t.status, 'offered')
  await kill()
  await new Promise((r) => setTimeout(r, 4500)) // the deadline passes while nothing is running
  await start()
  const o = await until('the next pump is asked', async () => (await b.owner.call('GET', '/v1/provider/offers')).body.offers?.find((x) => x.trip_id === t.id))
  assert.equal((await b.owner.call('POST', `/v1/offers/${o.id}/accept`)).status, 200)

  // An accepted job is still there after another crash, and the work goes on.
  assert.equal((await b.owner.call('POST', `/v1/trips/${t.id}/driver`, {})).body.status, 'driver_assigned')
  await kill()
  await start()
  assert.equal((await c.call('GET', '/v1/trips/active')).body.trip.provider.name, 'Second Pump')
  assert.equal((await b.drivers[0].call('POST', `/v1/trips/${t.id}/advance`, { to: 'en_route_to_pickup' })).status, 200)
})

test('a search interrupted before its first offer is picked up', async () => {
  const c = await account('customer')
  await clear()
  await a.drivers[0].here(); await b.drivers[0].here()
  // Exactly what the table looks like when the server dies between saving the request and making an offer.
  const { rows: [t] } = await db.query(`insert into public.trips (code, customer_id, city_id, service_id, item_id, quantity, location, quote, total_paise, commission_bps, payment_method, pin, search_deadline, idempotency_key)
    values (upper(substr(md5(random()::text), 1, 6)), $1, 'dehradun', 'fuel', 'petrol', 2, extensions.st_point(78.0850, 30.3780, 4326)::extensions.geography, '{}', 50000, 1500, 'cash', '1234', now() + interval '5 minutes', $2) returning id`, [c.id, randomUUID()])
  await until('it is offered', async () => (await c.call('GET', `/v1/trips/${t.id}`)).body.status === 'offered')
})

test('payments continue after a crash at the worst moments, and each happens once', async () => {
  await clear()
  await a.drivers[0].here()
  const c = await account('customer')
  const see = async () => (await c.call('GET', `/v1/trips/${t.id}`)).body
  const t = (await c.call('POST', '/v1/trips', { service_id: 'fuel', item_id: 'petrol', quantity: 2, lat: 30.3780, lng: 78.0850, payment_method: 'card', provider_id: a.id }, { 'Idempotency-Key': randomUUID() })).body
  const paying = await c.call('POST', `/v1/trips/${t.id}/payment`, {}), secret = paying.body.client_secret
  assert.ok(secret, JSON.stringify([t, paying]))
  await kill()
  await card(secret) // the bank agrees while the server is down
  await start()
  await until('the repeated webhook starts the search', async () => (await see()).status === 'offered')
  const o = (await a.owner.call('GET', '/v1/provider/offers')).body.offers.find((x) => x.trip_id === t.id)
  await a.owner.call('POST', `/v1/offers/${o.id}/accept`)
  await a.owner.call('POST', `/v1/trips/${t.id}/driver`, {})
  for (const to of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived']) await a.drivers[0].call('POST', `/v1/trips/${t.id}/advance`, { to })
  await a.drivers[0].call('POST', `/v1/trips/${t.id}/advance`, { to: 'in_service', pin: (await see()).pin })
  await stripe('fault', { match: '/capture', drop: true, times: 2 }) // charged, but the answer never reaches us
  assert.equal((await a.drivers[0].call('POST', `/v1/trips/${t.id}/advance`, { to: 'completed' })).body.status, 'completed')
  await new Promise((r) => setTimeout(r, 1200))
  await kill()
  await stripe('reset')
  await start()
  const done = await until('it is paid', async () => { const x = await see(); return x.payment.state === 'paid' && x })
  const { rows } = await db.query('select gateway_payment_id, captured_paise from public.payments where trip_id = $1', [t.id])
  assert.equal(rows.length, 1)
  assert.equal((await stripe('money', { intent: rows[0].gateway_payment_id })).customer_paid, done.total_paise)
  assert.equal(Number(rows[0].captured_paise), done.total_paise)
})

test('without payment keys the app offers cash only', async () => {
  await kill()
  await start({ STRIPE_SECRET_KEY: '' })
  assert.equal((await (await fetch(`${API}/v1/services`)).json()).cards, false)
  const c = await account('customer')
  const r = await c.call('POST', '/v1/trips', { service_id: 'fuel', item_id: 'petrol', quantity: 2, lat: 30.3780, lng: 78.0850, payment_method: 'card' }, { 'Idempotency-Key': randomUUID() })
  assert.equal(r.body.error.code, 'card_unavailable')
})
