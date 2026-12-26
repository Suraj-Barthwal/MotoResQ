import { expect, test } from '@playwright/test'
import { account, crew, database, stripe, until } from '../helpers.mjs'
import { book, person } from './people.mjs'

// Away from the other browser tests, so their requests never reach these pumps.
const pump = { lat: 30.2885, lng: 78.0010 }, spot = { latitude: 30.2875, longitude: 78.0000 }
const request = { service_id: 'fuel', item_id: 'petrol', quantity: 3, lat: spot.latitude, lng: spot.longitude }
let db
const made = []
test.beforeAll(async () => { db = await database() })
test.afterAll(async () => {
  await db.query('update public.providers set online = false where id = any($1)', [made.map((p) => p.id)])
  await db.query("update public.trips set status = 'cancelled_by_customer', ended_at = now() where private.trip_is_open(status) and (provider_id = any($1) or preferred_provider_id = any($1))", [made.map((p) => p.id)])
  await db.end()
})
async function shop() {
  const p = await crew(db, `Pay Pump ${Math.random().toString(36).slice(2, 7)}`, pump)
  made.push(p)
  p.name = (await db.query('select name from public.providers where id = $1', [p.id])).rows[0].name
  return p
}
async function work(p, id, customer) {
  const o = await until('the offer arrives', async () => (await p.owner.call('GET', '/v1/provider/offers')).body.offers.find((x) => x.trip_id === id))
  await p.owner.call('POST', `/v1/offers/${o.id}/accept`)
  await p.owner.call('POST', `/v1/trips/${id}/driver`, { driver_id: p.drivers[0].driverId })
  for (const to of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived']) await p.drivers[0].call('POST', `/v1/trips/${id}/advance`, { to })
  const { pin } = (await customer.call('GET', `/v1/trips/${id}`)).body
  await p.drivers[0].call('POST', `/v1/trips/${id}/advance`, { to: 'in_service', pin })
  const r = await p.drivers[0].call('POST', `/v1/trips/${id}/advance`, { to: 'completed' })
  expect(r.body.status).toBe('completed')
}
const clean = (page) => expect(page.bad).toEqual([])

test('card: declined, bank approval, held, charged, tipped, receipt', async ({ browser }) => {
  const [p, asha] = await Promise.all([shop(), account('Asha')])
  const page = await person(browser, asha, spot)
  await book(page, p.name, 'Card, held now')
  await expect(page.getByRole('heading', { name: 'Confirm your card', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'See receipt' })).toHaveCount(0)
  const card = page.getByLabel('Test card'), pay = page.getByRole('button', { name: /^Hold ₹[\d,]+ and start/ })
  await card.selectOption('4000000000000002')
  await pay.click()
  await expect(page.getByRole('alert').filter({ hasText: 'Your card was declined.' })).toBeVisible()
  await page.reload() // nothing is lost, and the form comes back
  await card.selectOption('4000003560000123')
  await page.getByLabel('Save this card').check()
  await pay.click()
  await page.getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByText(/is held on Visa 0123/)).toBeVisible()
  await expect(page.getByRole('heading', { name: `Asking ${p.name}` })).toBeVisible()
  const id = page.url().split('/').pop()
  await work(p, id, asha)
  await expect(page.getByText(/^Paid ₹[\d,]+ with Visa 0123/)).toBeVisible()
  await page.getByRole('button', { name: '₹50', exact: true }).click()
  await expect(card.locator('option').first()).toHaveText('Saved card 0123')
  await card.selectOption('4000003560000008')
  await page.getByRole('button', { name: 'Pay ₹50' }).click()
  await expect(page.getByText('Thank you. You tipped Driver 1 ₹50.')).toBeVisible()
  await page.getByRole('link', { name: 'See receipt' }).click()
  await expect(page.getByRole('heading', { name: 'Receipt' })).toBeVisible()
  await expect(page.getByText('Tip', { exact: true })).toBeVisible()
  const total = (await asha.call('GET', `/v1/trips/${id}`)).body.total_paise + 5000
  await expect(page.locator('dd', { hasText: new RegExp(`^₹${total / 100}$`) })).toBeVisible()
  await clean(page)
})

test('an unpaid trip is shown and paid by UPI before the next request', async ({ browser }) => {
  const [p, ravi] = await Promise.all([shop(), account('Ravi')])
  const trip = (await ravi.call('POST', '/v1/trips', { ...request, provider_id: p.id, payment_method: 'online' }, { 'Idempotency-Key': `e2e-${Date.now()}` })).body
  await work(p, trip.id, ravi)
  const page = await person(browser, ravi, spot)
  await page.goto('/account')
  await page.getByRole('link', { name: /Please pay ₹/ }).click()
  await expect(page.getByRole('heading', { name: /^Please pay ₹/ })).toBeVisible()
  await page.getByLabel('Test card').selectOption('upi')
  await page.getByRole('button', { name: /^Pay ₹/ }).click()
  await expect(page.getByText(/^Paid ₹[\d,]+ with UPI/)).toBeVisible()
  await expect(page.getByRole('heading', { name: /^Please pay/ })).toHaveCount(0)
  await clean(page)
})

test('a provider sets up payouts, and an admin refunds a payment', async ({ browser }) => {
  const [p, mina, boss] = await Promise.all([shop(), account('Mina'), account('Boss')])
  await db.query("update public.profiles set role = 'admin' where id = $1", [boss.id])
  const [owner, admin] = await Promise.all([person(browser, p.owner, spot), person(browser, boss, spot)])
  await owner.goto('/provider?tab=earnings')
  await owner.getByRole('button', { name: 'Set up payouts' }).click()
  await owner.getByRole('button', { name: 'Finish setup' }).click()
  await expect(owner).toHaveURL(/\/provider/)
  await expect(owner.getByText('Payouts are on.')).toBeVisible()

  const trip = (await mina.call('POST', '/v1/trips', { ...request, provider_id: p.id, payment_method: 'card' }, { 'Idempotency-Key': `e2e-${Date.now()}` })).body
  await stripe('confirm', { client_secret: (await mina.call('POST', `/v1/trips/${trip.id}/payment`, {})).body.client_secret, card: '4000003560000008' })
  await work(p, trip.id, mina)
  await until('it is charged', async () => (await mina.call('GET', `/v1/trips/${trip.id}`)).body.payment.state === 'paid')
  await owner.reload()
  await expect(owner.getByText(trip.code)).toBeVisible()

  await admin.goto('/admin')
  await admin.getByRole('button', { name: 'Payments', exact: true }).click()
  await admin.getByRole('button', { name: 'All', exact: true }).click()
  await admin.getByLabel('Search by request code').fill(trip.code)
  await admin.getByLabel('Search by request code').press('Enter')
  await admin.getByRole('button', { name: `Refund ${trip.code}` }).click()
  await admin.getByLabel('Rupees to refund').fill('50')
  await admin.getByLabel('Reason').fill('Arrived late')
  await admin.getByRole('button', { name: 'Refund', exact: true }).click()
  await expect(admin.getByText('Refunded ₹50: Arrived late')).toBeVisible()
  expect((await mina.call('GET', `/v1/trips/${trip.id}`)).body.payment).toMatchObject({ state: 'partially_refunded', refunded_paise: 5000 })
  for (const page of [owner, admin]) await clean(page)
})
