// The provider's desk and the admin's: hours, documents, ratings, reports, operations, services, settings, commission and figures.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { createClient } from '@supabase/supabase-js'
import { account, API, application, crew, database, SUPABASE } from './helpers.mjs'

const spot = { lat: 30.3780, lng: 78.0850 }, base = { lat: 30.3700, lng: 78.0780 }
const request = { service_id: 'fuel', item_id: 'petrol', quantity: 3, ...spot, payment_method: 'cash' }
const pdf = Buffer.from('%PDF-1.4\n%%EOF\n')
let db, admin, before_
const made = []
before(async () => {
  db = await database()
  admin = await account('boss')
  await db.query("update public.profiles set role = 'admin' where id = $1", [admin.id])
  before_ = (await db.query('select key, value from public.platform_settings')).rows
})
after(async () => {
  for (const s of before_) await db.query('update public.platform_settings set value = $2 where key = $1', [s.key, JSON.stringify(s.value)])
  await db.query("update public.trips set status = 'cancelled_by_customer', ended_at = now() where private.trip_is_open(status) and (provider_id = any($1) or preferred_provider_id = any($1))", [made.map((p) => p.id)])
  await db.query('update public.providers set online = false where id = any($1)', [made.map((p) => p.id)])
  await db.end()
})
const shop = async (name, options) => { const p = await crew(db, name, base, options); made.push(p); return p }
const ask = (c, p, over = {}) => c.call('POST', '/v1/trips', { ...request, provider_id: p.id, ...over }, { 'Idempotency-Key': randomUUID() })
/** A trip taken by this provider, with its driver chosen. */
async function job(p) {
  const c = await account('Asha')
  const t = await ask(c, p)
  assert.equal(t.status, 201, JSON.stringify(t.body))
  const id = t.body.id
  const offer = (await p.owner.call('GET', '/v1/provider/offers')).body.offers.find((o) => o.trip_id === id)
  assert.equal((await p.owner.call('POST', `/v1/offers/${offer.id}/accept`)).status, 200)
  assert.equal((await p.owner.call('POST', `/v1/trips/${id}/driver`, { driver_id: p.drivers[0].driverId })).status, 200)
  const see = async () => (await c.call('GET', `/v1/trips/${id}`)).body
  const finish = async () => {
    const pin = (await see()).pin
    for (const to of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived', 'in_service', 'completed'])
      assert.equal((await p.drivers[0].call('POST', `/v1/trips/${id}/advance`, { to, ...(to === 'in_service' ? { pin } : {}) })).status, 200, to)
  }
  return { id, code: t.body.code, c, see, finish }
}
const upload = async (who, type = 'pdf') => {
  const path = `${who.id}/${randomUUID()}.${type}`
  const s = createClient(SUPABASE, 'sb_publishable_local', { auth: { persistSession: false }, accessToken: async () => who.token })
  const r = await s.storage.from('provider-documents').upload(path, pdf, { contentType: 'application/pdf' })
  assert.equal(r.error, null)
  return path
}

test('only admins reach the admin pages, only providers the provider ones', async () => {
  const c = await account('curious'), id = randomUUID()
  const admins = [['GET', '/operations'], ['GET', '/trips'], ['GET', `/trips/${id}/events`], ['POST', `/trips/${id}/end`, {}], ['GET', '/reports?status=open'], ['POST', `/reports/${id}/answer`, {}], ['GET', `/providers/${id}/documents`],
    ['POST', `/documents/${id}/review`, {}], ['PUT', `/providers/${id}/commission`, {}], ['GET', '/commission'], ['POST', `/providers/${id}/commission-payment`, {}], ['GET', '/services'], ['PUT', '/services/fuel', {}],
    ['GET', '/settings'], ['PUT', '/settings', {}], ['GET', '/metrics?from=2026-01-01&to=2026-01-02']]
  const p = await shop('Plain Pump')
  for (const [m, path, body] of admins) {
    assert.equal((await fetch(`${API}/v1/admin${path}`, { method: m, ...(body ? { body: '{}', headers: { 'Content-Type': 'application/json' } } : {}) })).status, 401, path)
    assert.equal((await c.call(m, `/v1/admin${path}`, body)).status, 403, path)
    assert.equal((await p.owner.call(m, `/v1/admin${path}`, body)).status, 403, path)
  }
  assert.equal((await c.call('PUT', '/v1/provider/profile', {})).status, 403)
  assert.equal((await c.call('GET', '/v1/provider/ratings')).status, 403)
  assert.equal((await c.call('GET', '/v1/provider/documents')).status, 404)
})

test('opening hours follow the local clock, also past midnight', async () => {
  const open = async (hours, at) => (await db.query('select private.open_at($1, $2) as ok', [hours, at])).rows[0].ok
  const h = { mon: [['09:00', '21:00']], fri: [['22:00', '06:00']], sun: [['00:00', '00:00']] } // 2026-01-05 is a Monday
  for (const [at, want] of [['2026-01-05 08:59', false], ['2026-01-05 09:00', true], ['2026-01-05 20:59', true], ['2026-01-05 21:00', false], ['2026-01-06 12:00', false],
    ['2026-01-09 21:59', false], ['2026-01-09 22:00', true], ['2026-01-10 05:59', true], ['2026-01-10 06:00', false], ['2026-01-11 00:00', true], ['2026-01-11 23:59', true], ['2026-01-12 00:00', false]])
    assert.equal(await open(h, at), want, at)
  assert.equal(await open({}, '2026-01-06 03:00'), true)
})

test('a provider changes hours, area and services; closed means no requests, and prices survive', async () => {
  const p = await shop('Clock Pump'), c = await account('Asha')
  const today = (await db.query("select to_char(now() at time zone 'Asia/Kolkata', 'dy') as d")).rows[0].d
  const closed = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].filter((d) => d !== today).map((d) => [d, [['10:00', '10:30']]]))
  const profile = { phone: '+91 98765 43219', service_radius_m: 9000, services: ['fuel', 'puncture'], opening_hours: closed }
  const put = (over = {}) => p.owner.call('PUT', '/v1/provider/profile', { ...profile, ...over })
  const r = await put()
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual([r.body.phone, r.body.service_radius_m, r.body.services, r.body.open_now, r.body.online], ['+919876543219', 9000, ['fuel', 'puncture'], false, true])
  const near = async () => (await fetch(`${API}/v1/providers/nearby?${new URLSearchParams({ ...spot, service_id: 'fuel', item_id: 'petrol', quantity: 3 })}`).then((x) => x.json())).providers.some((x) => x.id === p.id)
  assert.equal(await near(), false)
  assert.equal((await ask(c, p)).status, 409)
  assert.equal((await put({ opening_hours: { [today]: [['00:00', '00:00']] } })).body.open_now, true)
  assert.equal(await near(), true)
  await p.owner.call('PUT', '/v1/provider/catalogue', { services: [{ id: 'puncture', base_paise: 12300 }] })
  await put({ services: ['fuel'], opening_hours: {} })
  assert.deepEqual((await p.owner.call('GET', '/v1/provider/catalogue')).body.services.map((s) => s.id), ['fuel'])
  await put({ opening_hours: {} })
  assert.equal((await p.owner.call('GET', '/v1/provider/catalogue')).body.services.find((s) => s.id === 'puncture').base_paise, 12300)
  for (const bad of [{ opening_hours: { mon: [] } }, { opening_hours: undefined }, { services: ['police'] }, { services: [] }, { phone: '' }, { service_radius_m: 1 }]) assert.equal((await put(bad)).status, 422, JSON.stringify(bad))
  assert.deepEqual((await p.owner.call('GET', '/v1/provider')).body.services, ['fuel', 'puncture'], 'a refused change changes nothing')
})

