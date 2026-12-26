// Card payments against the local Stripe stand-in, including failures, repeats and messages in the wrong order.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { account, API, card, crew, database, stripe, until } from './helpers.mjs'

const here = { lat: 30.3780, lng: 78.0850 }
const request = { service_id: 'fuel', item_id: 'petrol', quantity: 3, ...here, payment_method: 'card' }
let db, near, mid, admin
const setting = (k, v) => db.query('update public.platform_settings set value = $2 where key = $1', [k, JSON.stringify(v)])
const one = async (sql, ...a) => (await db.query(sql, a)).rows[0]

before(async () => {
  db = await database()
  await db.query('create table if not exists local_dev.was_online (id uuid primary key)')
  await db.query('insert into local_dev.was_online select id from public.providers where online on conflict do nothing')
  await db.query('update public.providers set online = false')
  ;[near, mid, admin] = await Promise.all([crew(db, 'Near Pump', { lat: 30.3790, lng: 78.0860 }, { drivers: 4 }), crew(db, 'Mid Pump', { lat: 30.3700, lng: 78.0780 }), account('admin')])
  await db.query("update public.profiles set role = 'admin' where id = $1", [admin.id])
  // Both pumps finish setting up payouts, the way the provider's screen does it.
  await Promise.all([near, mid].map(async (p) => {
    const link = await p.owner.call('POST', '/v1/provider/payout-account', {})
    assert.match(link.body.url, /onboarding/)
    p.account = new URL(link.body.url).searchParams.get('account')
    assert.deepEqual((await p.owner.call('GET', '/v1/provider/payout-account')).body, { available: true, started: true, submitted: false, ready: false })
    await stripe('ready', { account: p.account })
    await until('the webhook turns payouts on', async () => (await one('select payouts_enabled from public.providers where id = $1', p.id)).payouts_enabled)
  }))
})
after(async () => {
  await stripe('reset')
  await setting('card_wait_seconds', 900)
  await db.query('update public.providers set online = false where id = any($1)', [[near.id, mid.id]])
  await db.query('update public.providers set online = true where is_demo or id in (select id from local_dev.was_online)')
  await db.query('drop table local_dev.was_online')
  await db.end()
})
beforeEach(async () => {
  await stripe('reset')
  await db.query("update public.trip_offers set status = 'withdrawn' where status = 'pending'")
  await db.query("update public.trips set status = 'cancelled_by_customer', ended_at = now() where private.trip_is_open(status)")
  await db.query('update public.providers set online = true where id = any($1)', [[near.id, mid.id]])
  await db.query("update public.provider_items set stock = 100 where item_id = 'petrol' and provider_id = any($1)", [[near.id, mid.id]])
  await db.query('update public.driver_locations set received_at = now()')
})

