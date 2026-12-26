import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { account, application, crew, database, until } from '../helpers.mjs'
import { person } from './people.mjs'

// A corner of the city that no other browser test uses.
const pump = { lat: 30.2700, lng: 78.0650 }, spot = { latitude: 30.2710, longitude: 78.0660 }
let db
const made = []
test.beforeAll(async () => { db = await database() })
test.afterAll(async () => {
  await db.query("update public.trips set status = 'cancelled_by_customer', ended_at = now() where private.trip_is_open(status) and provider_id = any($1)", [made])
  await db.query('update public.providers set online = false where id = any($1)', [made])
  await db.end()
})
const boss = async () => { const b = await account('Boss'); await db.query("update public.profiles set role = 'admin' where id = $1", [b.id]); return b }
const tab = (page, name) => page.getByRole('button', { name, exact: true }).click()
const wide = (page) => page.setViewportSize({ width: 1280, height: 900 })
/** No page may be wider than the screen it is on. */
const fits = async (page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true })

async function pumpAtWork(name) {
  const p = await crew(db, name, pump)
  made.push(p.id)
  const c = await account('Asha')
  const start = async () => {
    const t = (await c.call('POST', '/v1/trips', { service_id: 'fuel', item_id: 'petrol', quantity: 3, lat: spot.latitude, lng: spot.longitude, payment_method: 'cash', provider_id: p.id }, { 'Idempotency-Key': randomUUID() })).body
    const offer = await until('the offer', async () => (await p.owner.call('GET', '/v1/provider/offers')).body.offers.find((o) => o.trip_id === t.id))
    return { ...t, offer: offer.id }
  }
  const take = async (t) => {
    await p.owner.call('POST', `/v1/offers/${t.offer}/accept`)
    await p.owner.call('POST', `/v1/trips/${t.id}/driver`, { driver_id: p.drivers[0].driverId })
  }
  const finish = async (t) => {
    const pin = (await c.call('GET', `/v1/trips/${t.id}`)).body.pin
    for (const to of ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived', 'in_service', 'completed'])
      expect((await p.drivers[0].call('POST', `/v1/trips/${t.id}/advance`, { to, ...(to === 'in_service' ? { pin } : {}) })).status).toBe(200)
  }
  return { p, c, start, take, finish }
}

test('documents go from the applicant to the admin and back', async ({ browser }) => {
  const [u, b] = await Promise.all([account('Ravi'), boss()]), name = `Paper Pump ${randomUUID().slice(0, 6)}`
  await u.call('POST', '/v1/provider', application({ name, ...pump }))
  await db.query("update public.providers set created_at = '2020-01-01' where owner_id = $1", [u.id]) // first in a queue of 50
  const [owner, admin] = await Promise.all([person(browser, u), person(browser, b)])
  await wide(admin)
  await owner.goto('/provider')
  await owner.getByLabel('Document type').selectOption('Business registration')
  await owner.locator('input[type=file]').setInputFiles({ name: 'paper.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') })
  await expect(owner.getByText('Not checked yet')).toBeVisible()
  await fits(owner); await shot(owner, 'pending')

  await admin.goto('/admin?tab=providers')
  const row = admin.getByRole('listitem').filter({ has: admin.getByRole('heading', { name }) })
  await row.getByRole('button', { name: /1 document, 1 to check/ }).click()
  await expect(row.getByRole('link', { name: 'Open Business registration' })).toHaveAttribute('href', /token=/)
  await row.getByRole('button', { name: 'Do not accept Business registration' }).click()
  await row.getByLabel('What is wrong with it?').fill('The stamp is missing')
  await row.getByRole('button', { name: 'Confirm: Do not accept' }).click()
  await expect(row.getByText('Not accepted: The stamp is missing')).toBeVisible()
  await owner.reload()
  await expect(owner.getByText('Not accepted: The stamp is missing')).toBeVisible()
  await owner.getByRole('button', { name: 'Remove: Business registration' }).click()
  await expect(owner.getByText('No documents yet.')).toBeVisible()
  await admin.getByRole('button', { name: `Approve ${name}` }).click()
  await expect(admin.getByRole('heading', { name })).toHaveCount(0)
  made.push((await u.call('GET', '/v1/provider')).body.id)
  for (const page of [owner, admin]) expect(page.bad).toEqual([])
})

