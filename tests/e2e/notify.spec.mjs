import { chromium, expect, test } from '@playwright/test'
import { createECDH, randomBytes } from 'node:crypto'
import { account, database } from '../helpers.mjs'
import { person } from './people.mjs'

let db
test.beforeAll(async () => { db = await database() })
test.afterAll(() => db.end())
const tell = async (u, kind, data = {}) => {
  await db.query('insert into public.notifications (user_id, kind, data) values ($1, $2, $3)', [u.id, kind, data])
}

test('the bell counts, the list explains, and reading clears it', async ({ browser }) => {
  const u = await account('Asha'), page = await person(browser, u)
  await tell(u, 'accepted', { provider: 'Clock Pump' }); await tell(u, 'message', { from: 'driver', text: 'By the blue gate' })
  await page.goto('/account')
  await page.getByRole('link', { name: 'Notifications, 2 unread' }).click()
  await expect(page.getByRole('link', { name: /Message from the driver.*New.*By the blue gate/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Clock Pump accepted/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/notes.png` })
})

test('turning on push saves this browser, and signing out forgets it', async ({ browser }) => {
  const u = await account('Asha'), page = await person(browser, u)
  await page.context().grantPermissions(['notifications'])
  // The test browser has no push company behind it, so that one part is played here.
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys()
  const sub = { endpoint: `https://fcm.googleapis.com/fcm/send/${u.id}`, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } }
  await page.addInitScript((s) => {
    let on = null
    Notification.requestPermission = async () => 'granted'
    Object.defineProperty(Notification, 'permission', { get: () => on || sessionStorage.asked ? 'granted' : 'default' })
    PushManager.prototype.subscribe = async (o) => { if (o.applicationServerKey.length !== 65) throw new Error('bad key'); sessionStorage.asked = 1; return on = { endpoint: s.endpoint, toJSON: () => s, unsubscribe: async () => { on = null; return true } } }
    PushManager.prototype.getSubscription = async () => on
  }, sub)
  const rows = async () => (await db.query('select 1 from public.push_subscriptions where user_id = $1 and endpoint = $2', [u.id, sub.endpoint])).rowCount
  await page.goto('/notifications')
  await page.getByRole('button', { name: 'Turn on notifications' }).click()
  await expect(page.getByText('Notifications are on for this device.')).toBeVisible()
  expect(await rows()).toBe(1)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible()
  await expect.poll(rows).toBe(0)
})

test('a push message is shown in plain words, and the offline page still offers the helplines', async () => {
  // The small test browser cannot show notifications, a full Chrome can.
  const browser = await chromium.launch({ channel: process.env.CI ? 'chromium' : 'chrome' })
  const context = await browser.newContext({ baseURL: 'http://localhost:3000', viewport: { width: 390, height: 844 } }), page = await context.newPage()
  await context.grantPermissions(['notifications'], { origin: 'http://localhost:3000' })
  const cdp = await context.newCDPSession(page)
  let id
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => { id = e.registrations.find((r) => !r.isDeleted)?.registrationId ?? id })
  await cdp.send('ServiceWorker.enable')
  await page.goto('/')
  await page.evaluate(async () => { const { active } = await navigator.serviceWorker.ready; while (active.state !== 'activated') await new Promise((ok) => setTimeout(ok, 50)) })
  // Note what the worker shows. Asking Chrome for its list instead makes it lose messages that are just appearing.
  const worker = context.serviceWorkers()[0]
  await worker.evaluate(() => { self.shown = []; const show = registration.showNotification.bind(registration); registration.showNotification = (title, o) => show(title, o).then(() => { self.shown.push([title, o.body, o.data.url, o.tag]) }) })
  await expect.poll(() => id).toBeTruthy()
  const push = (n) => cdp.send('ServiceWorker.deliverPushMessage', { origin: 'http://localhost:3000', registrationId: id, data: JSON.stringify(n) })
  const shown = () => worker.evaluate(() => self.shown.at(-1))
  await push({ id: '1', kind: 'on_the_way', trip_id: 'abc', side: 'customer', data: { driver: 'Ravi' } })
  await expect.poll(shown).toEqual(['Ravi is on the way', 'Follow them on the map.', '/trip/abc', 'abc'])
  await push({ id: '2', kind: 'arrived', trip_id: 'abc', side: 'customer', data: { driver: 'Ravi' } })
  await expect.poll(shown).toEqual(['Ravi has arrived', 'Give them your PIN so they can start.', '/trip/abc', 'abc'])
  await context.setOffline(true)
  await page.goto('/account')
  await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible()
  await expect(page.getByRole('link', { name: '112 All emergencies' })).toHaveAttribute('href', 'tel:112')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/offline.png` })
  await context.setOffline(false)
  await expect(page.getByRole('heading', { name: 'You are offline' })).toHaveCount(0)
  await browser.close()
})
