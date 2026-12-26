import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { database, SUPABASE } from '../helpers.mjs'

const password = randomUUID()
const address = (who) => `${who}-${randomUUID().slice(0, 8)}@motoresq.test`

async function mailLink(email) {
  for (let i = 0; i < 40; i++) {
    const mails = await (await fetch(`${SUPABASE}/mail`)).json()
    const m = mails.findLast((x) => x.to.includes(email))
    if (m) return m.body.match(/href="([^"]+)"/)[1].replaceAll('&amp;', '&')
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`No email for ${email}`)
}

/** Signs up through the real form and opens the real confirmation email. */
async function signUp(page, name, email) {
  await page.goto('/sign-in')
  await page.getByRole('button', { name: 'New here? Create an account' }).click()
  await page.getByLabel('Full name').fill(name)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
  await page.goto(await mailLink(email))
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
}

test('customer, provider, admin and driver each get exactly their own access', async ({ browser }) => {
  const person = async () => {
    const page = await (await browser.newContext({ permissions: ['geolocation'], geolocation: { latitude: 30.3165, longitude: 78.0322 } })).newPage()
    page.on('pageerror', (e) => { throw e })
    return page
  }
  const [customer, owner, admin, driver] = await Promise.all([person(), person(), person(), person()])
  const mail = { customer: address('customer'), owner: address('owner'), admin: address('boss'), driver: address('driver') }

  await customer.goto('/')
  await expect(customer.getByRole('link', { name: /112/ })).toHaveAttribute('href', 'tel:112')
  await expect(customer.getByRole('link', { name: /108/ })).toHaveAttribute('href', 'tel:108')
  await expect(customer.getByRole('button', { name: /Out of fuel/ })).toBeVisible()
  await customer.goto('/admin')
  await expect(customer).toHaveURL(/sign-in\?next=%2Fadmin/)

  await Promise.all([signUp(customer, 'Asha Rawat', mail.customer), signUp(owner, 'Ravi Negi', mail.owner), signUp(admin, 'Boss', mail.admin), signUp(driver, 'Karan Mehra', mail.driver)])

  // Customer: details survive a refresh, and the admin page stays closed.
  await customer.getByLabel('Mobile number').fill('12')
  await customer.getByRole('button', { name: 'Save' }).click()
  await expect(customer.getByText('must include the country code')).toBeVisible()
  await customer.getByLabel('Mobile number').fill('+91 98765 43210')
  await customer.getByRole('button', { name: 'Save' }).click()
  await expect(customer.getByText('Saved.')).toBeVisible()
  await customer.getByRole('button', { name: 'Add vehicle' }).click()
  await customer.getByLabel('Make and model').fill('Honda Activa')
  await customer.getByLabel('Number plate').fill('uk07 ab 1234')
  await customer.getByRole('button', { name: 'Add vehicle' }).click()
  await customer.reload()
  await expect(customer.getByText('UK07AB1234')).toBeVisible()
  await customer.goto('/admin')
  await expect(customer.getByRole('heading', { name: 'You do not have access to this page.' })).toBeVisible()

  // Owner applies and waits.
  await owner.goto('/provider')
  const pump = `Test Pump ${randomUUID().slice(0, 6)}`
  await owner.getByLabel('Business name').fill(pump)
  await owner.getByLabel('Business phone').fill('+91 98765 43211')
  await owner.getByLabel('Address').fill('Rajpur Road, Dehradun')
  await owner.getByRole('button', { name: 'Use my location' }).click()
  await expect(owner.locator('form').getByRole('status').last()).not.toBeEmpty()
  await owner.getByLabel('Fuel delivery').check()
  await owner.getByRole('button', { name: 'Send for review' }).click()
  await expect(owner.getByRole('heading', { name: 'Under review' })).toBeVisible()

  // Admin approves.
  const db = await database()
  await db.query("update public.profiles set role = 'admin' where id = (select id from auth.users where email = $1)", [mail.admin])
  await db.end()
  await admin.goto('/admin?tab=providers')
  await admin.getByRole('button', { name: `Approve ${pump}` }).click()
  await expect(admin.getByRole('heading', { name: pump })).toBeHidden()

  // Owner goes online and invites the driver.
  await owner.reload()
  await owner.getByRole('button', { name: 'Go online' }).click()
  await expect(owner.getByText('Taking requests', { exact: true })).toBeVisible()
  await owner.getByRole('button', { name: 'Drivers', exact: true }).click()
  await owner.getByLabel('Driver’s email').fill(mail.driver)
  await owner.getByRole('button', { name: 'Create invite link' }).click()
  const link = await owner.getByText('/invite#').textContent()

  // The link does nothing for the wrong person, and works for the right one.
  await customer.goto(link)
  await expect(customer).toHaveURL(/\/invite$/)
  await customer.getByLabel('Vehicle number plate').fill('UK07CD5678')
  await customer.getByRole('button', { name: 'Join' }).click()
  await expect(customer.getByText('sent to a different email')).toBeVisible()
  await driver.goto(link)
  await driver.getByLabel('Your phone').fill('+91 98765 43212')
  await driver.getByLabel('Vehicle number plate').fill('UK07CD5678')
  await driver.getByRole('button', { name: 'Join' }).click()
  await expect(driver.getByRole('heading', { name: `You drive for ${pump}` })).toBeVisible()
  await owner.reload()
  await expect(owner.getByText('Karan Mehra')).toBeVisible()

  // Signing out closes the door.
  await driver.getByRole('button', { name: 'Sign out' }).click()
  await expect(driver.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible()
  await driver.goto('/driver')
  await expect(driver).toHaveURL(/sign-in/)
})