test('a provider sets hours, never misses a request, and sees history and reviews', async ({ browser }) => {
  const { p, c, start, take, finish } = await pumpAtWork(`Desk Pump ${randomUUID().slice(0, 6)}`)
  const owner = await person(browser, p.owner)
  await owner.goto('/provider?tab=business')
  await owner.getByRole('radio', { name: 'Only at these times' }).check()
  const today = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'Asia/Kolkata' }).format(new Date())
  await owner.getByRole('checkbox', { name: today }).uncheck()
  await fits(owner); await shot(owner, 'hours')
  await owner.getByRole('button', { name: 'Save' }).click()
  await expect(owner.getByText('You are outside your opening hours', { exact: false })).toBeVisible()
  await owner.reload()
  await expect(owner.getByRole('checkbox', { name: today })).not.toBeChecked()
  await owner.getByRole('radio', { name: 'Always open' }).check()
  await owner.getByRole('button', { name: 'Save' }).click()
  await expect(owner.getByText('You are outside your opening hours', { exact: false })).toHaveCount(0)

  const t = await start()
  await expect(owner.getByRole('region', { name: 'New request' })).toBeVisible() // while on another tab
  await take(t); await finish(t)
  await c.call('POST', `/v1/trips/${t.id}/ratings`, { stars: 5, comment: 'Quick and kind' })
  await tab(owner, 'History')
  await owner.getByText(`Details ${t.code}`).click()
  await owner.locator('label', { has: owner.getByRole('radio', { name: '4 stars' }) }).click()
  await owner.getByRole('button', { name: 'Send rating' }).click()
  await expect(owner.getByText('You gave 4 out of 5.', { exact: false })).toBeVisible()
  await fits(owner); await shot(owner, 'history')
  await tab(owner, 'Reviews')
  await expect(owner.getByText('Quick and kind')).toBeVisible()
  await fits(owner); await shot(owner, 'reviews')
  for (const name of ['Now', 'Earnings', 'Prices and stock', 'Drivers']) { await tab(owner, name); await expect(owner.getByText('Loading')).toHaveCount(0); await fits(owner) }
  expect(owner.bad).toEqual([])
})

test('a customer reports a problem, an admin reads the history and answers', async ({ browser }) => {
  const { c, start, take, finish } = await pumpAtWork(`Sorry Pump ${randomUUID().slice(0, 6)}`)
  const t = await start(); await take(t); await finish(t)
  const [asha, admin] = await Promise.all([person(browser, c), person(browser, await boss())])
  await asha.goto(`/trip/${t.id}`)
  await asha.getByRole('button', { name: 'Report a problem' }).click()
  await asha.getByLabel('What went wrong?').selectOption('The price')
  await asha.getByLabel('Tell us what happened').fill('They asked for ₹50 more')
  await asha.getByRole('button', { name: 'Send report' }).click()
  await expect(asha.getByText('We have your report')).toBeVisible()
  await shot(asha, 'reported')

  await admin.goto('/admin')
  await admin.getByRole('button', { name: /^Reports/ }).click()
  await admin.getByRole('button', { name: `Full history ${t.code}` }).click()
  const row = admin.getByRole('listitem').filter({ has: admin.getByRole('heading', { name: t.code }) })
  await expect(row.getByText('Finished', { exact: true })).toBeVisible()
  await fits(admin); await shot(admin, 'reports')
  await row.getByLabel('Your answer').fill('The pump will pay you back.')
  await admin.getByRole('button', { name: `Send answer ${t.code}` }).click()
  await expect(admin.getByRole('heading', { name: t.code })).toHaveCount(0)
  await asha.reload()
  await expect(asha.getByText('The pump will pay you back.')).toBeVisible()
  for (const page of [asha, admin]) expect(page.bad).toEqual([])
})

