import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { account, crew, database, until } from './helpers.mjs'

// Near, middle and far pumps from the customer, so the order of offers is known.
const here = { lat: 30.3780, lng: 78.0850 }
const request = { service_id: 'fuel', item_id: 'petrol', quantity: 3, ...here, payment_method: 'cash' }
let db, near, mid, far, all
const extra = []
const setting = (k, v) => db.query('update public.platform_settings set value = $2 where key = $1', [k, JSON.stringify(v)])

before(async () => {
  db = await database()
  // Demo and leftover providers would answer or be offered these requests.
  await db.query('create table if not exists local_dev.was_online (id uuid primary key)')
  await db.query('insert into local_dev.was_online select id from public.providers where online on conflict do nothing')
  await db.query('update public.providers set online = false')
  ;[near, mid, far] = await Promise.all([
    crew(db, 'Near Pump', { lat: 30.3790, lng: 78.0860 }, { drivers: 2 }),
    crew(db, 'Mid Pump', { lat: 30.3700, lng: 78.0780 }),
    crew(db, 'Far Pump', { lat: 30.3245, lng: 78.0418 }),
  ])
  all = [near, mid, far]
})
after(async () => {
  await setting('offer_seconds', 30)
  await db.query('update public.providers set online = false where id = any($1)', [[...all, ...extra].map((p) => p.id)])
  await db.query('update public.providers set online = true where is_demo or id in (select id from local_dev.was_online)')
  await db.query('drop table local_dev.was_online')
  await db.end()
})
beforeEach(async () => {
  await setting('offer_seconds', 30)
  // Finish whatever the last test left open and start from full stock and full crews.
  await db.query("update public.trip_offers set status = 'withdrawn' where status = 'pending'")
  await db.query("update public.trips set status = 'cancelled_by_customer', ended_at = now() where private.trip_is_open(status)")
  await db.query('update public.providers set online = false where id = any($1)', [extra.map((p) => p.id)])
  await db.query('update public.providers set online = true, auto_assign = false, offers_received = 0, offers_accepted = 0, service_radius_m = 20000 where id = any($1)', [all.map((p) => p.id)])
  await db.query("update public.provider_items set stock = 100, price_paise = 9500 where item_id = 'petrol' and provider_id = any($1)", [all.map((p) => p.id)])
  await db.query('update public.driver_locations set received_at = now()')
})

const book = async (who, over = {}, key = randomUUID()) => who.call('POST', '/v1/trips', { ...request, ...over }, { 'Idempotency-Key': key })
const booked = async (over) => {
  const c = await account('customer')
  const r = await book(c, over)
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return { c, id: r.body.id, trip: r.body, see: async () => (await c.call('GET', `/v1/trips/${r.body.id}`)).body }
}
const offers = async (p) => (await p.owner.call('GET', '/v1/provider/offers')).body.offers
const offer = async (p, trip) => until('the offer arrives', async () => (await offers(p)).find((o) => o.trip_id === trip))
const accept = (p, o) => p.owner.call('POST', `/v1/offers/${o.id}/accept`)
const decline = (p, o) => p.owner.call('POST', `/v1/offers/${o.id}/decline`)
const advance = (d, id, to, more = {}) => d.call('POST', `/v1/trips/${id}/advance`, { to, ...more })
const stock = async (p) => Number((await db.query("select stock from public.provider_items where provider_id = $1 and item_id = 'petrol'", [p.id])).rows[0].stock)
const taken = async (t, p = near) => {
  assert.equal((await accept(p, await offer(p, t.id))).status, 200)
  const r = await p.owner.call('POST', `/v1/trips/${t.id}/driver`, { driver_id: p.drivers[0].driverId })
  assert.equal(r.status, 200, JSON.stringify(r.body))
}

// A new crew with the street to itself, for tests that would run into the per-person limit on changes.
const alone = async () => {
  await db.query('update public.providers set online = false where id = any($1)', [all.map((p) => p.id)])
  const p = await crew(db, 'Solo Pump', { lat: 30.3790, lng: 78.0860 })
  extra.push(p)
  return p
}

