import { expect, test } from '@playwright/test'

const at = { permissions: ['geolocation'], geolocation: { latitude: 30.3245, longitude: 78.0418 } }
const total = async (page) => Number((await page.locator('dl dd').last().textContent()).replace(/[^0-9]/g, ''))

test.describe('with location allowed', () => {
  test.use(at)
  test('stranded driver finds petrol without an account', async ({ page }) => {
    const bad = []
    page.on('pageerror', (e) => bad.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error') bad.push(m.text()) })
    await page.goto('/')
    await expect(page.getByRole('link', { name: /112/ })).toHaveAttribute('href', 'tel:112')
    await expect(page.getByText(/Near Clock Tower/).first()).toBeAttached()
    await page.getByRole('button', { name: /Out of fuel/ }).click()
    await expect(page.getByText('3 litres', { exact: true })).toBeVisible()
    await expect(page.getByText('Best match')).toBeVisible()
    await expect(page.locator('.map-time[aria-pressed=true]')).toHaveCount(1)

    await expect.poll(async () => Number(await page.locator('[data-streets]').getAttribute('data-streets')), { timeout: 20_000 }).toBeGreaterThan(5)

    // Lines add up, and one litre more costs exactly one litre more.
    const lines = (await page.locator('dl dd').allTextContents()).map((x) => Number(x.replace(/[^0-9]/g, '')))
    expect(lines[0] + lines[1] + lines[2]).toBe(lines[3])
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await expect(page.locator('dl')).toContainText('4 litres')
    await expect.poll(() => total(page)).toBe(lines[3] + 95)

    // Another provider can be chosen, in the list or on the map.
    const second = page.getByRole('radio', { name: /Demo Pump/ }).nth(1)
    await page.locator('label', { has: page.getByRole('radio', { name: /Demo Pump/ }) }).nth(1).click()
    await expect(page.locator('dl')).toHaveCount(1)
    await expect(second).toBeChecked()

    // Refresh keeps the step, place and quantity. Back returns to the services.
    await page.reload()
    await expect(page.locator('dl')).toContainText('4 litres')
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'What do you need?' })).toBeVisible()
    const canvas = await page.locator('canvas').boundingBox()
    expect(canvas.width).toBeGreaterThan(380)
    expect(canvas.height).toBeGreaterThan(700)
    expect(bad).toEqual([])
  })

  test('towing asks for a destination first', async ({ page }) => {
    await page.goto('/?need=tow')
    await expect(page.getByRole('heading', { name: 'Where should we tow it?' })).toBeVisible()
    await expect(page.getByText('Who should come?')).toHaveCount(0)
    // With the sheet fully open, nothing from the map may cover the emergency numbers.
    await page.getByRole('button', { name: 'Show more details' }).click()
    await page.getByRole('link', { name: /108/ }).click({ trial: true, position: { x: 150, y: 12 } })
    await page.getByLabel('Search for a garage or address').fill('isbt')
    await page.getByRole('button', { name: /ISBT Dehradun/ }).click()
    await expect(page.getByText('Who should come?')).toBeVisible()
    await expect(page.locator('.map-flag')).toHaveCount(1)
  })

  test('booking details still work when the map source is down', async ({ page }) => {
    await page.route('**/tiles.openfreemap.org/**', (r) => r.abort())
    await page.goto('/?need=fuel')
    await expect(page.getByText('The map cannot be shown right now', { exact: false })).toBeVisible()
    await expect(page.getByText('Best match')).toBeVisible()
  })

  test('a server failure is explained and can be retried', async ({ page }) => {
    let broken = true
    await page.route('**/v1/providers/nearby**', (r) => broken ? r.abort() : r.continue())
    await page.goto('/?need=fuel')
    await expect(page.getByText('We cannot reach MotoResQ right now', { exact: false })).toBeVisible()
    broken = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('Best match')).toBeVisible()
  })
})

test('without location permission, search and the map still work', async ({ page }) => {
  await page.goto('/?need=fuel')
  await expect(page.getByText('We need your location')).toBeVisible()
  await page.getByRole('button', { name: 'Use my location' }).click()
  await expect(page.getByText('Location is blocked.')).toBeVisible()
  await page.getByLabel('Where are you?', { exact: true }).fill('clock')
  await page.getByRole('button', { name: /Clock Tower/ }).click()
  await expect(page.getByText('Best match')).toBeVisible()
  // Moving the pin by tapping the map changes the address.
  const before = await page.getByText('Help comes to').textContent()
  await page.waitForTimeout(1200)
  await page.locator('canvas').click({ position: { x: 60, y: 200 } })
  await expect(page.getByText('Help comes to')).not.toHaveText(before)
})

test.describe('far away', () => {
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 28.61, longitude: 77.2 } })
  test('people outside the city are told so', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByText('We are not in that area yet.', { exact: false })).toBeVisible()
  })
})

test.describe('a computer that only knows the area', () => {
  // As reported: someone in Clement Town whose laptop answered with a road kilometres away.
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 30.323735, longitude: 78.009755, accuracy: 3000 } })
  test('a rough location is never taken as the place', async ({ page }) => {
    await page.goto('/?need=fuel')
    await expect(page.getByText('within about 3 km')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText(/Kanwali/)).toHaveCount(0)
    await expect(page.getByText('Who should come?')).toHaveCount(0)
    const where = page.getByLabel('Where are you?', { exact: true })
    await where.fill('clement')
    await page.getByRole('button', { name: /^Clement Town Near/ }).click()
    await expect(page.getByText('Help comes to')).toHaveText('Help comes to Clement Town')
    await expect(page.getByText('Best match')).toBeVisible()
  })
  test('a better reading that follows is used by itself', async ({ page, context }) => {
    await page.goto('/')
    await page.waitForTimeout(1500)
    await context.setGeolocation({ latitude: 30.2687, longitude: 78.0061, accuracy: 20 })
    await expect(page.getByText('Accurate to about 20 m', { exact: false })).toBeVisible()
    await expect(page.getByLabel('Where are you?', { exact: true })).toHaveValue(/Clement Town/)
  })
})

test.describe('a computer with its Wi-Fi off', () => {
  // As reported: Windows itself answered 50 000 m.
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 30.33, longitude: 78.03, accuracy: 50000 } })
  test('is told why it cannot be found, and typing the place works', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByText('within about 50 km', { exact: false })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('turn on Wi-Fi', { exact: false })).toBeVisible()
    await expect(page.getByRole('button', { name: 'I am at the pin' })).toHaveCount(0)
    if (process.env.SHOTS) { await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForTimeout(4000); await page.screenshot({ path: `${process.env.SHOTS}/wifi-off.png` }) }
    await page.getByLabel('Where are you?', { exact: true }).fill('clement')
    await page.getByRole('button', { name: /^Clement Town Near/ }).click()
    await expect(page.getByLabel('Where are you?', { exact: true })).toHaveValue('Clement Town')
    await page.getByRole('button', { name: /Out of fuel/ }).click()
    await expect(page.getByText('Best match')).toBeVisible()
  })
})
