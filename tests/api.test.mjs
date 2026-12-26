import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { API, account, application, database } from './helpers.mjs'

let db, admin
before(async () => {
  db = await database()
  admin = await account('admin')
  await db.query("update public.profiles set role = 'admin' where id = $1", [admin.id])
})
after(() => db.end())

const approved = async (label) => {
  const u = await account(label)
  const p = await u.call('POST', '/v1/provider', application())
  assert.equal(p.status, 201, JSON.stringify(p.body))
  const r = await admin.call('POST', `/v1/admin/providers/${p.body.id}/review`, { decision: 'approve' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return { ...u, providerId: p.body.id }
}
const invite = async (provider, email) => {
  const r = await provider.call('POST', '/v1/provider/invites', { email, vehicle_kind: 'scooter' })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body.link.split('#')[1]
}
const accept = { display_name: 'Asha', phone: '+919876500000', plate: 'UK07 AB 1234', vehicle_label: 'Red scooter' }

test('health, services and headers are public', async () => {
  assert.equal((await fetch(`${API}/health`)).status, 200)
  assert.deepEqual(await (await fetch(`${API}/ready`)).json(), { database: true })
  const r = await fetch(`${API}/v1/services`)
  const { services } = await r.json()
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
  assert.ok(r.headers.get('x-request-id'))
  assert.ok(services.filter((s) => s.category === 'emergency').every((s) => s.base_paise === 0 && s.helpline))
  assert.deepEqual(services.find((s) => s.id === 'fuel').items.map((i) => i.id), ['petrol', 'diesel'])
})

test('CORS allows only configured origins', async () => {
  const pre = (origin) => fetch(`${API}/v1/me`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' } })
  const good = await pre('http://localhost:3000')
  assert.equal(good.status, 204)
  assert.equal(good.headers.get('access-control-allow-origin'), 'http://localhost:3000')
  const bad = await pre('https://evil.example')
  assert.equal(bad.status, 403)
  assert.equal(bad.headers.get('access-control-allow-origin'), null)
})

test('missing, forged and unknown requests are refused', async () => {
  assert.equal((await fetch(`${API}/v1/me`)).status, 401)
  const u = await account('forger')
  const [h, p, s] = u.token.split('.')
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), sub: admin.id })).toString('base64url')
  assert.equal((await fetch(`${API}/v1/me`, { headers: { Authorization: `Bearer ${h}.${forged}.${s}` } })).status, 401)
  const missing = await fetch(`${API}/v1/nope`)
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).error.code, 'not_found')
  const broken = await fetch(`${API}/v1/me`, { method: 'PATCH', headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' }, body: '{' })
  assert.equal(broken.status, 400)
})

test('sign-up metadata cannot grant a role', async () => {
  const u = await account('sneaky', { role: 'admin', user_role: 'admin' })
  assert.equal((await u.call('GET', '/v1/me')).body.role, 'customer')
  await u.call('PATCH', '/v1/me', { full_name: 'Sneaky', role: 'admin' })
  assert.equal((await u.call('GET', '/v1/me')).body.role, 'customer')
  assert.equal((await u.call('GET', '/v1/admin/users')).status, 403)
  assert.equal((await u.call('POST', `/v1/admin/users/${u.id}/admin`, { admin: true })).status, 403)
})

test('profile edits are validated and keep Hindi text intact', async () => {
  const u = await account('profile')
  const bad = await u.call('PATCH', '/v1/me', { full_name: '', phone: '12345', locale: 'fr' })
  assert.equal(bad.status, 422)
  assert.deepEqual(Object.keys(bad.body.error.fields).sort(), ['full_name', 'locale', 'phone'])
  const ok = await u.call('PATCH', '/v1/me', { full_name: "आशा O'Neil", phone: '+91 98765 43210', locale: 'hi' })
  assert.equal(ok.body.full_name, "आशा O'Neil")
  assert.equal(ok.body.phone, '+919876543210')
  assert.equal((await u.call('PATCH', '/v1/me', { phone: null })).body.phone, null)
})

test('vehicles belong to their owner', async () => {
  const [a, b] = await Promise.all([account('a'), account('b')])
  const v = await a.call('POST', '/v1/me/vehicles', { kind: 'scooter', label: 'Activa', plate: 'uk07 ab 1234', fuel: 'petrol' })
  assert.equal(v.status, 201)
  assert.equal(v.body.plate, 'UK07AB1234')
  assert.deepEqual((await b.call('GET', '/v1/me/vehicles')).body.vehicles, [])
  assert.equal((await b.call('DELETE', `/v1/me/vehicles/${v.body.id}`)).status, 404)
  assert.equal((await a.call('DELETE', `/v1/me/vehicles/${v.body.id}`)).status, 200)
  assert.equal((await a.call('DELETE', '/v1/me/vehicles/not-a-uuid')).status, 404)
})

test('a provider stays inactive until an admin approves', async () => {
  const u = await account('pump')
  const p = await u.call('POST', '/v1/provider', application())
  assert.equal(p.status, 201)
  assert.equal(p.body.status, 'pending')
  assert.equal((await u.call('GET', '/v1/me')).body.role, 'customer')
  assert.equal((await u.call('PUT', '/v1/provider/online', { online: true })).status, 403)
  assert.equal((await u.call('GET', '/v1/provider/drivers')).status, 403)
  assert.equal((await u.call('POST', '/v1/provider', application())).status, 409)

  const reject = `/v1/admin/providers/${p.body.id}/review`
  assert.equal((await admin.call('POST', reject, { decision: 'reject' })).status, 422)
  assert.equal((await admin.call('POST', reject, { decision: 'reject', reason: 'Address is unclear' })).status, 200)
  assert.equal((await u.call('GET', '/v1/provider')).body.status_reason, 'Address is unclear')
  const again = await u.call('PUT', '/v1/provider/application', application({ address: '12 Rajpur Road, Dehradun', services: ['fuel', 'ev'] }))
  assert.equal(again.body.status, 'pending')
  assert.deepEqual(again.body.services, ['ev', 'fuel'])

  assert.equal((await admin.call('POST', reject, { decision: 'approve' })).status, 200)
  assert.equal((await admin.call('POST', reject, { decision: 'approve' })).status, 409)
  assert.equal((await u.call('GET', '/v1/me')).body.role, 'provider')
  assert.equal((await u.call('PUT', '/v1/provider/online', { online: true })).body.online, true)
  assert.equal((await u.call('PUT', '/v1/provider/application', application())).status, 409)

  assert.equal((await admin.call('POST', reject, { decision: 'suspend', reason: 'Complaints' })).status, 200)
  assert.equal((await u.call('GET', '/v1/provider')).body.online, false)
  assert.equal((await u.call('PUT', '/v1/provider/online', { online: true })).status, 403)
  const log = await db.query('select action from public.audit_logs where entity_id = $1 order by id', [p.body.id])
  assert.deepEqual(log.rows.map((r) => r.action), ['provider.applied', 'provider.reject', 'provider.resubmitted', 'provider.approve', 'provider.suspend'])
})

test('a failed application leaves nothing behind', async () => {
  const u = await account('outside')
  assert.equal((await u.call('POST', '/v1/provider', application({ lat: 28.6, lng: 77.2 }))).body.error.code, 'outside_service_area')
  assert.equal((await u.call('POST', '/v1/provider', application({ services: ['fuel', 'police'] }))).status, 422)
  assert.equal((await u.call('GET', '/v1/provider')).status, 404)
})

test('driver invitations work once, for the invited email only', async () => {
  const pump = await approved('inviter')
  const [driver, thief] = await Promise.all([account('driver'), account('thief')])
  const old = await invite(pump, driver.email)
  const token = await invite(pump, driver.email.toUpperCase())
  assert.equal((await driver.call('POST', '/v1/invites/accept', { token: old, ...accept })).status, 410)
  assert.equal((await thief.call('POST', '/v1/invites/accept', { token, ...accept })).body.error.code, 'wrong_account')
  const both = await Promise.all([1, 2].map(() => driver.call('POST', '/v1/invites/accept', { token, ...accept })))
  assert.equal(both.filter((r) => r.status === 200).length, 1)
  assert.equal((await driver.call('GET', '/v1/me')).body.role, 'driver')
  assert.equal((await driver.call('POST', '/v1/provider', application())).status, 409)

  const list = (await pump.call('GET', '/v1/provider/drivers')).body
  assert.equal(list.drivers.length, 1)
  assert.deepEqual(list.invites, [])
  const rival = await approved('rival')
  assert.equal((await rival.call('DELETE', `/v1/provider/drivers/${list.drivers[0].id}`)).status, 404)
  assert.equal((await pump.call('DELETE', `/v1/provider/drivers/${list.drivers[0].id}`)).status, 200)
  assert.equal((await driver.call('GET', '/v1/me')).body.role, 'customer')
})

test('invitation tokens are stored only as hashes', async () => {
  const pump = await approved('hash')
  const token = await invite(pump, 'someone@motoresq.test')
  const { rows } = await db.query('select * from public.driver_invites where provider_id = $1', [pump.providerId])
  assert.ok(!JSON.stringify(rows).includes(token))
})

test('suspension takes effect on the next request', async () => {
  const u = await account('naughty')
  assert.equal((await admin.call('POST', `/v1/admin/users/${u.id}/suspension`, { suspended: true, reason: 'Abuse' })).status, 200)
  assert.equal((await u.call('GET', '/v1/me')).body.error.code, 'suspended')
  await admin.call('POST', `/v1/admin/users/${u.id}/suspension`, { suspended: false })
  assert.equal((await u.call('GET', '/v1/me')).status, 200)
  assert.equal((await admin.call('POST', `/v1/admin/users/${admin.id}/suspension`, { suspended: true, reason: 'Oops' })).status, 409)
})

test('admin search treats input as text', async () => {
  const u = await account('findme')
  const hit = await admin.call('GET', `/v1/admin/users?q=${encodeURIComponent(u.email)}`)
  assert.deepEqual(hit.body.users.map((x) => x.id), [u.id])
  assert.deepEqual((await admin.call('GET', `/v1/admin/users?q=${encodeURIComponent("%' or 1=1 --")}`)).body.users, [])
})

test('first admin function refuses once an admin exists', async () => {
  await assert.rejects(db.query('select private.grant_first_admin($1)', [admin.email]), /already exists/)
})

test('two applications sent together make one business and a clear conflict', async () => {
  const c = await account('twice')
  const r = await Promise.all([1, 2, 3, 4].map(() => c.call('POST', '/v1/provider', application())))
  assert.deepEqual(r.map((x) => x.status).sort(), [201, 409, 409, 409], JSON.stringify(r.map((x) => x.body)))
})