test('the whole job: ask, accept, assign, collect, arrive, PIN, complete', async () => {
  const t = await booked({ note: 'Red Activa by the gate' })
  assert.equal(t.trip.status, 'offered')
  assert.equal(t.trip.offer.provider_name, 'Near Pump')
  assert.ok(t.trip.offer.seconds_left > 25 && t.trip.offer.seconds_left <= 30)
  assert.equal(t.trip.pin, undefined, 'no PIN before there is a driver')

  const o = await offer(near, t.id)
  assert.equal(o.total_paise, t.trip.total_paise)
  assert.equal(o.payout_paise, o.total_paise - Math.floor(o.total_paise * 0.15))
  assert.ok(!JSON.stringify(o).includes('phone') && String(o.lat).length <= 6, 'only a rough place before accepting')
  assert.deepEqual(await offers(mid), [], 'one provider at a time')

  const got = await accept(near, o)
  assert.equal(got.status, 200)
  assert.equal(got.body.status, 'accepted')
  assert.equal((await accept(near, o)).status, 200, 'a second tap is harmless')
  assert.equal(await stock(near), 97, 'stock is reserved once')

  const [d, spare] = near.drivers
  assert.equal((await near.owner.call('POST', `/v1/trips/${t.id}/driver`, { driver_id: mid.drivers[0].driverId })).status, 404, 'not their driver')
  assert.equal((await near.owner.call('POST', `/v1/trips/${t.id}/driver`, { driver_id: d.driverId })).body.status, 'driver_assigned')
  const pin = (await t.see()).pin
  assert.match(pin, /^\d{4}$/)
  assert.equal((await d.call('GET', '/v1/trips/active')).body.trip.id, t.id)
  assert.ok(!('pin' in (await d.call('GET', `/v1/trips/${t.id}`)).body), 'the driver never sees the PIN')
  assert.ok(!('pin' in (await near.owner.call('GET', `/v1/trips/${t.id}`)).body), 'nor does the provider')
  assert.equal((await d.call('PUT', '/v1/driver/online', { online: false })).body.error.code, 'job_active')

  assert.equal((await advance(d, t.id, 'arrived')).body.error.code, 'wrong_state', 'stages cannot be skipped')
  assert.equal((await advance(spare, t.id, 'en_route_to_pickup')).status, 404, 'another driver cannot touch it')
  for (const s of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived']) assert.equal((await advance(d, t.id, s, here)).body.status, s)
  assert.equal((await advance(d, t.id, 'arrived')).status, 200, 'a repeated update is harmless')
  const wrong = await advance(d, t.id, 'in_service', { pin: pin === '0000' ? '1111' : '0000' })
  assert.deepEqual([wrong.status, wrong.body.error.code], [422, 'wrong_pin'])
  assert.equal((await advance(d, t.id, 'in_service', { pin })).body.status, 'in_service')
  assert.equal((await t.c.call('POST', `/v1/trips/${t.id}/cancel`, {})).body.error.code, 'wrong_state')
  assert.equal((await advance(d, t.id, 'completed')).body.status, 'completed')

  const done = await t.see()
  assert.deepEqual(done.events.map((e) => e.status), ['searching', 'offered', 'accepted', 'driver_assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived', 'in_service', 'completed'])
  assert.equal(done.total_paise, t.trip.total_paise)
  assert.equal(done.driver.phone, null)
  // Afterwards the helpers no longer know where the customer was or how to call.
  for (const who of [d, near.owner]) {
    const v = (await who.call('GET', `/v1/trips/${t.id}`)).body
    assert.deepEqual([v.lat, v.lng, v.address, v.note, v.customer.phone], [null, null, null, null, null])
  }
  assert.equal((await t.c.call('GET', '/v1/trips/active')).body.trip, null)
  assert.equal((await t.c.call('GET', '/v1/trips')).body.trips[0].id, t.id)
  const e = await db.query("select actor_role, location is not null as placed from public.trip_events where trip_id = $1 and to_status = 'arrived'", [t.id])
  assert.deepEqual(e.rows[0], { actor_role: 'driver', placed: true })
})

test('outsiders learn nothing about a trip', async () => {
  const t = await booked()
  const other = await account('customer')
  for (const who of [other, mid.owner, mid.drivers[0], near.owner]) {
    assert.equal((await who.call('GET', `/v1/trips/${t.id}`)).status, 404)
    assert.equal((await who.call('POST', `/v1/trips/${t.id}/cancel`, {})).status, 404)
  }
  const o = await offer(near, t.id)
  assert.equal((await accept(mid, o)).status, 404)
  assert.equal((await decline(mid, o)).status, 404)
  assert.equal((await other.call('POST', `/v1/offers/${o.id}/accept`)).status, 403)
  assert.equal((await book(near.owner)).body.error.code, 'customers_only')
})

test('a customer choice goes first; declining moves on, and only then widens the search', async () => {
  const t = await booked({ provider_id: far.id })
  await decline(far, await offer(far, t.id))
  const o = await offer(near, t.id)
  assert.ok(o.total_paise < t.trip.total_paise, 'a nearer pump costs less')
  await decline(near, o)
  await decline(mid, await offer(mid, t.id))
  const end = await t.see()
  assert.equal(end.status, 'no_provider_found')
  assert.equal(end.asked, 3)

  // Trying again asks everyone afresh at the agreed price, and a repeated tap makes one trip.
  const again = await Promise.all([1, 2, 3].map(() => t.c.call('POST', `/v1/trips/${t.id}/retry`, {})))
  assert.equal(new Set(again.map((r) => r.body.id)).size, 1, JSON.stringify(again[0].body))
  assert.equal(again[0].body.quoted_paise, t.trip.total_paise)
  await offer(near, again[0].body.id)
})

test('a dearer provider is held to the quoted price', async () => {
  await db.query("update public.provider_items set price_paise = 20000 where provider_id = $1 and item_id = 'petrol'", [mid.id])
  const t = await booked({ provider_id: near.id })
  await decline(near, await offer(near, t.id))
  const o = await offer(mid, t.id)
  assert.equal(o.total_paise, t.trip.total_paise)
  const v = (await accept(mid, o)).body
  const p = v.price
  assert.ok(p.discount_paise > 0)
  assert.equal(p.base_paise + p.distance_paise + p.items_paise - p.discount_paise, v.total_paise)
})

test('an unanswered offer expires and moves on; the late answer is refused', async () => {
  await setting('offer_seconds', 2)
  const t = await booked()
  const o = await offer(near, t.id)
  const next = await until('the next pump is asked', async () => (await offers(mid)).find((x) => x.trip_id === t.id))
  const late = await accept(near, o)
  assert.deepEqual([late.status, late.body.error.code], [409, 'offer_expired'])
  assert.equal((await accept(mid, next)).status, 200)
  const r = await db.query("select status, responded_at - created_at < interval '4 seconds' as quick from public.trip_offers where id = $1", [o.id])
  assert.deepEqual(r.rows[0], { status: 'expired', quick: true })
})

test('accept, decline, cancel and expiry at the same moment leave exactly one result', async () => {
  for (let i = 0; i < 6; i++) {
    const t = await booked()
    const o = await offer(near, t.id)
    const before = await stock(near)
    const acts = [accept(near, o), accept(near, o), accept(near, o), t.c.call('POST', `/v1/trips/${t.id}/cancel`, {}), ...(i % 2 ? [decline(near, o)] : [])]
    const r = await Promise.all(acts)
    assert.ok(r.every((x) => x.status < 500), JSON.stringify(r.map((x) => x.body)))
    const v = await t.see()
    const accepted = (await db.query("select count(*)::int as n from public.trip_offers where trip_id = $1 and status = 'accepted'", [t.id])).rows[0].n
    assert.equal(v.status, 'cancelled_by_customer', 'a cancellation is always allowed before the work starts')
    assert.ok(accepted <= 1)
    assert.equal(await stock(near), before, 'reserved fuel came back')
    const pending = await db.query("select 1 from public.trip_offers where trip_id = $1 and status = 'pending'", [t.id])
    assert.equal(pending.rowCount, 0)
  }
})

test('two providers can never hold the same trip, even if both are wrongly offered it', async () => {
  const t = await booked()
  const o = await offer(near, t.id)
  await assert.rejects(db.query(`insert into public.trip_offers (trip_id, provider_id, round, payout_paise, eta_seconds, distance_m, expires_at)
    values ($1, $2, 9, 1, 1, 1, now() + interval '1 minute')`, [t.id, mid.id]), /trip_offers_one_pending/)
  // Force the impossible: a second provider with a live-looking offer racing the first.
  await db.query("update public.trip_offers set status = 'withdrawn' where id = $1", [o.id])
  const { rows: [b] } = await db.query(`insert into public.trip_offers (trip_id, provider_id, round, total_paise, payout_paise, eta_seconds, distance_m, expires_at)
    values ($1, $2, 9, 1, 1, 1, 1, now() + interval '1 minute') returning id`, [t.id, mid.id])
  const r = await Promise.all([accept(near, o), accept(mid, b), accept(near, o), accept(mid, b)])
  assert.deepEqual(r.map((x) => x.status), [409, 200, 409, 200])
  assert.equal((await db.query('select provider_id from public.trips where id = $1', [t.id])).rows[0].provider_id, mid.id)
})

test('a provider is never offered more jobs than it has free drivers, and a driver never gets two', async () => {
  // Near has two drivers: four customers at once give it at most two.
  const ts = await Promise.all([1, 2, 3].map(() => booked()))
  const live = await db.query("select provider_id, count(*)::int as n from public.trip_offers where status = 'pending' and trip_id = any($1) group by 1", [ts.map((t) => t.id)])
  const n = Object.fromEntries(live.rows.map((r) => [r.provider_id, r.n]))
  assert.equal(n[near.id], 2)
  assert.equal(Object.values(n).reduce((a, b) => a + b), 3)
  const mine = await offers(near)
  assert.ok((await Promise.all(mine.map((o) => accept(near, o)))).every((r) => r.status === 200))
  const d = near.drivers[0].driverId
  const r = await Promise.all(mine.map((o) => near.owner.call('POST', `/v1/trips/${o.trip_id}/driver`, { driver_id: d })))
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409], JSON.stringify(r.map((x) => x.body)))
  // The automatic choice gives the other job to the other driver.
  const left = mine[r.findIndex((x) => x.status === 409)].trip_id
  const auto = await near.owner.call('POST', `/v1/trips/${left}/driver`, {})
  assert.equal(auto.body.driver.id, near.drivers[1].driverId)
})

