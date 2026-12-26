import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { account, database } from './helpers.mjs'

let db, alice, bob, owner, tables, providerId, tripId
const as = async (role, uid, fn) => {
  await db.query('begin')
  try {
    await db.query(`set local role ${role}`)
    await db.query("select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)",
      [JSON.stringify({ sub: uid, role }), uid ?? ''])
    return await fn()
  } finally {
    await db.query('rollback')
  }
}
const listens = (uid, topic) => as('authenticated', uid, async () => (await db.query('select private.can_listen($1) as ok', [topic])).rows[0].ok)

before(async () => {
  db = await database()
  ;[alice, bob, owner] = await Promise.all([account('alice'), account('bob'), account('owner')])
  tables = (await db.query("select tablename from pg_tables where schemaname = 'public' and tablename <> 'spatial_ref_sys' order by 1")).rows.map((r) => r.tablename)
  providerId = (await db.query(`insert into public.providers (owner_id, city_id, kind, name, address, location, status)
    values ($1, 'dehradun', 'petrol_pump', 'RLS pump', 'Somewhere', extensions.st_point(78.03, 30.31, 4326)::extensions.geography, 'approved') returning id`, [owner.id])).rows[0].id
  tripId = (await db.query(`insert into public.trips (code, customer_id, city_id, service_id, status, provider_id, location, quote, total_paise, commission_bps, payment_method, pin, idempotency_key)
    values (upper(substr(md5(random()::text), 1, 6)), $1, 'dehradun', 'mechanic', 'accepted', $2, extensions.st_point(78.04, 30.32, 4326)::extensions.geography, '{}', 100, 1500, 'cash', '1234', gen_random_uuid()::text) returning id`,
    [alice.id, providerId])).rows[0].id
})
after(async () => {
  await db.query('delete from public.trips where id = $1', [tripId])
  await db.query('delete from public.providers where id = $1', [providerId])
  await db.end()
})

test('every table has row level security on', async () => {
  assert.ok(tables.length >= 24)
  const { rows } = await db.query(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity and c.relname <> 'spatial_ref_sys'`)
  assert.deepEqual(rows, [])
})

test('browser roles have no access to any table', async () => {
  for (const role of ['anon', 'authenticated']) for (const t of tables) {
    const verbs = (await db.query(`select v from unnest(array['select','insert','update','delete']) v where has_table_privilege($1, 'public.' || $2, v)`, [role, t])).rows
    assert.deepEqual(verbs, [], `${role} on ${t}`)
  }
})

test('row level security still hides everything if a grant is added by mistake', async () => {
  for (const t of tables) {
    await db.query('begin')
    try {
      await db.query(`grant select, delete on public.${t} to authenticated`)
      await db.query('set local role authenticated')
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: alice.id, role: 'authenticated' })])
      assert.equal((await db.query(`select 1 from public.${t}`)).rowCount, 0, t)
      assert.equal((await db.query(`delete from public.${t}`)).rowCount, 0, t)
    } finally { await db.query('rollback') }
  }
})

test('there is no channel per trip, so nobody keeps listening to a trip they left', async () => {
  for (const who of [alice.id, owner.id, bob.id, null]) assert.equal(await listens(who, `trip:${tripId}`), false)
})

test('personal, provider and admin channels', async () => {
  assert.equal(await listens(alice.id, `user:${alice.id}`), true)
  assert.equal(await listens(bob.id, `user:${alice.id}`), false)
  assert.equal(await listens(owner.id, `provider:${providerId}`), true)
  assert.equal(await listens(alice.id, `provider:${providerId}`), false)
  assert.equal(await listens(alice.id, 'admin:ops'), false)
  for (const bad of ['', 'trip:', 'trip:x', `trip:${tripId}:x`, `other:${tripId}`, "trip:' or true"]) assert.equal(await listens(alice.id, bad), false, bad)
})

test('a suspended user can listen to nothing', async () => {
  await db.query('update public.profiles set suspended_at = now() where id = $1', [bob.id])
  assert.equal(await listens(bob.id, `user:${bob.id}`), false)
})

test('clients cannot broadcast, even on their own channel', async () => {
  await as('authenticated', alice.id, async () => {
    await db.query("select set_config('realtime.topic', $1, true)", [`user:${alice.id}`])
    await assert.rejects(db.query("insert into realtime.messages (topic, extension) values ($1, 'broadcast')", [`user:${alice.id}`]), /row-level security/)
  })
})

test('uploads are limited to the user\'s own folder', async () => {
  const put = (name, bucket = 'trip-photos') => as('authenticated', alice.id, () => db.query('insert into storage.objects (bucket_id, name) values ($1, $2)', [bucket, name]))
  await put(`${alice.id}/a.jpg`)
  await assert.rejects(put(`${bob.id}/a.jpg`), /row-level security/)
  await assert.rejects(put('a.jpg'), /row-level security/)
})

test('private functions cannot be called by browser roles', async () => {
  await assert.rejects(as('authenticated', alice.id, () => db.query('select private.grant_first_admin($1)', [alice.email])), /permission denied/)
  await assert.rejects(as('anon', null, () => db.query('select private.can_listen($1)', ['x'])), /permission denied/)
})

test('the audit log cannot be rewritten', async () => {
  await db.query('begin')
  await db.query("insert into public.audit_logs (action, entity) values ('test', 'test')")
  await assert.rejects(db.query("update public.audit_logs set action = 'x'"), /append-only/)
  await db.query('rollback')
})

test('the database refuses two open trips for one customer', async () => {
  await assert.rejects(db.query(`insert into public.trips (code, customer_id, city_id, service_id, location, quote, total_paise, commission_bps, payment_method, pin, idempotency_key)
    values ('ZZZZZ9', $1, 'dehradun', 'mechanic', extensions.st_point(78.04, 30.32, 4326)::extensions.geography, '{}', 1, 0, 'cash', '1234', 'abcdefgh1')`, [alice.id]), /trips_one_open_per_customer/)
})
