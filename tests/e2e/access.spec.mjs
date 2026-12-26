// Checks every screen against WCAG 2.1 A and AA with axe, in light and dark, on a phone and a desktop, and with the keyboard.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { account, crew, database, until } from '../helpers.mjs'
import { person } from './people.mjs'

const at = { lat: 30.2900, lng: 78.0200 }
let db
const made = []
test.beforeAll(async () => { db = await database() })
test.afterAll(async () => {
  await db.query("update public.trips set status = 'cancelled_by_customer', ended_at = now() where private.trip_is_open(status) and provider_id = any($1)", [made])
  await db.query('update public.providers set online = false where id = any($1)', [made])
  await db.end()
})
async function check(page, name, ready) {
  await (ready ?? page.getByRole('heading', { level: 1 })).first().waitFor()
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).exclude('.maplibregl-canvas-container').analyze()
      const list = violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => `${n.target} ${n.any[0]?.message ?? ''}`).join(' | ')}`)
      expect.soft(list, `${name}, ${colorScheme}, ${width}px`).toEqual([])
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${name} is too wide at ${width}px`).toBeLessThanOrEqual(0)
    }
  }
}
const visit = async (page, pages) => { for (const [path, ready] of pages) { await page.goto(path); await page.waitForLoadState('networkidle').catch(() => {}); await check(page, path, ready?.(page)) } }

test('pages open to everyone', async ({ page }) => {
  await page.context().setGeolocation({ latitude: at.lat, longitude: at.lng }); await page.context().grantPermissions(['geolocation'])
  await visit(page, [['/'], ['/sign-in'], ['/?need=fuel'], ['/?need=tow'], ['/share/not-a-real-link'], ['/nowhere']])
})

test('customer, provider and driver during a job', async ({ browser }) => {
  const [p, c] = [await crew(db, 'Ramp Pump', at), await account('Asha')]
  made.push(p.id)
  const t = (await c.call('POST', '/v1/trips', { service_id: 'fuel', item_id: 'petrol', quantity: 2, ...at, payment_method: 'cash', provider_id: p.id }, { 'Idempotency-Key': randomUUID() })).body
  const [customer, owner, driver] = await Promise.all([person(browser, c), person(browser, p.owner), person(browser, p.drivers[0])])
  await visit(customer, [['/account'], ['/notifications']])
  await owner.goto('/provider'); await check(owner, 'incoming request', owner.getByRole('button', { name: /accept/i }))
  const offer = await until('the offer', async () => (await p.owner.call('GET', '/v1/provider/offers')).body.offers.find((o) => o.trip_id === t.id)).catch(() => null)
  if (offer) await p.owner.call('POST', `/v1/offers/${offer.id}/accept`)
  else { await db.query("update public.trip_offers set status = 'expired' where trip_id = $1 and status = 'pending'", [t.id]) }
  await visit(customer, [[`/trip/${t.id}`]])
  if (offer) {
    await p.owner.call('POST', `/v1/trips/${t.id}/driver`, { driver_id: p.drivers[0].driverId })
    await p.drivers[0].call('POST', `/v1/trips/${t.id}/advance`, { to: 'en_route_to_pickup' })
  }
  await visit(driver, [['/driver']])
  await visit(customer, [[`/trip/${t.id}`]])
  await visit(owner, [['/provider'], ['/provider?tab=history'], ['/provider?tab=earnings'], ['/provider?tab=reviews'], ['/provider?tab=prices'], ['/provider?tab=drivers'], ['/provider?tab=business']])
})

test('admin', async ({ browser }) => {
  const b = await account('Boss')
  await db.query("update public.profiles set role = 'admin' where id = $1", [b.id])
  const page = await person(browser, b)
  await page.goto('/admin'); await page.getByRole('heading', { level: 1 }).waitFor()
  const tabs = await page.locator('button[aria-pressed]').allTextContents()
  await check(page, 'admin')
  for (const name of tabs.slice(1)) {
    const button = page.locator('button[aria-pressed]').filter({ hasText: name }).first()
    if (!await button.count()) continue
    await button.click(); await page.waitForLoadState('networkidle').catch(() => {})
    await check(page, `admin, ${name}`)
  }
})

test('help can be found with the keyboard alone', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('heading', { level: 1 }).waitFor()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused()
  await page.keyboard.press('Enter'); await page.keyboard.press('Tab')
  const reached = []
  for (let i = 0; i < 12; i++) {
    reached.push(await page.evaluate(() => { const e = document.activeElement; const s = getComputedStyle(e); return { name: e.innerText, tag: e.outerHTML.slice(0, 120), ring: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2 } }))
    await page.keyboard.press('Tab')
  }
  expect(reached.filter((x) => !x.ring)).toEqual([])
  expect(reached.some((x) => x.name.includes('112'))).toBe(true)
  expect(reached.some((x) => /fuel/i.test(x.name))).toBe(true)
})