test('documents: an applicant adds them, an admin reads and decides, nobody else sees them', async () => {
  const u = await account('pump'), other = await account('other')
  const id = (await u.call('POST', '/v1/provider', application())).body.id
  assert.equal((await other.call('POST', '/v1/provider', application())).status, 201)
  const path = await upload(u)
  const add = (who, p, kind = 'licence') => who.call('POST', '/v1/provider/documents', { kind, path: p })
  assert.equal((await add(other, path)).status, 422)
  assert.equal((await add(u, path, 'selfie')).status, 422)
  assert.equal((await add(u, `${u.id}/${randomUUID()}.pdf`)).status, 422, 'never uploaded')
  assert.equal((await add(u, path)).status, 201)
  assert.equal((await add(u, path)).body.documents.length, 1, 'a repeated tap adds nothing')
  const list = (await admin.call('GET', `/v1/admin/providers/${id}/documents`)).body.documents
  assert.deepEqual([list.length, list[0].status, list[0].pdf], [1, 'pending', true])
  assert.deepEqual(Buffer.from(await (await fetch(list[0].link)).arrayBuffer()), pdf)
  assert.deepEqual((await other.call('GET', '/v1/provider/documents')).body.documents, [])
  assert.equal((await other.call('DELETE', `/v1/provider/documents/${list[0].id}`)).status, 409)
  const waiting = (await admin.call('GET', '/v1/admin/providers?status=pending')).body.providers.find((x) => x.id === id)
  if (waiting) assert.deepEqual([waiting.documents, waiting.documents_waiting], [1, 1])

  const review = (doc, body) => admin.call('POST', `/v1/admin/documents/${doc}/review`, body)
  assert.equal((await review(list[0].id, { decision: 'reject' })).status, 422)
  assert.equal((await review(list[0].id, { decision: 'reject', note: 'Cannot be read' })).status, 200)
  assert.equal((await u.call('GET', '/v1/provider/documents')).body.documents[0].note, 'Cannot be read')
  assert.deepEqual((await u.call('DELETE', `/v1/provider/documents/${list[0].id}`)).body.documents, [])
  assert.equal((await db.query("select 1 from storage.objects where name = $1", [path])).rowCount, 0, 'the file is gone too')
  const kept = (await add(u, await upload(u))).body.documents[0].id
  assert.equal((await review(kept, { decision: 'accept' })).body.status, 'accepted')
  assert.equal((await u.call('DELETE', `/v1/provider/documents/${kept}`)).status, 409)
})

