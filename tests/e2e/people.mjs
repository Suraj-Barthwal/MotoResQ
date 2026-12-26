import { expect } from '@playwright/test'

const spot = { latitude: 30.3780, longitude: 78.0850 }
/** One person on their own device, signed in through the real form. */
export async function person(browser, who, geolocation = spot) {
  const page = await (await browser.newContext({ permissions: ['geolocation'], geolocation, viewport: { width: 390, height: 844 } })).newPage()
  page.bad = []
  page.on('pageerror', (e) => page.bad.push(e.message))
  await page.goto('/sign-in')
  await page.getByLabel('Email').fill(who.email)
  await page.getByLabel('Password').fill(who.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/sign-in/)
  return page
}
/** Paying in cash unless told otherwise. */
export const book = async (page, name, pay = 'Cash to the helper') => {
  await page.goto('/')
  await page.getByRole('button', { name: /Out of fuel/ }).click()
  await page.locator('label', { has: page.getByRole('radio', { name: new RegExp(name) }) }).click()
  await page.locator('label', { hasText: pay }).click()
  // Reaching the last button must scroll the panel, not push the whole screen away.
  await page.getByRole('button', { name: /^Ask for help/ }).scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => [document.querySelector('.map-page').scrollTop, document.body.scrollTop, scrollY])).toEqual([0, 0, 0])
  await page.getByRole('button', { name: /^Ask for help/ }).click()
  await expect(page).toHaveURL(/\/trip\//)
}