test('automatic assignment picks a driver as soon as the offer is accepted', async () => {
  assert.equal((await near.owner.call('PUT', '/v1/provider/assignment', { auto_assign: true })).body.auto_assign, true)
  const t = await booked()
  const v = (await accept(near, await offer(near, t.id))).body
  assert.equal(v.status, 'driver_assigned')
  assert.ok(near.drivers.some((d) => d.driverId === v.driver.id))
})

test('a provider who backs out triggers a new search at the same price', async () => {
  const t = await booked()
  await taken(t)
  await advance(near.drivers[0], t.id, 'en_route_to_pickup')
  const pin = (await t.see()).pin
  assert.equal((await near.owner.call('POST', `/v1/trips/${t.id}/cancel`, { reason: 'Tyre burst' })).status, 200)
  assert.equal(await stock(near), 100)
  assert.equal((await near.drivers[0].call('GET', '/v1/trips/active')).body.trip, null, 'the driver is free again')
  assert.equal((await near.owner.call('GET', `/v1/trips/${t.id}`)).status, 404)
  const o = await offer(mid, t.id)
  assert.ok(o.total_paise <= t.trip.total_paise)
  await taken(t, mid)
  const v = await t.see()
  assert.equal(v.provider.name, 'Mid Pump')
  assert.ok(v.pin && v.events.filter((e) => e.status === 'accepted').length === 2, `new PIN after ${pin}`)
  assert.equal((await db.query('select offers_accepted from public.providers where id = $1', [near.id])).rows[0].offers_accepted, 0)
})