test('a problem is reported once, answered by an admin, and the messages open only then', async () => {
  const p = await shop('Report Pump'), t = await job(p), d = p.drivers[0]
  const report = (who, body = { reason: 'price', body: 'I was asked for more money' }) => who.call('POST', `/v1/trips/${t.id}/report`, body)
  assert.equal((await t.c.call('POST', `/v1/trips/${t.id}/messages`, { body: 'Where are you?', client_id: randomUUID() })).status, 201)
  assert.equal((await report(t.c)).status, 409, 'not while it is running')
  await t.finish()
  const events = async () => (await admin.call('GET', `/v1/admin/trips/${t.id}/events`)).body
  const quiet = await events()
  assert.equal(quiet.messages, null)
  assert.equal(quiet.pin, undefined)
  assert.deepEqual(quiet.events.map((e) => e.to_status), ['searching', 'offered', 'accepted', 'driver_assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived', 'in_service', 'completed'])
  assert.deepEqual(quiet.offers.map((o) => o.status), ['accepted'])
  assert.equal((await report(d)).status, 403)
  assert.equal((await report(await account('stranger'))).status, 404)
  assert.equal((await report(t.c, { reason: 'x', body: '' })).status, 422)
  assert.deepEqual((await report(t.c)).body.report, { status: 'open', answer: null })
  assert.equal((await report(t.c)).status, 409)
  assert.equal((await report(p.owner, { reason: 'behaviour', body: 'Customer was rude' })).status, 201, 'the other side has a say as well')
  assert.equal((await events()).messages.length, 1)
  const mine = (await admin.call('GET', '/v1/admin/reports?status=open')).body.reports.find((r) => r.trip_id === t.id && r.role === 'customer')
  assert.equal(mine.provider_name, 'Report Pump')
  assert.equal((await admin.call('GET', `/v1/admin/trips?q=${t.code}`)).body.trips[0].reported, true)
  assert.equal((await admin.call('POST', `/v1/admin/reports/${mine.id}/answer`, { answer: 'We refunded the difference.' })).status, 200)
  assert.equal((await admin.call('POST', `/v1/admin/reports/${mine.id}/answer`, { answer: 'Again' })).status, 409)
  assert.deepEqual((await t.see()).report, { status: 'resolved', answer: 'We refunded the difference.' })
  assert.deepEqual((await p.owner.call('GET', `/v1/trips/${t.id}`)).body.report, { status: 'open', answer: null }, 'each side sees only its own')
})

