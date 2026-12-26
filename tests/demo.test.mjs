// Lets a demo driver do a whole job, fast, and checks that demo mode cannot run in production.
// Starts its own copy, so stop the normal server first.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { account, API, database, until } from './helpers.mjs'

const root = new URL('..', import.meta.url)
const settings = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]))
const program = process.env.SERVER_BINARY ?? 'server/build/motoresq_server' + (process.platform === 'win32' ? '.exe' : '')
const alive = () => fetch(`${API}/ready`).then((r) => r.ok, () => false)
const run = (more, stdio = 'ignore') => spawn(program, { cwd: root, env: { ...process.env, ...settings, ...more }, stdio })
let server, db
before(async () => {
  assert.equal(await alive(), false, 'Stop the server first; this test starts its own')
  server = run({ DEMO_MODE: 'true', DEMO_SPEED: '40' })
  await until('the server is ready', alive)
  db = await database()
})
after(async () => {
  await db.end()
  server.kill('SIGKILL')
})

for (const [service, more] of [['fuel', { item_id: 'petrol', quantity: 2 }], ['tow', { dest_lat: 30.3165, dest_lng: 78.0322, destination_name: 'Clock Tower' }]])
  test(`a demo driver finishes a ${service} job along the road`, { timeout: 90000 }, async () => {
    const c = await account('customer')
    const at = { lat: 30.3780, lng: 78.0850 }
    const q = new URLSearchParams({ service_id: service, ...at, ...more })
    q.delete('destination_name')
    const near = (await c.call('GET', `/v1/providers/nearby?${q}`)).body.providers?.find((p) => p.is_demo)
    assert.ok(near, 'a demo provider is free')
    const trip = (await c.call('POST', '/v1/trips', { service_id: service, ...more, ...at, payment_method: 'cash', provider_id: near.id }, { 'Idempotency-Key': randomUUID() })).body
    const seen = new Set(), left = []
    const end = await until('the job is done', async () => {
      const t = (await c.call('GET', `/v1/trips/${trip.id}`)).body
      if (t.live) seen.add(`${t.live.lat},${t.live.lng}`)
      if (t.live?.leg === 'customer') left.push(t.live.distance_m)
      return t.status === 'completed' && t
    }, 80)
    assert.ok(seen.size > 4, `${seen.size} places`)
    assert.deepEqual(left, left.toSorted((a, b) => b - a), 'the distance only shrinks')
    assert.equal(end.live, null)
    const { rows } = await db.query('select to_status from public.trip_events where trip_id = $1 and to_status is not null order by id', [trip.id])
    assert.equal(rows.at(-1).to_status, 'completed')
    assert.equal(rows.some((r) => r.to_status === 'transporting'), service === 'tow')
  })

test('the server refuses to start with demo mode in production', async () => {
  const p = run({ APP_ENV: 'production', DEMO_MODE: 'true', PORT: '8799' }, 'pipe')
  let said = ''
  p.stdout.on('data', (d) => { said += d }); p.stderr.on('data', (d) => { said += d })
  const code = await new Promise((r) => { p.once('exit', r); setTimeout(() => { p.kill('SIGKILL'); r('it started') }, 10000).unref() })
  assert.notEqual(code, 'it started')
  assert.notEqual(code, 0)
  assert.match(said, /DEMO_MODE cannot be used/)
})
