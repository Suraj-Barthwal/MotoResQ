import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  workers: 3,
  fullyParallel: true, // every test has its own accounts and providers
  expect: { timeout: 10_000 },
  retries: 0,
  use: { baseURL: 'http://localhost:3000', viewport: { width: 390, height: 844 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
})
