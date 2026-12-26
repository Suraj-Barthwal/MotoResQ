import { expect, test } from '@playwright/test'
import { account, crew, database } from '../helpers.mjs'
import { book, person } from './people.mjs'

const pump = { lat: 30.3790, lng: 78.0860 }
const spot = { latitude: 30.3780, longitude: 78.0850 }
let db
const made = []
test.beforeAll(async () => { db = await database() })
test.afterAll(async () => {
  await db.query('update public.providers set online = false where id = any($1)', [made.map((p) => p.id)])
  await db.query("update public.trips set status = 'cancelled_by_customer', ended_at = now() where private.trip_is_open(status) and provider_id = any($1)", [made.map((p) => p.id)])
  await db.end()
})
async function shop(name, at = pump) {
  const p = await crew(db, name, at)
  made.push(p)
  return p
}
test('customer, pump and driver finish a fuel delivery on three devices', async ({ browser }) => {
  const name = `Core Pump ${Date.now() % 100000}`
  const [p, asha] = await Promise.all([shop(name), account('Asha')])
  await asha.call('PATCH', '/v1/me', { phone: '+91 98765 43210' })
  const at = { latitude: pump.lat, longitude: pump.lng }
  const [customer, owner, driver] = await Promise.all([person(browser, asha), person(browser, p.owner, at), person(browser, p.drivers[0], at)])
  await owner.goto('/provider')
  await expect(owner.getByText('Waiting for requests.', { exact: false })).toBeVisible()
  await driver.goto('/driver')
  await expect(driver.getByText('No job right now.')).toBeVisible()

  await book(customer, name, 'Card, held now')
  // Nobody is asked before the bank holds the amount.
  await customer.getByLabel('Test card').selectOption('4000003560000008')
  await customer.getByRole('button', { name: /^Hold ₹/ }).click()
  await expect(customer.getByRole('heading', { name: `Asking ${name}` })).toBeVisible()
  await expect(customer.getByText('seconds left to answer')).toBeVisible()
  // The request reaches the pump within a few seconds, without a reload, and says what it needs to decide.
  const card = owner.getByRole('region', { name: 'New request' })
  await expect(card).toBeVisible({ timeout: 4000 })
  await expect(card.getByRole('heading', { name: 'Out of fuel: Petrol, 3 litres' })).toBeVisible()
  await expect(card.getByText('You earn')).toBeVisible()
  await card.getByRole('button', { name: 'Accept' }).click()
  await expect(customer.getByRole('heading', { name: `${name} is coming` })).toBeVisible()
  await owner.getByRole('button', { name: 'Send Driver 1' }).click()

  await expect(customer.getByRole('heading', { name: 'Driver 1 will help you' })).toBeVisible()
  await expect(customer.getByRole('region', { name: 'Your helper' }).getByText('UK07ZZ0000')).toBeVisible()
  await expect(customer.getByRole('link', { name: 'Call Driver 1' })).toHaveAttribute('href', /^tel:\+91/)
  const pin = (await customer.locator('[data-pin]').first().textContent()).trim()
  expect(pin).toMatch(/^\d{4}$/)
  // Both sides survive a refresh in the middle of the job.
  await Promise.all([customer.reload(), driver.reload(), owner.reload()])
  await expect(customer.getByText(pin)).toBeVisible()

  // Messages arrive on the other phone by themselves.
  await customer.getByRole('button', { name: 'Message Driver 1' }).click()
  await customer.getByRole('textbox', { name: 'Write a message' }).fill('गाड़ी के पास हूँ')
  await customer.getByRole('button', { name: 'Send', exact: true }).click()
  await driver.getByRole('button', { name: /Message Asha.*1 new/ }).click({ timeout: 5000 })
  await expect(driver.getByRole('log')).toContainText('गाड़ी के पास हूँ')
  await driver.getByRole('button', { name: 'On my way' }).click()
  await expect(customer.getByRole('log')).toContainText('On my way')
  await customer.getByRole('button', { name: 'Close messages' }).click()
  await driver.getByRole('button', { name: 'Close messages' }).click()

  await driver.getByRole('button', { name: 'Start: go and collect it' }).click()
  await expect(customer.getByRole('heading', { name: 'Driver 1 is getting your petrol' })).toBeVisible()
  await driver.getByRole('button', { name: 'I have collected it' }).click()
  await driver.getByRole('button', { name: 'Go to the customer' }).click()
  await expect(customer.getByRole('heading', { name: 'Driver 1 is on the way' })).toBeVisible()
  // The driver's phone moves; the marker moves on the customer's map, and on a friend's who has only the link.
  const marker = customer.getByRole('img', { name: 'Driver 1 on the map' })
  await expect(marker).toBeVisible()
  await customer.getByRole('button', { name: 'Share this trip' }).click()
  const friend = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  await friend.goto(await customer.getByLabel('Trip link').inputValue())
  await expect(friend.getByRole('heading', { name: 'Driver 1 is on the way' })).toBeVisible()
  await expect(friend.getByText(pin)).toHaveCount(0)
  const halfway = { latitude: 30.3784, longitude: 78.0855 }
  await driver.context().setGeolocation(halfway)
  await expect(marker).toHaveAttribute('data-at', '30.3784,78.0855', { timeout: 7000 })
  await expect(friend.getByRole('img', { name: 'Driver 1 on the map' })).toHaveAttribute('data-at', '30.3784,78.0855')
  await expect(owner.getByRole('img', { name: 'Driver 1, on a job' })).toHaveAttribute('data-at', '30.3784,78.0855')
  await expect(driver.locator('.maplibregl-canvas')).toBeVisible()

  // Without signal the driver can still tap a stage; it counts here at once and reaches the customer later.
  await driver.context().setOffline(true)
  await driver.getByRole('button', { name: 'I have arrived' }).click()
  await expect(driver.getByText('Saved on this phone.', { exact: false })).toBeVisible()
  await expect(driver.getByLabel('Customer’s PIN')).toBeVisible()
  await expect(customer.getByRole('heading', { name: 'Driver 1 is on the way' })).toBeVisible()
  await driver.context().setOffline(false)
  await expect(customer.getByRole('heading', { name: 'Driver 1 is here' })).toBeVisible()
  await driver.getByLabel('Customer’s PIN').fill(pin === '1111' ? '2222' : '1111')
  await driver.getByRole('button', { name: 'Check PIN and start' }).click()
  await expect(driver.getByText('That PIN does not match. Tries left: 4.')).toBeVisible()
  await driver.getByLabel('Customer’s PIN').fill(pin)
  await driver.getByRole('button', { name: 'Check PIN and start' }).click()
  await expect(driver.getByText('Paid in the app. Do not take cash.')).toBeVisible()
  await driver.getByRole('button', { name: 'Finish the job' }).click()
  await expect(customer.getByRole('heading', { name: 'All done' })).toBeVisible()
  await customer.getByText('How was your helper?').waitFor()
  await expect(customer.getByText(/^Paid ₹[\d,]+ with Visa 0008/)).toBeVisible()
  await customer.locator('label', { has: customer.getByRole('radio', { name: '5 stars' }) }).click()
  await customer.getByRole('button', { name: 'Send rating' }).click()
  await expect(customer.getByText('You gave 5 out of 5.', { exact: false })).toBeVisible()
  await driver.locator('label', { has: driver.getByRole('radio', { name: '4 stars' }) }).click()
  await driver.getByRole('button', { name: 'Send rating' }).click()
  await expect(driver.getByText('You gave 4 out of 5.', { exact: false })).toBeVisible()
  await expect(driver.getByText('Cash with you')).toBeVisible()
  await expect(friend.getByRole('heading', { name: 'This trip is over' })).toBeVisible()
  await expect(driver.getByText('No job right now.')).toBeVisible()
  await expect(owner.getByText('No jobs right now.', { exact: false })).toBeVisible()

  await customer.goto('/account')
  await customer.getByRole('link', { name: /Fuel delivery: Petrol, 3 litres/ }).click()
  await customer.getByRole('button', { name: 'Ask for this again' }).click()
  await expect(customer).toHaveURL(/need=fuel/)
  expect([...customer.bad, ...owner.bad, ...driver.bad]).toEqual([])
})