test('an admin sees running trips and can end one that is stuck, at no cost', async () => {
  const p = await shop('Stuck Pump'), t = await job(p)
  const stock = async () => Number((await db.query("select stock from public.provider_items where provider_id = $1 and item_id = 'petrol'", [p.id])).rows[0].stock)
  const ops = (await admin.call('GET', '/v1/admin/operations')).body
  const row = ops.trips.find((x) => x.id === t.id)
  assert.deepEqual([row.status, row.provider_name, row.driver_id], ['driver_assigned', 'Stuck Pump', p.drivers[0].driverId])
  assert.ok(ops.drivers.some((d) => d.id === p.drivers[0].driverId && d.busy))
  assert.equal(await stock(), 97)
  assert.equal((await admin.call('POST', `/v1/admin/trips/${t.id}/end`, {})).status, 422)
  assert.equal((await admin.call('POST', `/v1/admin/trips/${t.id}/end`, { reason: 'Driver cannot be reached' })).status, 200)
  assert.equal((await admin.call('POST', `/v1/admin/trips/${t.id}/end`, { reason: 'Driver cannot be reached' })).status, 409)
  const seen = await t.see()
  assert.deepEqual([seen.status, seen.events.at(-1).by, seen.cancel_reason, seen.cancel_fee_paise], ['cancelled_by_provider', 'admin', 'Driver cannot be reached', 0])
  assert.equal(await stock(), 100)
  assert.equal((await ask(t.c, p)).status, 201, 'the customer can ask again')
})

test('trip search by code, email, provider and state, in pages', async () => {
  const p = await shop('Search Pump 100%_'), t = await job(p)
  const find = async (q) => (await admin.call('GET', `/v1/admin/trips?${new URLSearchParams(q)}`)).body
  for (const q of [t.code.toLowerCase(), t.c.email, '100%_']) assert.ok((await find({ q })).trips.some((x) => x.id === t.id), q)
  assert.equal((await find({ q: t.code, status: 'open' })).trips.length, 1)
  assert.equal((await find({ q: t.code, status: 'completed' })).trips.length, 0)
  assert.deepEqual((await find({ q: "' or 1=1 --" })).trips, [])
  const one = await find({}), two = await find({ cursor: one.next_cursor })
  assert.equal(one.trips.length, 30)
  assert.equal(new Set([...one.trips, ...two.trips].map((x) => x.id)).size, 30 + two.trips.length)
  assert.equal((await admin.call('GET', '/v1/admin/trips?status=lost')).status, 400)
  assert.equal((await admin.call('GET', '/v1/admin/trips?cursor=x')).status, 400)
  await admin.call('POST', `/v1/admin/trips/${t.id}/end`, { reason: 'Test is over' })
})

test('services are edited without a deploy, and emergencies stay free and on', async () => {
  const all = (await admin.call('GET', '/v1/admin/services')).body.services
  const fuel = all.find((s) => s.id === 'fuel'), fire = all.find((s) => s.id === 'fire')
  const put = (s, over) => admin.call('PUT', `/v1/admin/services/${s.id}`, { ...s, ...over })
  const shown = async () => (await fetch(`${API}/v1/services`).then((r) => r.json())).services
  try {
    assert.equal((await put(fuel, { need: 'No fuel', base_paise: 8100, items: fuel.items.map((i) => ({ ...i, active: i.id === 'petrol', max_quantity: 5 })) })).status, 200)
    const now = (await shown()).find((s) => s.id === 'fuel')
    assert.deepEqual([now.need, now.base_paise, now.items.map((i) => [i.id, i.max_quantity])], ['No fuel', 8100, [['petrol', 5]]])
    assert.equal((await put(fuel, { items: fuel.items.map((i) => ({ ...i, active: false })) })).status, 422)
    assert.ok((await put(fuel, { items: [{ ...fuel.items[0], default_price_paise: -1 }] })).body.error.fields[`${fuel.items[0].id}.default_price_paise`])
    assert.equal((await put(fuel, { items: [{ ...fuel.items[0], id: 'coal' }] })).status, 422)
    assert.equal((await put(fuel, { base_paise: 10.5 })).status, 422)
    assert.equal((await put(fuel, { active: false })).status, 200)
    assert.equal((await shown()).some((s) => s.id === 'fuel'), false)
    assert.equal((await put(fire, { active: false })).status, 422)
    assert.equal((await put(fire, { base_paise: 5000 })).body.base_paise, 0)
    assert.equal((await put({ id: 'nothing' }, fuel)).status, 404)
  } finally {
    assert.equal((await put(fuel)).status, 200)
    assert.equal((await put(fire)).status, 200)
  }
  assert.deepEqual((await admin.call('GET', '/v1/admin/services')).body.services, all)
})

