/** Manual enrollment regression checks against an isolated local database; no messages. */
import assert from 'node:assert/strict'
import { eq, inArray } from 'drizzle-orm'
import { db, pool } from '../src/db'
import {
  automations,
  automationVersions,
  automationRuns,
  automationNodeRuns,
  user,
  roles,
  userRoles,
  auditLog,
} from '../src/db/schema'
import { PERMISSIONS } from '../src/lib/permission-catalog'
import { createBlankGraph } from '../src/lib/automations/catalog'
import { queueManualAutomation } from '../src/lib/server/automation-manual'
import { runAutomations } from '../src/lib/server/automation-job'

const url = new URL(process.env.DATABASE_URL ?? 'postgres://missing')
assert.ok(
  ['localhost', '127.0.0.1'].includes(url.hostname) &&
    url.pathname === '/church_reporting_regression_test',
  'Use the isolated local regression database.',
)
assert.equal(process.env.SMS_DRY_RUN, 'true')
const actor = crypto.randomUUID(),
  role = crypto.randomUUID(),
  ids: string[] = []
let checks = 0
async function check(label: string, fn: () => Promise<void>) {
  await fn()
  checks++
  console.info(`PASS ${label}`)
}
const permissions = new Set(PERMISSIONS)
async function workflow(
  mode: 'per_member' | 'audience' = 'per_member',
  reentry: 'never' | 'after_end' | 'parallel' | 'restart' = 'after_end',
) {
  const graph = createBlankGraph()
  graph.trigger = { kind: 'manual', mode, condition: { kind: 'all', conditions: [] } }
  graph.policies.reentry = reentry
  const [row] = await db
    .insert(automations)
    .values({ name: 'Manual regression', graph, status: 'active', createdBy: actor })
    .returning()
  assert.ok(row)
  ids.push(row.id)
  await db.insert(automationVersions).values({ automationId: row.id, version: row.version, graph })
  return row
}
const start = (id: string, requestId = crypto.randomUUID()) =>
  queueManualAutomation({ id, requestId, actorUserId: actor, permissions })
const runs = (id: string) =>
  db.select().from(automationRuns).where(eq(automationRuns.automationId, id))
try {
  await db.insert(user).values({
    id: actor,
    name: 'Manual regression',
    email: `${actor}@example.invalid`,
    banned: false,
  })
  await db
    .insert(roles)
    .values({ id: role, slug: actor, name: 'Manual regression', isProtected: true })
  await db.insert(userRoles).values({ userId: actor, roleId: role })
  const perPerson = await workflow()
  await check('scheduler does not enroll manual workflows', async () => {
    await runAutomations()
    assert.equal((await runs(perPerson.id)).length, 0)
  })
  await check('manual start queues one execution and entry per matching person', async () => {
    const result = await start(perPerson.id)
    assert.ok(result.matched > 0)
    assert.equal(result.started, result.matched)
    const queued = await runs(perPerson.id)
    assert.equal(queued.length, result.started)
    const entries = await db
      .select()
      .from(automationNodeRuns)
      .where(
        inArray(
          automationNodeRuns.runId,
          queued.map((r) => r.id),
        ),
      )
    assert.equal(entries.length, result.started)
  })
  await check('concurrent retries of the same request do not duplicate work', async () => {
    const row = await workflow('audience', 'parallel'),
      request = crypto.randomUUID()
    const [first, retry] = await Promise.all([start(row.id, request), start(row.id, request)])
    assert.equal(first.started, 1)
    assert.equal(retry.started, 1)
    assert.notEqual(first.replayed, retry.replayed)
    const queued = await runs(row.id)
    assert.equal(queued.length, 1)
    assert.equal(queued[0]?.memberId, null)
    assert.ok(Array.isArray(queued[0]?.facts['audience.memberIds']))
  })
  await check('after-end excludes running people', async () => {
    assert.equal((await start(perPerson.id)).started, 0)
  })
  await check('no permission, paused workflows, and expired dates cannot start', async () => {
    await assert.rejects(
      queueManualAutomation({
        id: perPerson.id,
        requestId: crypto.randomUUID(),
        actorUserId: actor,
        permissions: new Set(),
      }),
      /requires/,
    )
    const row = await workflow()
    await db.update(automations).set({ status: 'paused' }).where(eq(automations.id, row.id))
    await assert.rejects(start(row.id), /Publish/)
    row.graph.policies.endDate = '2000-01-01'
    await db
      .update(automations)
      .set({ status: 'active', graph: row.graph })
      .where(eq(automations.id, row.id))
    await assert.rejects(start(row.id), /allowed dates/)
  })
  await check('empty audience receipts stay empty on retry', async () => {
    const row = await workflow('audience')
    row.graph.trigger.condition = { kind: 'any', conditions: [] }
    await db.update(automations).set({ graph: row.graph }).where(eq(automations.id, row.id))
    const request = crypto.randomUUID()
    assert.equal((await start(row.id, request)).started, 0)
    row.graph.trigger.condition = { kind: 'all', conditions: [] }
    await db.update(automations).set({ graph: row.graph }).where(eq(automations.id, row.id))
    const retry = await start(row.id, request)
    assert.equal(retry.started, 0)
    assert.equal(retry.replayed, true)
  })
  await check('restart cancels previous running executions', async () => {
    const row = await workflow('audience', 'restart')
    await start(row.id)
    await start(row.id)
    const queued = await runs(row.id)
    assert.equal(queued.filter((r) => r.status === 'canceled').length, 1)
    assert.equal(queued.filter((r) => r.status === 'running').length, 1)
  })
  await check(
    'existing processor completes queued manual runs without auto-enrolling more',
    async () => {
      for (let i = 0; i < 12; i++) await runAutomations()
      const queued = await runs(perPerson.id)
      assert.ok(queued.every((r) => r.status === 'completed'))
      const count = queued.length
      await runAutomations()
      assert.equal((await runs(perPerson.id)).length, count)
    },
  )
  await check('never policy excludes completed subjects', async () => {
    await db
      .update(automations)
      .set({
        graph: { ...perPerson.graph, policies: { ...perPerson.graph.policies, reentry: 'never' } },
      })
      .where(eq(automations.id, perPerson.id))
    assert.equal((await start(perPerson.id)).started, 0)
  })
  await check('publisher permission revocation blocks starts', async () => {
    await db.delete(userRoles).where(eq(userRoles.userId, actor))
    await assert.rejects(start(perPerson.id), /publisher/)
  })
  console.info(`${checks} manual automation checks passed.`)
} finally {
  if (ids.length) {
    await db.delete(auditLog).where(inArray(auditLog.entityId, ids))
    await db.delete(automations).where(inArray(automations.id, ids))
  }
  await db.delete(user).where(eq(user.id, actor))
  await db.delete(roles).where(eq(roles.id, role))
  await pool.end()
}
