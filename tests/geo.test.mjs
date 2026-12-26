import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { account, API, application, database, until } from './helpers.mjs'

const get = async (path) => {
  const r = await fetch(API + path)
  return { status: r.status, body: await r.json() }
}
const nearby = (q) => get(`/v1/providers/nearby?${new URLSearchParams(q)}`)
// A quiet spot north of the city, so demo providers do not crowd the list.
const pump = { lat: 30.3830, lng: 78.0900 }
const fuel = { service_id: 'fuel', item_id: 'petrol', quantity: 3, lat: 30.3780, lng: 78.0850 }
let db, id, driverId, driver

before(async () => {
  db = await database()
  const owner = await account('geo-owner')
  driver = await account('geo-driver')
  const p = await owner.call('POST', '/v1/provider', application({ name: 'Geo Pump', ...pump }))
  assert.equal(p.status, 201, JSON.stringify(p.body))
  id = p.body.id
  await db.query("update public.providers set status = 'approved', online = true where id = $1", [id])
  await db.query("update public.provider_items set stock = 5, price_paise = 10000 where provider_id = $1", [id])
  await db.query("insert into public.provider_items (provider_id, item_id, stock, price_paise) values ($1, 'petrol', 5, 10000) on conflict (provider_id, item_id) do update set stock = 5, price_paise = 10000", [id])
  await db.query("update public.profiles set role = 'driver' where id = $1", [driver.id])
  const d = await db.query(`insert into public.drivers (id, provider_id, user_id, display_name, phone, vehicle_kind, vehicle_label, plate, online)
    values (gen_random_uuid(), $1, $2, 'Geo', '+919876500000', 'scooter', 'Red', 'UK07ZZ0001', true) returning id`, [id, driver.id])
  driverId = d.rows[0].id
  await db.query('insert into public.driver_locations (driver_id, location, recorded_at) values ($1, extensions.st_point($2, $3, 4326)::extensions.geography, now())', [driverId, pump.lng, pump.lat])
})
after(async () => {
  await db.query('update public.providers set online = false where id = $1', [id])
  await db.end()
})
const mine = async (over = {}) => {
  const r = await nearby({ ...fuel, ...over })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body.providers.find((p) => p.id === id)
}

test('search finds landmarks and roads, and names a point', async () => {
  const s = await get('/v1/geocode?q=clock%20tower')
  assert.equal(s.body.places[0].name, 'Clock Tower')
  assert.ok((await get('/v1/geocode?q=rajpur')).body.places.some((p) => p.kind === 'road'))
  assert.deepEqual((await get('/v1/geocode?q=qqqqzz')).body.places, [])
  assert.match((await get('/v1/reverse-geocode?lat=30.3245&lng=78.0418')).body.name, /Clock Tower/)
  for (const bad of ['/v1/geocode?q=a', '/v1/geocode?q=%ff%fe', '/v1/reverse-geocode?lat=x&lng=78', '/v1/reverse-geocode?lat=nan&lng=78', '/v1/reverse-geocode'])
    assert.equal((await get(bad)).status, 422, bad)
  const far = await get('/v1/reverse-geocode?lat=28.6&lng=77.2')
  assert.equal(far.body.error.code, 'outside_service_area')
})

test('a provider is listed with an exact price that uses its own rates', async () => {
  const p = await mine()
  assert.ok(p)
  assert.equal(p.quote.items_paise, 30000)
  assert.equal(p.quote.total_paise, p.quote.base_paise + p.quote.distance_paise + p.quote.items_paise)
  assert.ok(p.quote.distance_m >= 700 && p.quote.distance_m < 5000, String(p.quote.distance_m))
  assert.ok(p.eta_seconds > 180 && p.route.length > 5)
  assert.equal(p.rating, null)
  const { body } = await nearby(fuel)
  assert.deepEqual(body.providers.map((x) => x.recommended), body.providers.map((_, i) => i === 0))
  assert.ok(!JSON.stringify(body).includes('phone'))
})

