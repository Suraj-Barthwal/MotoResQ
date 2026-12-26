// Builds the public demo next to the normal app, for trying it on this machine: npm run build:demo
import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'

const config = new URL('../tsconfig.json', import.meta.url), before = await readFile(config, 'utf8')
const env = {
  NEXT_DIST: '.next-demo', NEXT_PUBLIC_DEMO: 'true', NEXT_PUBLIC_API_URL: 'http://127.0.0.1:8788', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54331', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local',
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_local_stand_in', NEXT_PUBLIC_STRIPE_JS: 'http://127.0.0.1:8788/demo-pay/stripe.js',
}
const { status } = spawnSync('npm run build', { shell: true, stdio: 'inherit', env: { ...process.env, ...env }, cwd: new URL('..', import.meta.url) })
await writeFile(config, before) // Next.js adds the second build folder to it
process.exit(status ?? 1)