test('the customer can cancel at every stage before the work starts', async () => {
  const solo = await alone()
  const steps = ['accepted', 'driver_assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived']
  for (const stop of steps) {
    const t = await booked()
    if (stop === 'accepted') await accept(solo, await offer(solo, t.id))
    else {
      await taken(t, solo)
      for (const s of steps.slice(2, steps.indexOf(stop) + 1)) assert.equal((await advance(solo.drivers[0], t.id, s)).status, 200)
    }
    assert.equal((await t.c.call('GET', `/v1/trips/${t.id}/cancellation`)).body.fee_paise, 0)
    const r = await t.c.call('POST', `/v1/trips/${t.id}/cancel`, { reason: 'Found a pump' })
    assert.equal(r.body.status, 'cancelled_by_customer', stop)
    assert.equal((await t.c.call('POST', `/v1/trips/${t.id}/cancel`, {})).status, 200, 'cancelling twice is harmless')
  }
  // Collected fuel does not return to stock by itself.
  assert.equal(await stock(solo), 100 - 3 * 3)
})

test('a card cancellation fee starts after the grace period and must be shown first', async () => {
  const solo = await alone()
  const t = await booked()
  await taken(t, solo)
  await advance(solo.drivers[0], t.id, 'en_route_to_pickup')
  await db.query("update public.trips set payment_method = 'card' where id = $1", [t.id])
  const fee = async () => (await t.c.call('GET', `/v1/trips/${t.id}/cancellation`)).body.fee_paise
  assert.equal(await fee(), 0)
  await db.query("update public.trip_events set created_at = now() - interval '5 minutes' where trip_id = $1 and to_status = 'en_route_to_pickup'", [t.id])
  assert.equal(await fee(), 5000)
  assert.equal((await t.c.call('POST', `/v1/trips/${t.id}/cancel`, {})).body.error.code, 'fee_changed')
  const r = await t.c.call('POST', `/v1/trips/${t.id}/cancel`, { fee_paise: 5000 })
  assert.deepEqual([r.body.status, r.body.cancel_fee_paise], ['cancelled_by_customer', 5000])
})