test('providers who cannot help are left out', async () => {
  assert.equal(await mine({ quantity: 6 }), undefined, 'not enough stock')
  assert.equal(await mine({ lat: 30.29, lng: 78.0 }), undefined, 'outside its service area')
  const without = async (off, on, args, why) => {
    await db.query(off, args)
    try { assert.equal(await mine(), undefined, why) } finally { await db.query(on, args) }
    assert.ok(await mine(), `${why}: back again`)
  }
  await without('update public.providers set online = false where id = $1', 'update public.providers set online = true where id = $1', [id], 'offline')
  await without("update public.providers set status = 'suspended', online = false where id = $1", "update public.providers set status = 'approved', online = true where id = $1", [id], 'suspended')
  await without('update public.drivers set online = false where id = $1', 'update public.drivers set online = true where id = $1', [driverId], 'no driver online')
  await without("update public.driver_locations set received_at = now() - interval '10 minutes' where driver_id = $1", 'update public.driver_locations set received_at = now() where driver_id = $1', [driverId], 'driver not heard from')
})

test('nearby validates its input and never prices emergencies', async () => {
  const code = async (q) => { const r = await nearby(q); return [r.status, r.body.error?.code] }
  const at = { lat: fuel.lat, lng: fuel.lng }
  assert.deepEqual(await code({ ...at, service_id: 'ambulance' }), [422, 'call_helpline'])
  assert.deepEqual(await code({ ...at, service_id: 'nope' }), [404, 'not_found'])
  assert.deepEqual(await code({ ...at, service_id: 'fuel' }), [422, 'invalid_fields'])
  assert.deepEqual(await code({ ...fuel, quantity: 11 }), [422, 'invalid_fields'])
  assert.deepEqual(await code({ ...fuel, quantity: -1 }), [422, 'invalid_fields'])
  assert.deepEqual(await code({ ...fuel, item_id: 'kerosene' }), [422, 'invalid_fields'])
  assert.deepEqual(await code({ ...at, service_id: 'puncture', item_id: 'petrol', quantity: 1 }), [422, 'invalid_fields'])
  assert.deepEqual(await code({ ...at, service_id: 'tow' }), [422, 'invalid_fields'])
  assert.deepEqual(await code({ ...fuel, lat: 28.6, lng: 77.2 }), [422, 'outside_service_area'])
  assert.deepEqual(await code({ ...fuel, service_id: "fuel' or 1=1--" }), [404, 'not_found'])
})

test('a tow is priced to the destination', async () => {
  const at = { service_id: 'tow', lat: 30.3245, lng: 78.0418 }
  const near = (await nearby({ ...at, dest_lat: 30.33, dest_lng: 78.045 })).body.providers
  const far = (await nearby({ ...at, dest_lat: 30.2878, dest_lng: 77.998 })).body.providers
  assert.ok(near.length && far.length)
  const same = far.find((p) => p.id === near[0].id)
  assert.ok(same.quote.distance_m > near[0].quote.distance_m + 3000)
  assert.ok(same.quote.total_paise > near[0].quote.total_paise)
  assert.equal(same.eta_seconds, near[0].eta_seconds)
})

test('routes need an account and follow roads', async () => {
  const path = '/v1/routes?from=30.3245,78.0418&to=30.2878,77.998'
  assert.equal((await get(path)).status, 401)
  const r = await driver.call('GET', path)
  assert.equal(r.status, 200)
  assert.ok(r.body.distance_m > 5800 && r.body.distance_m < 12000, String(r.body.distance_m))
  assert.ok(r.body.eta_seconds > 300 && r.body.steps.length > 2)
  assert.equal((await driver.call('GET', '/v1/routes?from=1&to=2')).status, 422)
  assert.equal((await driver.call('GET', '/v1/routes?from=30.3,78.0;x&to=30.3,78.0')).status, 422)
})

test('in demo mode a demo provider accepts by itself and sends a driver', async () => {
  const c = await account('customer')
  const at = { service_id: 'puncture', lat: 30.3245, lng: 78.0418 }
  const demo = (await nearby(at)).body.providers.find((p) => p.is_demo)
  assert.ok(demo, 'start the server with DEMO_MODE=true for this test')
  const t = await c.call('POST', '/v1/trips', { ...at, provider_id: demo.id, payment_method: 'cash' }, { 'Idempotency-Key': randomUUID() })
  assert.equal(t.status, 201, JSON.stringify(t.body))
  const v = await until('a driver is on it', async () => { const x = (await c.call('GET', `/v1/trips/${t.body.id}`)).body; return x.driver && x })
  assert.deepEqual([v.status, v.provider.phone, v.driver.phone], ['driver_assigned', null, null])
  assert.equal((await c.call('POST', `/v1/trips/${t.body.id}/cancel`, {})).body.status, 'cancelled_by_customer')
})