test('declining asks the next provider; the customer can come back to the request and cancel it', async ({ browser }) => {
  const n = Date.now() % 100000
  const [a, b, asha] = await Promise.all([shop(`Alpha ${n}`), shop(`Beta ${n}`, { lat: 30.3795, lng: 78.0865 }), account('Asha')])
  const [customer, first] = await Promise.all([person(browser, asha), person(browser, a.owner)])
  await first.goto('/provider')
  await book(customer, `Alpha ${n}`)
  await first.getByRole('button', { name: 'Decline' }).click()
  await expect(first.getByRole('region', { name: 'New request' })).toHaveCount(0)
  await expect(customer.getByRole('heading', { name: /^Asking / })).not.toHaveText(`Asking Alpha ${n}`)

  await customer.goto('/')
  await customer.getByRole('link', { name: 'Open it' }).click()
  await customer.getByRole('button', { name: 'Cancel request' }).click()
  await expect(customer.getByText('Cancel this request? It is free.')).toBeVisible()
  await customer.getByRole('button', { name: 'Yes, cancel' }).click()
  await expect(customer.getByRole('heading', { name: 'You cancelled this request' })).toBeVisible()
  // Someone else's request is not shown.
  const other = await person(browser, await account('Nosy'))
  await other.goto(customer.url())
  await expect(other.getByText('We could not find that request.')).toBeVisible()
  expect(b.id).toBeTruthy()
})