test('repeating a request makes one trip, and one customer has one open trip', async () => {
  const c = await account('customer')
  const key = randomUUID()
  const same = await Promise.all([1, 2, 3, 4].map(() => book(c, {}, key)))
  assert.equal(new Set(same.map((r) => r.body.id)).size, 1, JSON.stringify(same.map((r) => r.body)))
  assert.equal((await book(c)).body.error.code, 'trip_active')
  assert.equal((await db.query('select count(*)::int as n from public.trips where customer_id = $1', [c.id])).rows[0].n, 1)
})

test('bad requests are refused and the browser cannot set a price', async () => {
  const c = await account('customer')
  const code = async (over) => (await book(c, over)).body.error?.code
  assert.equal((await c.call('POST', '/v1/trips', request)).body.error.code, 'idempotency_key_needed')
  assert.equal(await code({ service_id: 'ambulance', item_id: undefined, quantity: undefined }), 'call_helpline')
  assert.equal(await code({ payment_method: 'crypto' }), 'invalid_fields')
  assert.equal(await code({ payment_method: 'none' }), 'invalid_fields')
  assert.equal(await code({ expected_total_paise: 100 }), 'price_changed')
  assert.equal(await code({ vehicle_id: randomUUID() }), 'invalid_fields')
  assert.equal(await code({ provider_id: randomUUID() }), 'provider_unavailable')
  assert.equal(await code({ quantity: 50 }), 'invalid_fields')
  assert.equal(await code({ note: 'x'.repeat(501) }), 'invalid_fields')
  assert.equal(await code({ lat: 28.6, lng: 77.2 }), 'outside_service_area')
  await db.query('update public.providers set online = false where id = any($1)', [all.map((p) => p.id)])
  assert.equal(await code({}), 'nobody_available')
})

