// The public demo in a browser. Needs tools/local-stack/demo.sh, and the client built for the demo (see docs/deployment.md).
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e-demo', outputDir: './test-results/demo', timeout: 90_000, expect: { timeout: 10_000 }, workers: 1,
  webServer: { command: 'npx next start -p 3001', cwd: '../client', url: 'http://localhost:3001/robots.txt', env: { NEXT_DIST: '.next-demo' } },
  use: { baseURL: 'http://localhost:3001', viewport: { width: 390, height: 844 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
})