test('commission: standard, own rate, and cash commission collected once', async () => {
  const now = (await admin.call('GET', '/v1/admin/settings')).body
  const put = (over) => admin.call('PUT', '/v1/admin/settings', { ...now, ...over })
  for (const bad of [{ commission_bps: 5001 }, { offer_seconds: 1 }, { search_radii_m: [] }, { search_radii_m: [5000, 4000] }, { search_radii_m: [30000] }, { cancel_fee_paise: 0.5 }, { search_seconds: undefined }]) assert.equal((await put(bad)).status, 422, JSON.stringify(bad))
  assert.equal((await put({ commission_bps: 1000 })).body.commission_bps, 1000)
  const p = await shop('Rate Pump'), t = await job(p)
  assert.equal((await db.query('select commission_bps from public.trips where id = $1', [t.id])).rows[0].commission_bps, 1000)
  const rate = (v) => admin.call('PUT', `/v1/admin/providers/${p.id}/commission`, { commission_bps: v })
  assert.equal((await rate(500)).status, 200)
  assert.equal((await rate(9000)).status, 422)
  assert.equal((await admin.call('PUT', `/v1/admin/providers/${p.id}/commission`, {})).status, 422)
  await t.finish()
  const t2 = await job(p)
  assert.equal((await db.query('select commission_bps from public.trips where id = $1', [t2.id])).rows[0].commission_bps, 500)
  await t2.finish()
  assert.equal((await rate(null)).body.commission_bps, null)
  await put({})
  const total = (await t.see()).total_paise, owed = Math.floor(total * 0.1) + Math.floor(total * 0.05)
  const row = async () => (await admin.call('GET', '/v1/admin/commission')).body.owed.find((x) => x.id === p.id)
  assert.deepEqual([(await row()).owed_paise, (await row()).jobs], [owed, 2])
  const collect = (amount_paise) => admin.call('POST', `/v1/admin/providers/${p.id}/commission-payment`, { amount_paise, reference: 'UTR 9' })
  assert.equal((await collect(owed - 1)).status, 409)
  assert.equal((await p.owner.call('GET', '/v1/provider/earnings')).body.cash_commission_paise, owed, 'a wrong amount settles nothing')
  const both = await Promise.all([collect(owed), collect(owed)])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409])
  assert.equal(await row(), undefined)
  const e = (await p.owner.call('GET', '/v1/provider/earnings')).body
  assert.deepEqual([e.cash_commission_paise, e.settled_paise, e.cash_paise], [0, 0, total * 2])
})

test('the provider sees its stars and comments', async () => {
  const p = await shop('Star Pump'), t = await job(p)
  await t.finish()
  assert.equal((await t.c.call('POST', `/v1/trips/${t.id}/ratings`, { stars: 4, comment: 'जल्दी आए' })).status, 200)
  const r = (await p.owner.call('GET', '/v1/provider/ratings')).body
  assert.deepEqual([r.average, r.count, r.stars, r.offers, r.accepted], [4, 1, [0, 1, 0, 0, 0], 1, 1])
  assert.deepEqual([r.latest[0].comment, r.latest[0].code, r.latest[0].driver], ['जल्दी आए', t.code, 'Driver 1'])
})