test('five wrong PINs lock the job until the customer gets a new one', async () => {
  const t = await booked()
  await taken(t)
  const d = near.drivers[0]
  for (const s of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived']) await advance(d, t.id, s)
  const old = (await t.see()).pin
  assert.equal((await t.c.call('POST', `/v1/trips/${t.id}/pin`, {})).status, 409)
  // Sent together, so the count cannot be raced past the limit.
  const bad = await Promise.all(Array.from({ length: 8 }, () => advance(d, t.id, 'in_service', { pin: old === '1234' ? '4321' : '1234' })))
  assert.deepEqual(bad.map((r) => r.body.error.code).sort(), [...Array(3).fill('pin_locked'), ...Array(5).fill('wrong_pin')])
  assert.equal((await advance(d, t.id, 'in_service', { pin: old })).body.error.code, 'pin_locked')
  assert.equal((await t.see()).pin_locked, true)
  const pin = (await t.c.call('POST', `/v1/trips/${t.id}/pin`, {})).body.pin
  assert.equal((await advance(d, t.id, 'in_service', { pin })).status, 200)
})

test('a tow needs a tow truck and has a transporting stage', async () => {
  const tow = await crew(db, 'Tow Co', { lat: 30.3790, lng: 78.0860 }, { kind: 'tow_company', services: ['tow'], vehicle: 'tow_truck' })
  extra.push(tow)
  const t = await booked({ service_id: 'tow', item_id: undefined, quantity: undefined, dest_lat: 30.3245, dest_lng: 78.0418, destination_name: 'City Garage' })
  assert.equal(t.trip.destination_name, 'City Garage')
  await taken(t, tow)
  const d = tow.drivers[0]
  for (const s of ['en_route_to_customer', 'arrived']) assert.equal((await advance(d, t.id, s)).status, 200)
  assert.equal((await advance(d, t.id, 'in_service', { pin: (await t.see()).pin })).status, 200)
  assert.equal((await advance(d, t.id, 'completed')).body.error.code, 'wrong_state')
  assert.equal((await advance(d, t.id, 'transporting')).status, 200)
  assert.equal((await advance(d, t.id, 'completed')).status, 200)
})

test('catalogue and position input is checked', async () => {
  const solo = await alone()
  const put = async (b) => (await solo.owner.call('PUT', '/v1/provider/catalogue', b)).status
  assert.equal(await put({ services: [{ id: 'fuel', base_paise: 5000, per_km_paise: null }], items: [{ id: 'petrol', price_paise: 9900, stock: 40 }] }), 200)
  const c = (await solo.owner.call('GET', '/v1/provider/catalogue')).body
  assert.deepEqual([c.services[0].base_paise, c.items.find((i) => i.id === 'petrol').stock], [5000, 40])
  assert.equal(await put({ items: [{ id: 'petrol', stock: -1 }] }), 422)
  assert.equal(await put({ items: [{ id: 'gold', stock: 1 }] }), 422)
  assert.equal(await put({ services: [{ id: 'tow', base_paise: 1 }] }), 422)
  assert.equal(await put({ services: 'x' }), 422)
  assert.equal(await put({ services: [{ id: 'fuel' }] }), 200)
  const d = solo.drivers[0]
  const at = async (p) => (await d.call('POST', '/v1/driver/locations', { positions: [p] })).status
  assert.equal(await at({ ...here, recorded_at: 'yesterday, probably at noon' }), 422)
  assert.equal(await at({ lat: 28.6, lng: 77.2, recorded_at: new Date().toISOString() }), 422)
  assert.equal(await at({ ...here, recorded_at: '2020-01-01T00:00:00Z' }), 200)
  const { rows: [l] } = await db.query('select recorded_at from public.driver_locations where driver_id = $1', [d.driverId])
  assert.ok(l.recorded_at.getFullYear() > 2025, 'an old position never replaces a newer one')
  assert.equal((await solo.owner.call('PUT', '/v1/driver/online', { online: true })).status, 403)
})