test('losing the connection keeps the last state on screen and catches up afterwards', async ({ browser }) => {
  const name = `Gamma ${Date.now() % 100000}`
  const [p, asha] = await Promise.all([shop(name), account('Asha')])
  const customer = await person(browser, asha)
  await book(customer, name)
  const offer = (await p.owner.call('GET', '/v1/provider/offers')).body.offers[0]
  await customer.context().setOffline(true)
  await expect(customer.getByText(/^Not up to date/)).toBeVisible()
  await expect(customer.getByRole('heading', { name: `Asking ${name}` })).toBeVisible()
  expect((await p.owner.call('POST', `/v1/offers/${offer.id}/accept`)).status).toBe(200)
  await customer.context().setOffline(false)
  await expect(customer.getByRole('heading', { name: `${name} is coming` })).toBeVisible()
  await expect(customer.getByText(/^Not up to date/)).toHaveCount(0)
})

test('a new pump sees why it gets no requests and fixes it', async ({ browser }) => {
  const p = await shop(`Delta ${Date.now() % 100000}`)
  await db.query('update public.provider_items set stock = 0 where provider_id = $1', [p.id])
  await db.query('update public.drivers set online = false where provider_id = $1', [p.id])
  const at = { latitude: pump.lat, longitude: pump.lng }
  const [owner, driver] = await Promise.all([person(browser, p.owner, at), person(browser, p.drivers[0], at)])
  await owner.goto('/provider')
  await expect(owner.getByText('You have no fuel in stock', { exact: false })).toBeVisible()
  await expect(owner.getByText('No driver is online', { exact: false })).toBeVisible()
  await owner.getByRole('button', { name: 'Prices and stock' }).click()
  const petrol = owner.getByRole('group', { name: 'Petrol' })
  await petrol.getByLabel('In stock (litres)').fill('60')
  await petrol.getByLabel('Price per litre').fill('99.5')
  await owner.getByRole('button', { name: 'Save' }).click()
  await expect(owner.getByText('Saved.')).toBeVisible()
  await owner.getByRole('button', { name: 'Now', exact: true }).click()
  await expect(owner.getByText('No driver is online', { exact: false })).toBeVisible()
  await expect(owner.getByText('You have no fuel in stock', { exact: false })).toHaveCount(0)
  await db.query("update public.driver_locations set received_at = now() - interval '1 hour' where driver_id = $1", [p.drivers[0].driverId])
  await driver.goto('/driver')
  await driver.getByRole('button', { name: 'Go online' }).click()
  await expect(driver.getByText('You are online.', { exact: false })).toBeVisible()
  await expect(owner.getByText('No driver is online', { exact: false })).toHaveCount(0)
})

