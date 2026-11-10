/** Permission and event lifecycle checks. Fixtures are only written to the disposable local DB. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { fromCrossJSON, toJSON } from 'seroval'
import { z } from 'zod'
import { auth } from '../src/lib/auth'
const url = process.env.DATABASE_URL
if (!url || !new URL(url).pathname.endsWith('_test'))
  throw new Error('A disposable *_test database is required.')
const client = new Client({ connectionString: url })
await client.connect()
const base = process.env.BETTER_AUTH_URL ?? 'http://localhost:3001'
const id = randomUUID(),
  roleId = randomUUID(),
  email = `${id}@example.invalid`,
  password = 'Reporting-test-password'
const ctx = await auth.$context
const created = await ctx.internalAdapter.createUser(
  { name: 'Report permission fixture', email, emailVerified: true, banned: false },
  { method: 'admin' },
)
const userId = created.id
const duplicateId = randomUUID()
const today = new Date().toISOString().slice(0, 10)
const filters = { from: `${today.slice(0, 7)}-01`, to: today, compare: false }
let cookie = '',
  eventId: string | null = null
async function call(file: string, name: string, data: unknown, post = false) {
  const endpoint = `${base}/_serverFn/${Buffer.from(JSON.stringify({ file: `/src/lib/server/${file}.ts?tss-serverfn-split`, export: `${name}_createServerFn_handler` })).toString('base64url')}`
  const response = await fetch(
    endpoint + (post ? '' : `?payload=${encodeURIComponent(JSON.stringify(toJSON({ data })))}`),
    {
      method: post ? 'POST' : 'GET',
      headers: {
        Origin: base,
        Cookie: cookie,
        'x-tsr-serverFn': 'true',
        'Content-Type': 'application/json',
      },
      body: post ? JSON.stringify(toJSON({ data })) : undefined,
    },
  )
  const text = await response.text()
  return {
    text,
    decode: () =>
      z.object({ result: z.unknown() }).parse(fromCrossJSON(JSON.parse(text), { refs: new Map() }))
        .result,
  }
}
async function grant(permissions: string[]) {
  await client.query('DELETE FROM role_permissions WHERE role_id=$1', [roleId])
  for (const p of permissions)
    await client.query('INSERT INTO role_permissions(role_id,permission) VALUES($1,$2)', [
      roleId,
      p,
    ])
}
try {
  await ctx.internalAdapter.createAccount({
    userId,
    providerId: 'credential',
    accountId: userId,
    password: await ctx.password.hash(password),
  })
  await client.query('INSERT INTO roles(id,slug,name) VALUES($1,$2,$2)', [
    roleId,
    `report-check-${id}`,
  ])
  await client.query('INSERT INTO user_roles(user_id,role_id) VALUES($1,$2)', [userId, roleId])
  const login = await fetch(`${base}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  assert.equal(login.status, 200)
  cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  await grant(['reports.read'])
  assert.ok(
    (
      await call(
        'church-reports',
        'exportChurchReport',
        { ...filters, area: 'overview', format: 'csv', tableKey: 'registrations' },
        true,
      )
    ).text.includes('reports.export'),
  )
  assert.ok(
    (
      await call(
        'church-reports',
        'exportChurchReport',
        { ...filters, area: 'overview', format: 'xlsx' },
        true,
      )
    ).text.includes('reports.export'),
  )
  const care = z
    .object({ tables: z.array(z.unknown()) })
    .parse(
      (await call('church-reports', 'fetchChurchReport', { ...filters, area: 'care' })).decode(),
    )
  assert.equal(care.tables.length, 0)
  assert.ok(
    (
      await call('events', 'createEvent', { title: 'Denied event', eventDate: today }, true)
    ).text.includes('services.create'),
  )
  await grant(['reports.export'])
  assert.ok(
    (
      await call('church-reports', 'fetchChurchReport', { ...filters, area: 'overview' })
    ).text.includes('reports.read'),
  )
  assert.ok(
    (
      await call(
        'church-reports',
        'exportChurchReport',
        { ...filters, area: 'overview', format: 'pdf' },
        true,
      )
    ).text.includes('reports.read'),
  )
  await grant(['reports.read', 'tasks.read'])
  await client.query(
    "INSERT INTO follow_up_tasks (title,assignee_user_id) VALUES ('Visible permission fixture',$1),('Hidden permission fixture',null)",
    [userId],
  )
  const scoped = (
    await call('church-reports', 'fetchChurchReport', { ...filters, area: 'care' })
  ).decode()
  assert.ok(JSON.stringify(scoped).includes('Visible permission fixture'))
  assert.ok(!JSON.stringify(scoped).includes('Hidden permission fixture'))
  await grant([
    'reports.read',
    'services.create',
    'services.update',
    'attendance.create',
    'members.read',
  ])
  const event = z
    .object({ id: z.string() })
    .parse(
      (
        await call(
          'events',
          'createEvent',
          { title: 'HTTP event fixture', eventDate: today, status: 'planned' },
          true,
        )
      ).decode(),
    )
  eventId = event.id
  await client.query(
    "INSERT INTO members(id,display_name,phone_e164) VALUES($1,'Event permission fixture','+233240000098')",
    [id],
  )
  for (const status of ['registered', 'registered', 'attended', 'cancelled', 'registered']) {
    const response = await call(
      'events',
      'updateEventRegistration',
      { eventId, memberId: id, status },
      true,
    )
    assert.ok(!response.text.includes('$TSR/Error'))
    const details = z
      .object({ registrations: z.array(z.object({ status: z.string() })) })
      .parse((await call('events', 'fetchEventDetails', { eventId })).decode())
    assert.equal(details.registrations.length, 1)
    assert.equal(details.registrations[0]?.status, status)
  }
  await call(
    'events',
    'updateEvent',
    { id: eventId, title: 'HTTP event fixture', eventDate: today, status: 'cancelled' },
    true,
  )
  assert.ok(
    (
      await call(
        'events',
        'updateEventRegistration',
        { eventId, memberId: id, status: 'attended' },
        true,
      )
    ).text.includes('cancelled event'),
  )
  await call(
    'events',
    'updateEvent',
    { id: eventId, title: 'HTTP event fixture', eventDate: today, status: 'planned' },
    true,
  )
  await client.query("INSERT INTO members(id,display_name) VALUES($1,'Merge event fixture')", [
    duplicateId,
  ])
  await call(
    'events',
    'updateEventRegistration',
    { eventId, memberId: duplicateId, status: 'attended' },
    true,
  )
  await client.query('UPDATE members SET merged_into_id=$1 WHERE id=$2', [id, duplicateId])
  const merged = z
    .object({ registrations: z.array(z.object({ status: z.string() })) })
    .parse((await call('events', 'fetchEventDetails', { eventId })).decode())
  assert.equal(merged.registrations.length, 1)
  assert.equal(merged.registrations[0]?.status, 'attended')
  const report = (
    await call('church-reports', 'fetchChurchReport', { ...filters, area: 'people' })
  ).decode()
  assert.ok(!JSON.stringify(report).includes('+233240000098'))
  console.info(
    'Reporting access and events passed: read/export gates, scoped care, contact redaction, idempotent registration and cancellation lifecycle.',
  )
} finally {
  if (eventId) await client.query('DELETE FROM church_events WHERE id=$1', [eventId])
  await client.query(
    "DELETE FROM follow_up_tasks WHERE title IN ('Visible permission fixture','Hidden permission fixture')",
  )
  await client.query('DELETE FROM members WHERE id IN ($1,$2)', [id, duplicateId])
  await client.query('DELETE FROM roles WHERE id=$1', [roleId])
  await client.query('DELETE FROM "user" WHERE id=$1', [userId])
  await client.end()
  const { pool } = await import('../src/db')
  await pool.end()
}