test('an admin watches live, ends a stuck request, reads figures and changes a service', async ({ browser }) => {
  const { c, p, start, take } = await pumpAtWork(`Live Pump ${randomUUID().slice(0, 6)}`)
  const t = await start(); await take(t)
  const [asha, admin] = await Promise.all([person(browser, c), person(browser, await boss())])
  await asha.goto(`/trip/${t.id}`)
  await wide(admin)
  await admin.goto('/admin')
  await expect(admin.getByRole('heading', { name: t.code })).toBeVisible()
  await expect(admin.getByRole('img', { name: `${t.code}: Out of fuel` })).toBeAttached()
  await expect(admin.getByRole('img', { name: new RegExp(`^Driver 1, .*on a job`) }).first()).toBeAttached()
  await expect(admin.getByRole('img', { name: 'Where you are' })).toHaveCount(0)
  await admin.locator('[data-streets]').waitFor()
  await shot(admin, 'live')
  await admin.getByRole('button', { name: `End this request ${t.code}` }).click()
  await admin.getByLabel('Reason (the customer and provider see this)').fill('The driver had an accident')
  await admin.getByRole('button', { name: 'Confirm: End this request' }).click()
  await expect(admin.getByRole('heading', { name: t.code })).toHaveCount(0)
  await expect(asha.getByRole('heading', { name: 'MotoResQ ended this request' })).toBeVisible()
  await expect(asha.getByText('The driver had an accident')).toBeVisible()

  await tab(admin, 'Trips')
  await admin.getByLabel('Request code, customer email or provider').fill(t.code)
  await admin.keyboard.press('Enter')
  await expect(admin.getByRole('listitem').filter({ has: admin.getByRole('heading', { name: t.code }) })).toHaveCount(1)
  await admin.getByRole('button', { name: `Full history ${t.code}` }).click()
  await expect(admin.getByText('Boss, admin')).toBeVisible()
  await shot(admin, 'trips')

  await tab(admin, 'Figures')
  const chart = admin.getByRole('group', { name: /^Requests per day/ })
  await chart.focus(); await admin.keyboard.press('ArrowLeft')
  const total = (await db.query("select count(*)::int as n from public.trips where (created_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date and cancel_reason is distinct from 'card_not_confirmed'")).rows[0].n
  const said = Number(await admin.getByRole('status').locator('strong').first().textContent())
  expect(Math.abs(said - total)).toBeLessThan(8) // other tests ask for help meanwhile
  await admin.getByText('Last 30 days').click()
  await admin.getByText('Show as a table').click()
  await expect(admin.getByRole('table').first().getByRole('row')).toHaveCount(31)
  await shot(admin, 'figures')

  await tab(admin, 'Services')
  await admin.getByRole('button', { name: 'Edit Lockout help' }).click()
  const text = `Doors opened, ${randomUUID().slice(0, 4)}`
  try {
    await admin.getByLabel('Description').fill(text)
    await shot(admin, 'services')
    await admin.getByRole('button', { name: 'Save' }).click()
    await expect(admin.getByText(text)).toBeVisible()
  } finally { await db.query("update public.services set description = 'Doors opened without damage' where id = 'lockout'") }
  await tab(admin, 'Settings')
  await expect(admin.getByLabel('Standard commission (percent)')).toHaveValue('15')
  await admin.getByLabel('Search distances').fill('5, 4')
  await admin.getByRole('button', { name: 'Save' }).click()
  await expect(admin.getByText('from near to far', { exact: false }).last()).toBeVisible()
  await expect(admin.getByText('Saved.')).toHaveCount(0)
  await shot(admin, 'settings')
  await admin.setViewportSize({ width: 360, height: 800 })
  for (const name of ['Live', 'Trips', 'Payments', 'Figures', 'Services', 'Settings']) { await tab(admin, name); await expect(admin.getByText('Loading')).toHaveCount(0); await fits(admin); if (name === 'Figures') await shot(admin, 'figures-phone') }
  expect(p.id && admin.bad).toEqual([])
  expect(asha.bad).toEqual([])
})