test('photos, SOS and a lost driver signal', async ({ browser }) => {
  const name = `Epsilon ${Date.now() % 100000}`
  const [p, asha] = await Promise.all([shop(name), account('Asha')])
  const customer = await person(browser, asha)
  await customer.goto('/')
  await customer.getByRole('button', { name: /Out of fuel/ }).click()
  await customer.locator('label', { has: customer.getByRole('radio', { name: new RegExp(name) }) }).click()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  await customer.locator('input[type=file]').setInputFiles({ name: 'tank.png', mimeType: 'image/png', buffer: png })
  await expect(customer.getByText('Photo added.')).toBeVisible()
  await customer.locator('label', { hasText: 'Cash to the helper' }).click()
  await customer.getByRole('button', { name: /^Ask for help/ }).click()
  await expect(customer).toHaveURL(/\/trip\//)
  await expect(customer.getByRole('img', { name: 'Photo of the problem' })).toHaveJSProperty('complete', true)
  const offer = (await p.owner.call('GET', '/v1/provider/offers')).body.offers[0]
  await p.owner.call('POST', `/v1/offers/${offer.id}/accept`)
  await p.owner.call('POST', `/v1/trips/${offer.trip_id}/driver`, {})
  await p.drivers[0].call('POST', `/v1/trips/${offer.trip_id}/advance`, { to: 'en_route_to_pickup' })
  // On a wide screen it has to stay clear of the side panel. A trial click fails when something covers it.
  await customer.setViewportSize({ width: 1280, height: 800 })
  await customer.getByRole('button', { name: 'SOS', exact: true }).click({ trial: true })
  await customer.setViewportSize({ width: 390, height: 844 })
  await customer.getByRole('button', { name: 'SOS' }).click()
  const sos = customer.getByRole('dialog', { name: 'Get help now' })
  await expect(sos.getByRole('link', { name: /112/ })).toHaveAttribute('href', 'tel:112')
  await expect(sos).toContainText('MotoResQ does not alert the police')
  await sos.getByRole('button', { name: 'I am safe' }).click()
  // Nothing more comes from the driver's phone.
  await p.drivers[0].call('POST', '/v1/driver/locations', { positions: [{ ...pump, recorded_at: new Date().toISOString(), accuracy_m: 5 }] })
  await expect(customer.getByText('No signal from your helper.', { exact: false })).toBeVisible({ timeout: 35000 })
  expect(customer.bad).toEqual([])
})

test('the demo driver brings help without a second person', async ({ browser }) => {
  const s = await account('Asha')
  const customer = await person(browser, s)
  const near = (await s.call('GET', `/v1/providers/nearby?service_id=fuel&item_id=petrol&quantity=2&lat=${spot.latitude}&lng=${spot.longitude}`)).body.providers.filter((p) => p.is_demo)
  test.skip(!near.length, 'every demo driver is busy')
  const trip = (await s.call('POST', '/v1/trips', { service_id: 'fuel', item_id: 'petrol', quantity: 2, lat: spot.latitude, lng: spot.longitude, payment_method: 'cash', provider_id: near[0].id }, { 'Idempotency-Key': crypto.randomUUID() })).body
  await customer.goto(`/trip/${trip.id}`)
  const marker = customer.locator('.map-vehicle')
  await expect(marker).toBeVisible({ timeout: 20000 })
  await expect.poll(async () => (await s.call('GET', `/v1/trips/${trip.id}`)).body.status, { timeout: 20000 }).toBe('en_route_to_pickup')
  const first = await marker.getAttribute('data-at')
  await expect(marker).not.toHaveAttribute('data-at', first)
  await s.call('POST', `/v1/trips/${trip.id}/cancel`, {})
})
