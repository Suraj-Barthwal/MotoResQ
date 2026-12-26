// Starts the public demo on this machine: its own server (8788) and pretend card company (12113). Needs tools/local-stack/demo.sh running.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import pg from 'pg'

export const API = 'http://127.0.0.1:8788', AUTH = 'http://127.0.0.1:54331', SITE = 'http://localhost:3001', DATABASE = 'postgresql://postgres:postgres@127.0.0.1:54322/motoresq_demo'
const root = new URL('..', import.meta.url)
const program = process.env.SERVER_BINARY ?? 'server/build/motoresq_server' + (process.platform === 'win32' ? '.exe' : '')
export const settings = {
  APP_ENV: 'demo', PORT: '8788', DATABASE_URL: DATABASE, SUPABASE_URL: AUTH, SUPABASE_SECRET_KEY: 'unused', DATA_DIR: 'server/data', ALLOWED_ORIGINS: SITE, APP_URL: SITE, DEMO_MODE: 'true', DEMO_SPEED: '12',
  STRIPE_SECRET_KEY: 'sk_test_local_stand_in', STRIPE_WEBHOOK_SECRET: 'whsec_demo', STRIPE_API_BASE: 'http://127.0.0.1:12113', VAPID_PRIVATE_KEY: '', EMAIL_API_KEY: '', TRUST_PROXY: 'false',
}
export const serve = (more = {}, stdio = 'ignore') => spawn(program, { cwd: root, env: { ...process.env, ...settings, ...more }, stdio })
export async function start() {
  const cards = spawn(process.execPath, ['tools/stripe-local.mjs'], { cwd: root, stdio: 'ignore', env: { ...process.env, STRIPE_LOCAL_PORT: '12113', STRIPE_LOCAL_HOOK: `${API}/v1/webhooks/stripe`, STRIPE_LOCAL_SECRET: 'whsec_demo', STRIPE_LOCAL_PUBLIC: `${API}/demo-pay` } })
  const server = serve()
  for (let i = 0; ; i++) {
    if (await fetch(`${API}/ready`).then((r) => r.ok, () => false)) break
    if (i > 60) throw new Error('The demo server did not start. Is tools/local-stack/demo.sh running?')
    await new Promise((ok) => setTimeout(ok, 250))
  }
  return () => { server.kill('SIGKILL'); cards.kill('SIGKILL') }
}
export async function database() { const c = new pg.Client(DATABASE); await c.connect(); return c }
/** A guest, made exactly as the browser does it. */
export async function guest() {
  const s = await (await fetch(`${AUTH}/auth/v1/signup`, { method: 'POST', headers: { apikey: 'any', 'Content-Type': 'application/json' }, body: '{"data":{}}' })).json()
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(API + path, { method, headers: { Authorization: `Bearer ${s.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, body: await r.json() }
  }
  return { id: s.user.id, call }
}
export const env = () => Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]))