async function booked(over = {}, c) {
  c ??= await account('customer')
  const r = await c.call('POST', '/v1/trips', { ...request, provider_id: near.id, ...over }, { 'Idempotency-Key': randomUUID() })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  const id = r.body.id
  return { c, id, trip: r.body, see: async () => (await c.call('GET', `/v1/trips/${id}`)).body, start: (path = 'payment', body = {}) => c.call('POST', `/v1/trips/${id}/${path}`, body),
    check: () => c.call('POST', `/v1/trips/${id}/payment/check`, {}), pay: () => one("select * from public.payments where trip_id = $1 and purpose = 'trip' order by created_at desc limit 1", id) }
}
async function held(over, c) {
  const t = await booked(over, c), s = await t.start()
  assert.equal(s.status, 200, JSON.stringify(s.body))
  assert.equal((await card(s.body.client_secret)).status, 'requires_capture')
  assert.equal((await t.check()).body.payment.state, 'held')
  return t
}
let turn = 0 // drivers take turns, because one doing every job here would reach the limit on changes
async function taken(t, p = near) {
  t.driver = p.drivers[turn++ % p.drivers.length]
  const o = await until('the offer arrives', async () => (await p.owner.call('GET', '/v1/provider/offers')).body.offers.find((x) => x.trip_id === t.id))
  assert.equal((await p.owner.call('POST', `/v1/offers/${o.id}/accept`)).status, 200)
  const r = await p.owner.call('POST', `/v1/trips/${t.id}/driver`, { driver_id: t.driver.driverId })
  assert.equal(r.status, 200, JSON.stringify(r.body))
}
async function finished(t) {
  const go = async (to, more = {}) => { const r = await t.driver.call('POST', `/v1/trips/${t.id}/advance`, { to, ...more }); assert.equal(r.status, 200, JSON.stringify(r.body)) }
  for (const s of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived']) await go(s)
  await go('in_service', { pin: (await t.see()).pin })
  await go('completed')
}
const state = (t, want, seconds = 15) => until(`payment is ${want}`, async () => { const x = await t.see(); return x.payment.state === want && x }, seconds)
const refund = (payment, amount_paise, key = randomUUID(), who = admin) => who.call('POST', `/v1/admin/payments/${payment}/refunds`, { amount_paise, reason: 'Wrong fuel' }, { 'Idempotency-Key': key })
/** The database and the payment company agree on every rupee. */
async function agrees(p) {
  const m = await stripe('money', { intent: p.gateway_payment_id })
  assert.deepEqual({ paid: Number(p.captured_paise) - Number(p.refunded_paise), provider: Number(p.provider_paise), commission: Number(p.commission_paise) - Number(p.commission_refunded_paise) },
    { paid: m.customer_paid, provider: m.provider_got, commission: m.commission })
  return m
}

test('a card is held before anyone is asked, then charged and split when the job is done', async () => {
  const t = await booked()
  assert.equal(t.trip.payment.state, 'needs_card')
  await new Promise((r) => setTimeout(r, 4500)) // longer than the timer that picks up waiting trips
  assert.equal((await t.see()).status, 'searching')
  assert.equal((await near.owner.call('GET', '/v1/provider/offers')).body.offers.length, 0)

  const s = (await t.start()).body
  assert.deepEqual([s.done, s.hold, s.amount_paise], [false, true, t.trip.total_paise])
  await card(s.client_secret)
  await until('the webhook alone starts the search', async () => (await t.see()).status === 'offered', 6)
  assert.equal((await t.see()).payment.state, 'held')
  assert.equal((await t.start()).body.done, true) // nothing more to do
  await taken(t)
  assert.equal((await t.driver.call('GET', `/v1/trips/${t.id}`)).body.payment, undefined)
  await finished(t)
  const done = await state(t, 'paid')
  const p = await t.pay(), m = await agrees(p)
  assert.equal(m.destination, near.account)
  assert.equal(m.customer_paid, done.total_paise)
  assert.equal(m.commission, Math.floor(done.total_paise * 0.15))
  const r = (await t.c.call('GET', `/v1/trips/${t.id}/receipt`)).body
  assert.deepEqual([r.paid_paise, r.payments[0].method, r.due_paise], [done.total_paise, 'Visa 0008', 0])
  // No client secret or card detail is kept.
  const kept = JSON.stringify([p, (await db.query("select * from public.stripe_events where payload ->> 'object' = $1", [p.gateway_payment_id])).rows])
  assert.ok(!kept.includes('_secret_'))
})

test('a declined card, a refused bank check and then a good card', async () => {
  const t = await booked(), s = (await t.start()).body
  await assert.rejects(card(s.client_secret, { card: '4000000000000002' }), /declined/)
  const after = (await t.check()).body
  assert.equal(after.payment.state, 'needs_card')
  assert.match(after.payment.problem, /declined/)
  assert.equal((await card(s.client_secret, { card: '4000003560000123' })).status, 'requires_action')
  assert.equal((await t.check()).body.payment.state, 'needs_card')
  await assert.rejects(card(s.client_secret, { card: '4000003560000123', authenticated: false }), /verify/)
  assert.equal((await t.start()).body.client_secret, s.client_secret) // the same payment, tried again
  await card(s.client_secret, { card: '4000003560000123' })
  await card(s.client_secret, { card: '4000003560000123', authenticated: true })
  const ok = (await t.check()).body
  assert.deepEqual([ok.payment.state, ok.payment.problem], ['held', null])
})

test('cancelling early lets the whole hold go, and late takes only the fee', async () => {
  const early = await held()
  assert.equal((await early.c.call('POST', `/v1/trips/${early.id}/cancel`, {})).status, 200)
  await until('the hold is gone', async () => (await early.pay()).status === 'released')
  assert.equal((await stripe('money', { intent: (await early.pay()).gateway_payment_id })).status, 'canceled')

  const late = await held()
  await taken(late)
  await late.driver.call('POST', `/v1/trips/${late.id}/advance`, { to: 'en_route_to_pickup' })
  await db.query("update public.trip_events set created_at = created_at - interval '5 minutes' where trip_id = $1", [late.id])
  assert.equal((await late.c.call('GET', `/v1/trips/${late.id}/cancellation`)).body.fee_paise, 5000)
  assert.equal((await late.c.call('POST', `/v1/trips/${late.id}/cancel`, { fee_paise: 0 })).body.error.code, 'fee_changed')
  assert.equal((await late.c.call('POST', `/v1/trips/${late.id}/cancel`, { fee_paise: 5000 })).status, 200)
  await state(late, 'paid')
  const m = await agrees(await late.pay())
  assert.deepEqual([m.customer_paid, m.commission], [5000, 750])
})

test('when another provider takes over, the first hold is let go and the customer confirms again', async () => {
  const t = await held()
  const first = (await t.pay()).gateway_payment_id
  const o = await until('the offer arrives', async () => (await near.owner.call('GET', '/v1/provider/offers')).body.offers[0])
  await near.owner.call('POST', `/v1/offers/${o.id}/decline`)
  await taken(t, mid)
  await until('the first hold is gone', async () => (await stripe('money', { intent: first })).status === 'canceled')
  const again = await state(t, 'needs_card')
  assert.equal(again.payment.again, true)
  const s = (await t.start()).body
  assert.equal(s.amount_paise, again.total_paise)
  await card(s.client_secret)
  assert.equal((await t.check()).body.payment.state, 'held')
  await finished(t)
  await state(t, 'paid')
  assert.equal((await agrees(await t.pay())).destination, mid.account)
})

test('without a hold the job still finishes, and the amount is due before the next request', async () => {
  const t = await held()
  await taken(t)
  await stripe('expire', { intent: (await t.pay()).gateway_payment_id })
  await state(t, 'needs_card')
  await finished(t)
  assert.equal((await t.see()).payment.state, 'due')
  const next = await t.c.call('POST', '/v1/trips', { ...request, payment_method: 'cash' }, { 'Idempotency-Key': randomUUID() })
  assert.deepEqual([next.status, next.body.error.code, next.body.error.fields.trip_id], [409, 'payment_due', t.id])
  const s = (await t.start()).body
  assert.equal(s.hold, false)
  await card(s.client_secret, { card: 'upi' })
  assert.equal((await t.check()).body.payment.state, 'paid')
  await agrees(await t.pay())
  await held({}, t.c)
})

test('paying online after the job, for methods that cannot hold an amount', async () => {
  const t = await booked({ payment_method: 'online' })
  assert.deepEqual([t.trip.status, t.trip.payment.state], ['offered', 'later'])
  assert.equal((await t.start()).body.error.code, 'nothing_to_pay')
  await taken(t)
  await finished(t)
  const s = (await t.start()).body
  await card(s.client_secret, { card: 'upi' })
  await state(t, 'paid') // from the webhook, without asking
  const p = await t.pay()
  assert.equal(p.method_label, 'UPI')
  await agrees(p)
})

test('webhooks: forged, old, repeated and out of order', async () => {
  const post = (body, header) => fetch(`${API}/v1/webhooks/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(header ? { 'Stripe-Signature': header } : {}) }, body })
  const event = (type, object, id = `evt_${randomUUID()}`) => JSON.stringify({ id, type, livemode: false, data: { object } })
  const signed = async (body, more = {}) => post(body, (await stripe('sign', { body, ...more })).header)
  const t = await held()
  const pi = (await t.pay()).gateway_payment_id
  const fake = event('payment_intent.succeeded', { id: pi, status: 'succeeded', amount_received: 1 })
  assert.equal((await post(fake)).status, 400)
  assert.equal((await signed(fake, { secret: 'whsec_wrong' })).status, 400)
  assert.equal((await signed(fake, { t: Math.floor(Date.now() / 1000) - 600 })).status, 400)
  assert.equal((await fetch(`${API}/v1/webhooks/razorpay`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })).status, 404)
  // Even a genuine message is only a hint: the state itself is always asked for.
  assert.deepEqual(await (await signed(fake)).json(), { received: true, duplicate: false })
  assert.deepEqual(await (await signed(fake)).json(), { received: true, duplicate: true })
  await until('it is handled', async () => (await one('select processed_at from public.stripe_events where id = $1', JSON.parse(fake).id)).processed_at)
  assert.equal((await t.see()).payment.state, 'held')
  await taken(t); await finished(t); await state(t, 'paid')
  const late = event('payment_intent.amount_capturable_updated', { id: pi, status: 'requires_capture' })
  await signed(late)
  await until('it is handled', async () => (await one('select processed_at from public.stripe_events where id = $1', JSON.parse(late).id)).processed_at)
  assert.equal((await t.see()).payment.state, 'paid')
  const live = JSON.stringify({ ...JSON.parse(late), id: 'evt_live', livemode: true })
  assert.equal((await signed(live)).status, 200)
  assert.equal(await one("select 1 from public.stripe_events where id = 'evt_live'"), undefined)
})

test('refunds: partial, repeated, too much, two at once, and the rest', async () => {
  const t = await held()
  await taken(t); await finished(t); await state(t, 'paid')
  const p = await t.pay(), total = Number(p.captured_paise), key = randomUUID()
  assert.equal((await refund(p.id, 5000, key, t.c)).status, 403)
  assert.equal((await refund(p.id, 5000, key, near.owner)).status, 403)
  const a = await refund(p.id, 5000, key), b = await refund(p.id, 5000, key)
  assert.deepEqual([a.status, a.body.status, b.body.id], [201, 'succeeded', a.body.id])
  assert.equal((await refund(p.id, 6000, key)).body.error.code, 'key_reused')
  assert.equal((await refund(p.id, total)).body.error.code, 'too_much')
  const left = total - 5000
  // The moment after the payment company agreed to a refund and before the payment's own total is updated.
  await db.query('update public.payments set refunded_paise = 0 where id = $1', [p.id])
  assert.equal((await refund(p.id, total)).body.error?.code, 'too_much')
  const both = await Promise.all([refund(p.id, left), refund(p.id, left)])
  assert.deepEqual(both.map((x) => x.status).sort(), [201, 422])
  await state(t, 'refunded')
  const m = await agrees(await t.pay())
  assert.deepEqual([m.customer_paid, m.provider_got, m.commission], [0, 0, 0])
  assert.equal((await one("select count(*)::int as n from public.audit_logs where entity_id = $1 and action = 'payment.refunded'", p.id)).n, 2)
  assert.equal((await one('select sum(amount_paise)::int as n from public.refunds where payment_id = $1', p.id)).n, total)
})

test('a refund survives a lost answer without being paid twice, and can fail later', async () => {
  const t = await held()
  await taken(t); await finished(t); await state(t, 'paid')
  const p = await t.pay()
  await stripe('fault', { match: 'POST /v1/refunds', drop: true, times: 2 })
  const r = await refund(p.id, 4000)
  assert.equal(r.body.status, 'pending')
  await until('it is settled', async () => (await one('select status from public.refunds where id = $1', r.body.id)).status === 'succeeded', 50)
  await agrees(await t.pay())
  assert.equal(Number((await t.pay()).refunded_paise), 4000)
  await stripe('refundFails', { refund: (await one('select gateway_refund_id from public.refunds where id = $1', r.body.id)).gateway_refund_id })
  await until('the failure is recorded', async () => (await one('select status from public.refunds where id = $1', r.body.id)).status === 'failed')
  await until('the money is back', async () => Number((await t.pay()).refunded_paise) === 0)
  assert.ok((await admin.call('GET', '/v1/admin/payments?show=attention')).body.payments.some((x) => x.id === p.id))
})

test('a capture is tried again after an outage or a lost answer, and happens once', async () => {
  const a = await held()
  await taken(a)
  await stripe('fault', { match: '/capture', status: 503 })
  await stripe('fault', { match: '/capture', drop: true, times: 2 })
  await finished(a)
  assert.equal((await a.see()).payment.state, 'charging')
  await state(a, 'paid', 30)
  await agrees(await a.pay())
  assert.equal((await one("select count(*)::int as n from public.payments where trip_id = $1 and captured_paise > 0", a.id)).n, 1)
})

test('a hold that is gone when it is needed becomes an amount to pay', async () => {
  const t = await held()
  await taken(t)
  await stripe('hooks', { on: false }) // the message about it never arrives
  await stripe('expire', { intent: (await t.pay()).gateway_payment_id })
  await finished(t)
  const due = await state(t, 'due')
  assert.equal(due.payment.amount_paise, due.total_paise)
})

test('tips go to the provider in full, once', async () => {
  const t = await held()
  await taken(t)
  assert.equal((await t.start('tip', { amount_paise: 5000 })).body.error.code, 'tip_not_possible')
  await finished(t); await state(t, 'paid')
  assert.equal((await t.start('tip', { amount_paise: 5050 })).status, 422)
  const first = (await t.start('tip', { amount_paise: 2000 })).body, second = (await t.start('tip', { amount_paise: 5000 })).body
  assert.notEqual(first.client_secret, second.client_secret)
  await assert.rejects(card(first.client_secret), /already/) // changing the amount cancelled the first
  await card(second.client_secret)
  assert.equal((await t.check()).body.payment.tip_paise, 5000)
  const m = await agrees(await one("select * from public.payments where trip_id = $1 and purpose = 'tip' and captured_paise > 0", t.id))
  assert.deepEqual([m.provider_got, m.commission], [5000, 0])
  assert.equal((await t.start('tip', { amount_paise: 5000 })).body.error.code, 'tip_not_possible')
  assert.equal((await t.c.call('GET', `/v1/trips/${t.id}/receipt`)).body.payments.length, 2)
})

test('disputes are shown to the admin and closed again', async () => {
  const t = await held()
  await taken(t); await finished(t); await state(t, 'paid')
  const p = await t.pay(), d = await stripe('dispute', { intent: p.gateway_payment_id })
  await state(t, 'disputed')
  assert.ok((await admin.call('GET', '/v1/admin/payments?show=attention')).body.payments.some((x) => x.id === p.id && x.dispute_status === 'needs_response'))
  assert.equal((await refund(p.id, 100)).body.error.code, 'disputed')
  await stripe('close', { dispute: d.id, status: 'won' })
  await state(t, 'paid')
})

test('a request whose card is never confirmed ends by itself, unless the money was held after all', async () => {
  await stripe('hooks', { on: false })
  const never = await booked(), quiet = await booked()
  await card((await quiet.start()).body.client_secret) // held, but nobody told us
  await never.start()
  await setting('card_wait_seconds', 0)
  const ended = await until('it ends', async () => { const x = await never.see(); return x.status === 'no_provider_found' && x })
  await setting('card_wait_seconds', 900)
  assert.equal(ended.cancel_reason, 'card_not_confirmed')
  await until('the hold is found', async () => (await quiet.see()).status === 'offered')
  await until('the unused payment is cancelled', async () => (await never.pay()).status === 'released')
})

test('two taps at once make one payment', async () => {
  const t = await booked()
  const [a, b, c] = await Promise.all([t.start(), t.start(), t.start()])
  assert.ok(a.body.client_secret)
  assert.ok(a.body.client_secret === b.body.client_secret && b.body.client_secret === c.body.client_secret)
  assert.equal((await one('select count(*)::int as n from public.payments where trip_id = $1', t.id)).n, 1)
})

test('an outage at the payment company is reported plainly and loses nothing', async () => {
  const t = await booked()
  await stripe('fault', { match: 'POST /v1/payment_intents', status: 500 })
  const r = await t.start()
  assert.deepEqual([r.status, r.body.error.code], [503, 'payments_down'])
  await card((await t.start()).body.client_secret)
  assert.equal((await t.check()).body.payment.state, 'held')
})

test('nobody else can pay for, check or read a payment', async () => {
  const t = await held(), other = await account('customer')
  for (const [m, path, body] of [['POST', 'payment', {}], ['POST', 'payment/check', {}], ['POST', 'tip', { amount_paise: 5000 }], ['GET', 'receipt']]) {
    assert.equal((await other.call(m, `/v1/trips/${t.id}/${path}`, body)).status, 404)
    assert.equal((await near.owner.call(m, `/v1/trips/${t.id}/${path}`, body)).status, 404)
  }
  for (const who of [other, near.owner]) assert.equal((await who.call('GET', '/v1/admin/payments?show=all')).status, 403)
  assert.equal((await other.call('GET', '/v1/provider/earnings')).status, 403)
  assert.equal((await t.c.call('GET', `/v1/trips/${t.id}/receipt`)).body.error.code, 'no_receipt')
})

test('earnings, bank payouts, cash commission and shares held for a provider without an account', async () => {
  const fresh = await crew(db, 'New Pump', { lat: 30.3786, lng: 78.0856 })
  const paid = await held({ provider_id: fresh.id })
  await taken(paid, fresh); await finished(paid); await state(paid, 'paid')
  const p = await paid.pay()
  assert.equal(p.destination_account, null)
  const list = async () => (await admin.call('GET', '/v1/admin/payments?show=owed')).body.payments.find((x) => x.id === p.id)
  assert.equal((await list()).provider_paise, Number(p.captured_paise) - Number(p.commission_paise))
  assert.equal((await fresh.owner.call('GET', '/v1/provider/earnings')).body.held_paise, Number(p.provider_paise))
  assert.equal((await admin.call('POST', `/v1/admin/payments/${p.id}/settlement`, { reference: 'UTR 123' })).status, 200)
  assert.equal((await admin.call('POST', `/v1/admin/payments/${p.id}/settlement`, { reference: 'UTR 123' })).status, 409)
  assert.equal(await list(), undefined)
  await db.query('update public.providers set online = false where id = $1', [fresh.id])

  const t = await booked({ payment_method: 'cash' })
  await taken(t); await finished(t)
  const c = await t.pay()
  assert.deepEqual([c.gateway, c.status, Number(c.commission_paise)], ['cash', 'captured', Math.floor(Number(c.captured_paise) * 0.15)])
  assert.equal((await t.see()).payment.state, 'paid')
  assert.equal((await refund(c.id, 100)).body.error.code, 'cash_payment')
  await stripe('payout', { account: near.account, amount: 12300 })
  const e = await until('the payout arrives', async () => { const x = (await near.owner.call('GET', '/v1/provider/earnings')).body; return x.payouts.some((y) => y.amount_paise === 12300 && y.status === 'paid') && x })
  const sum = await one("select coalesce(sum(provider_paise), 0)::int as n from public.payments p join public.trips t on t.id = p.trip_id where t.provider_id = $1 and p.gateway = 'stripe' and p.captured_paise > 0", near.id)
  assert.equal(e.to_bank_paise, sum.n)
  assert.ok(e.cash_commission_paise >= Number(c.commission_paise))
})
