import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

export const SUPABASE = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'
export const API = process.env.API_URL ?? 'http://127.0.0.1:8787'
export const DATABASE = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SECRET = process.env.SUPABASE_SECRET_KEY

// These tests create users and change rows, so they only ever run against this machine.
for (const url of [SUPABASE, API, DATABASE]) {
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(url).hostname), `Refusing to run tests against ${new URL(url).hostname}`)
}
assert.ok(SECRET, 'Set SUPABASE_SECRET_KEY to the local key printed by the local stack')

export async function database() {
  const c = new pg.Client(DATABASE)
  await c.connect()
  return c
}

async function auth(path, body, key = SECRET) {
  const r = await fetch(`${SUPABASE}/auth/v1${path}`, {
    method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const j = await r.json()
  assert.ok(r.ok, `${path}: ${JSON.stringify(j)}`)
  return j
}

/** A confirmed account with a real access token from Supabase Auth. */
export async function account(label, metadata = {}) {
  const email = `${label}-${randomUUID().slice(0, 8)}@motoresq.test`
  const password = randomUUID()
  const user = await auth('/admin/users', { email, password, email_confirm: true, user_metadata: { full_name: label, ...metadata } })
  const { access_token } = await auth('/token?grant_type=password', { email, password })
  // A few accounts do the work of many here, so they wait when they reach the limit on changes, as an app would.
  const call = async (method, path, body, headers = {}, patience = 15) => {
    const r = await fetch(API + path, {
      method, headers: { Authorization: `Bearer ${access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (r.status === 429 && patience) {
      await r.arrayBuffer()
      await new Promise((go) => setTimeout(go, 1000))
      return call(method, path, body, headers, patience - 1)
    }
    return { status: r.status, headers: r.headers, body: await r.json() }
  }
  return { id: user.id, email, password, token: access_token, call }
}

export const application = (over = {}) => ({
  kind: 'petrol_pump', name: 'Test Pump', address: 'Rajpur Road, Dehradun', phone: '+91 98765 43210',
  lat: 30.3165, lng: 78.0322, service_radius_m: 8000, services: ['fuel'], ...over,
})

/** An approved provider at a point, with stock and online drivers whose position is fresh. */
export async function crew(db, name, at, { drivers = 1, stock = 100, kind = 'petrol_pump', services = ['fuel'], vehicle = 'scooter' } = {}) {
  const owner = await account('owner')
  const p = await owner.call('POST', '/v1/provider', application({ name, kind, services, ...at }))
  assert.equal(p.status, 201, JSON.stringify(p.body))
  await db.query("update public.providers set status = 'approved', online = true where id = $1", [p.body.id])
  await db.query("update public.profiles set role = 'provider' where id = $1", [owner.id])
  if (services.includes('fuel')) {
    const c = await owner.call('PUT', '/v1/provider/catalogue', { items: [{ id: 'petrol', stock }] })
    assert.equal(c.status, 200, JSON.stringify(c.body))
  }
  const people = await Promise.all(Array.from({ length: drivers }, async (_, i) => {
    const d = await account('driver')
    await db.query("update public.profiles set role = 'driver' where id = $1", [d.id])
    const r = await db.query(`insert into public.drivers (provider_id, user_id, display_name, phone, vehicle_kind, vehicle_label, plate)
      values ($1, $2, $3, '+919876500000', $4, 'Red', $5) returning id`, [p.body.id, d.id, `Driver ${i + 1}`, vehicle, `UK07ZZ000${i}`])
    d.driverId = r.rows[0].id
    d.here = () => d.call('POST', '/v1/driver/locations', { positions: [{ ...at, recorded_at: new Date().toISOString() }] })
    assert.equal((await d.call('PUT', '/v1/driver/online', { online: true })).status, 200)
    assert.equal((await d.here()).status, 200)
    return d
  }))
  return { id: p.body.id, owner, drivers: people }
}

export async function until(what, check, seconds = 10) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    const v = await check()
    if (v) return v
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting until ${what}`)
}

/** Controls of the local Stripe stand-in (tools/stripe-local.mjs). */
export async function stripe(what, body = {}) {
  const r = await fetch(`${process.env.STRIPE_LOCAL ?? 'http://127.0.0.1:12111'}/_test/${what}`, { method: 'POST', body: JSON.stringify(body) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error?.message ?? `${what}: ${r.status}`)
  return j
}
/** Confirms a payment like the customer's browser would. */
export const card = (client_secret, more = {}) => stripe('confirm', { client_secret, card: '4000003560000008', ...more })