test('figures add up over a period, in Indian days', async () => {
  const p = await shop('Figure Pump'), c = await account('Asha'), day = '2021-03-01'
  await db.query("delete from public.payments where trip_id in (select id from public.trips where created_at < '2022-01-01')")
  await db.query("delete from public.trips where created_at < '2022-01-01'")
  const add = async (status, created, { arrived, reason, offer, pay } = {}) => {
    const { id } = (await db.query(`insert into public.trips (code, customer_id, city_id, service_id, status, provider_id, driver_id, location, quote, total_paise, commission_bps, payment_method, pin, idempotency_key, created_at, accepted_at, arrived_at, ended_at, cancel_reason)
      values (upper(substr(md5(random()::text), 1, 6)), $1, 'dehradun', 'mechanic', $2, $3, $4, extensions.st_point(78.04, 30.32, 4326)::extensions.geography, '{}', 10000, 1500, 'cash', '1234', gen_random_uuid()::text, $5::timestamptz, $5::timestamptz, $5::timestamptz + make_interval(secs => $6::int), $5::timestamptz + interval '1 hour', $7) returning id`,
      [c.id, status, status === 'no_provider_found' ? null : p.id, status === 'completed' ? p.drivers[0].driverId : null, created, arrived ?? null, reason ?? null])).rows[0]
    if (offer) await db.query('insert into public.trip_offers (trip_id, provider_id, status, round, payout_paise, eta_seconds, distance_m, expires_at, total_paise, quote) values ($1, $2, $3, 1, 100, 1, 1, now(), 100, $4)', [id, p.id, offer, '{}'])
    if (pay) await db.query("insert into public.payments (trip_id, purpose, gateway, status, amount_paise, captured_paise, refunded_paise, commission_paise, commission_refunded_paise, provider_paise, idempotency_key) values ($1, 'trip', $2, 'captured', 10000, 10000, $3, 1500, $4, 8500, gen_random_uuid()::text)", [id, ...pay])
  }
  await add('completed', `${day}T00:10:00+05:30`, { arrived: 600, offer: 'accepted', pay: ['cash', 0, 0] })
  await add('completed', `${day}T23:50:00+05:30`, { arrived: 1200, offer: 'accepted', pay: ['stripe', 2000, 300] })
  await add('cancelled_by_customer', '2021-03-02T10:00:00+05:30', { offer: 'declined' })
  await add('no_provider_found', '2021-03-02T11:00:00+05:30', { offer: 'expired' })
  await add('no_provider_found', '2021-03-02T12:00:00+05:30', { reason: 'card_not_confirmed' })
  await add('completed', '2021-03-03T00:05:00+05:30', { arrived: 60 })
  const m = (await admin.call('GET', `/v1/admin/metrics?from=${day}&to=2021-03-02`)).body
  assert.deepEqual([m.requests, m.completed, m.cancelled, m.unanswered, m.open], [4, 2, 1, 1, 0])
  assert.deepEqual([m.completion_rate, m.acceptance_rate, m.average_arrival_seconds], [0.5, 0.5, 900])
  assert.deepEqual([m.paid_paise, m.revenue_paise, m.cash_revenue_paise], [18000, 2700, 1500])
  assert.deepEqual(m.days.map((d) => [d.day, d.requests, d.completed, d.revenue_paise]), [[day, 2, 2, 2700], ['2021-03-02', 2, 0, 0]])
  assert.deepEqual(m.services, [{ name: 'Mechanic', requests: 4, completed: 2 }])
  const none = (await admin.call('GET', '/v1/admin/metrics?from=2021-05-01&to=2021-05-01')).body
  assert.deepEqual([none.requests, none.completion_rate, none.acceptance_rate, none.average_arrival_seconds, none.revenue_paise], [0, null, null, null, 0])
  for (const q of ['from=2021-02-30&to=2021-03-02', 'from=2021-03-02&to=2021-03-01', 'from=2019-01-01&to=2021-01-01', '']) assert.equal((await admin.call('GET', `/v1/admin/metrics?${q}`)).status, 400, q)
})
