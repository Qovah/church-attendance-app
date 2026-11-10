/** Permission and event lifecycle checks. Fixtures are only written to the disposable local DB. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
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
const serviceId = randomUUID(),
  typeId = randomUUID()
let cookie = ''
async function call(file: string, name: string, data: unknown, post = false) {
  const functionId =
    process.env.REGISTRATION_WORKERS_TEST === 'true'
      ? [
          ...readFileSync('.output/server/chunks/virtual/entry.mjs', 'utf8').matchAll(
            /["']?([a-f0-9]{64})["']?:\{functionName:["']([^"']+)["']/g,
          ),
        ].find((entry) => entry[2] === `${name}_createServerFn_handler`)?.[1]
      : Buffer.from(
          JSON.stringify({
            file: `/src/lib/server/${file}.ts?tss-serverfn-split`,
            export: `${name}_createServerFn_handler`,
          }),
        ).toString('base64url')
  assert.ok(functionId, `Server function ${name} exists`)
  const endpoint = `${base}/_serverFn/${functionId}`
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
  await client.query('INSERT INTO service_types(id,name) VALUES($1,$2)', [
    typeId,
    `Registration ${id}`,
  ])
  await client.query(
    'INSERT INTO services(id,service_type_id,service_date) VALUES($1,$2,CURRENT_DATE)',
    [serviceId, typeId],
  )
  const payload = {
    displayName: `Registration ${id}`,
    gender: null,
    maritalStatus: null,
    membershipStage: 'first_timer',
    status: 'active',
    birthMonth: null,
    birthDay: null,
    birthYear: null,
    cellId: null,
    ministryIds: [],
    phone: null,
    email: null,
    employmentStatus: null,
    educationLevel: null,
    jobTitle: null,
    industry: null,
    businessType: null,
    skills: null,
    otherStatus: null,
    residentialAddress: null,
    notes: null,
    registrationServiceId: serviceId,
    markPresent: true,
  }
  await grant(['members.create'])
  assert.ok(
    (await call('members', 'createMember', payload, true)).text.includes('attendance.create'),
  )
  assert.equal(
    (
      await client.query('SELECT count(*)::int n FROM members WHERE display_name=$1', [
        payload.displayName,
      ])
    ).rows[0].n,
    0,
  )
  await grant(['members.create', 'attendance.create'])
  const result = z
    .object({ id: z.string() })
    .parse((await call('members', 'createMember', payload, true)).decode())
  assert.equal(
    (
      await client.query(
        'SELECT count(*)::int n FROM attendance WHERE member_id=$1 AND service_id=$2',
        [result.id, serviceId],
      )
    ).rows[0].n,
    1,
  )
  await client.query('UPDATE services SET closure_requested_at=now() WHERE id=$1', [serviceId])
  assert.ok((await call('members', 'createMember', payload, true)).text.includes('no longer open'))
  assert.equal(
    (
      await client.query('SELECT count(*)::int n FROM members WHERE display_name=$1', [
        payload.displayName,
      ])
    ).rows[0].n,
    1,
  )
  const unmarked = z
    .object({ id: z.string() })
    .parse(
      (await call('members', 'createMember', { ...payload, markPresent: false }, true)).decode(),
    )
  assert.equal(
    (await client.query('SELECT count(*)::int n FROM attendance WHERE member_id=$1', [unmarked.id]))
      .rows[0].n,
    0,
  )
  console.info(
    'Registration attendance checks passed: permission, atomic presence, frozen service rollback, and opt-out.',
  )
} finally {
  await client.query(
    'DELETE FROM audit_log WHERE entity_id IN (SELECT id::text FROM members WHERE display_name=$1)',
    [`Registration ${id}`],
  )
  await client.query('DELETE FROM services WHERE id=$1', [serviceId])
  await client.query('DELETE FROM service_types WHERE id=$1', [typeId])
  await client.query('DELETE FROM members WHERE display_name=$1', [`Registration ${id}`])
  await client.query('DELETE FROM roles WHERE id=$1', [roleId])
  await client.query('DELETE FROM "user" WHERE id=$1', [userId])
  await client.end()
  const { pool } = await import('../src/db')
  await pool.end()
}
