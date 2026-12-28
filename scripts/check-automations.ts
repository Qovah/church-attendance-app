/** Real Postgres + runner integration with a fake provider. Refuses non-test databases.
 * Start the dev server on port 3002 for the HTTP capability checks.
 * pnpm exec tsx scripts/check-automations.ts
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm'
import { Client, type QueryConfig } from 'pg'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import {
  automations,
  automationVersions,
  automationRuns,
  automationNodeRuns,
  automationEffects,
  automationEvents,
  automationEnrollments,
  members,
  roles,
  userRoles,
  user,
  followUpTasks,
  staffNotifications,
  auditLog,
  rolePermissions,
  services,
  serviceTypes,
  attendance,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'
import { prepareRecipientActions } from '../src/lib/server/automation-actions'
import { recipients, subjectFacts } from '../src/lib/server/automation-context'
import { runAutomations } from '../src/lib/server/automation-job'
import { createBlankGraph, createNode } from '../src/lib/automations/catalog'
import { validateGraph } from '../src/lib/automations/validation'
import type { Facts, WorkflowGraph, WorkflowNode } from '../src/lib/automations/types'
import type { SmsProvider, SendSmsRequest } from '../src/lib/sms'

const connection = new URL(process.env.DATABASE_URL ?? 'postgres://missing')
assert.ok(
  ['localhost', '127.0.0.1'].includes(connection.hostname) &&
    connection.pathname === '/ghlc_automation_test',
  'This harness requires the local ghlc_automation_test database.',
)
assert.notEqual(
  process.env.SMS_DRY_RUN,
  'false',
  'SMS_DRY_RUN must remain enabled; runner receives a fake provider only.',
)
const BASE = process.env.AUTOMATION_TEST_BASE_URL ?? 'http://localhost:3002'
const PREFIX = `zz-automation-${crypto.randomUUID().slice(0, 8)}`
const owner = crypto.randomUUID(),
  reader = crypto.randomUUID(),
  roleId = crypto.randomUUID(),
  limitedRoleId = crypto.randomUUID()
const PHONE = `+233240${String(Date.now() % 1000000).padStart(6, '0')}`
const PASSWORD = 'harness-only-automation-password'
const workflowIds: string[] = [],
  memberIds: string[] = [],
  serviceIds: string[] = [],
  serviceTypeIds: string[] = []
const sent: SendSmsRequest[] = []
let ambiguous = false,
  passed = 0,
  cookie = '',
  limitedCookie = ''
const provider: SmsProvider = {
  name: 'automation-harness',
  async send(request) {
    sent.push(request)
    if (ambiguous) throw new Error('Simulated timeout after provider acceptance.')
    return {
      ok: true,
      providerCampaignId: `fake-${sent.length}`,
      recipientsCount: request.recipients.length,
      unitsUsed: 1,
      pagesPerMessage: 1,
    }
  },
  async balance() {
    return { ok: true, balance: 99999, unit: 'test' }
  },
  async report(id) {
    return {
      ok: true,
      providerCampaignId: id,
      status: 'delivered',
      sender: 'test',
      createdAt: null,
      summary: { total: 1, delivered: 1, pending: 0, failed: 0 },
    }
  },
}
async function check(label: string, fn: () => Promise<void>): Promise<void> {
  await fn()
  passed++
  process.stdout.write(`PASS ${label}\n`)
}
function statementsFrom(queries: ReturnType<typeof mock.method>): string[] {
  return queries.mock.calls.map((call) => {
    const query: unknown = call.arguments[0]
    return typeof query === 'string' ? query : (query as QueryConfig).text
  })
}
function countEnrollmentInserts(statements: string[]): number {
  return statements.filter((s) => s.toLowerCase().includes('insert into "automation_enrollments"'))
    .length
}
function singleGraph(actions: WorkflowNode[]): WorkflowGraph {
  const graph = createBlankGraph()
  const start = graph.nodes[0],
    end = graph.nodes[1]
  assert.ok(start && end)
  graph.nodes = [start, ...actions, end]
  graph.edges = []
  for (let i = 0; i < graph.nodes.length - 1; i++) {
    const a = graph.nodes[i],
      b = graph.nodes[i + 1]
    assert.ok(a && b)
    graph.edges.push({ id: crypto.randomUUID(), source: a.id, target: b.id, port: 'next' })
  }
  graph.policies.sendStart = '00:00'
  graph.policies.sendEnd = '00:00'
  return graph
}
function action<K extends WorkflowNode['kind']>(kind: K): Extract<WorkflowNode, { kind: K }> {
  const node = createNode(kind)
  assert.equal(node.kind, kind)
  // The constructor is discriminated at runtime; schema parsing remains at publication.
  return node as Extract<WorkflowNode, { kind: K }>
}
async function member(label: string, phone: string | null = null): Promise<string> {
  const [row] = await db
    .insert(members)
    .values({
      displayName: `${PREFIX} ${label}`,
      givenName: label,
      phoneE164: phone,
      membershipStage: 'first_timer',
      status: 'active',
      source: 'app',
    })
    .returning({ id: members.id })
  assert.ok(row)
  memberIds.push(row.id)
  return row.id
}
async function publish(graph: WorkflowGraph, label: string): Promise<string> {
  assert.deepEqual(validateGraph(graph), [], `Invalid fixture graph ${label}`)
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(automations)
      .values({
        name: `${PREFIX} ${label}`,
        graph,
        status: 'active',
        createdBy: owner,
        activatedAt: new Date(),
        nextScheduledAt: new Date(),
      })
      .returning({ id: automations.id })
    assert.ok(row)
    workflowIds.push(row.id)
    await tx
      .insert(automationVersions)
      .values({ automationId: row.id, version: 1, graph, snapshots: {} })
    // Manual publication fixtures baseline all visible events like the management API.
    await tx.execute(
      sql`insert into automation_event_receipts (automation_id,event_id) select ${row.id}::uuid,id from automation_events on conflict do nothing`,
    )
    return row.id
  })
}
async function seed(
  id: string,
  graph: WorkflowGraph,
  subject: string | null,
  facts: Facts = {},
): Promise<string> {
  const [run] = await db
    .insert(automationRuns)
    .values({
      automationId: id,
      version: 1,
      occurrenceKey: crypto.randomUUID(),
      memberId: subject,
      facts: { 'member.id': subject, 'member.membershipStage': 'first_timer', ...facts },
    })
    .returning()
  assert.ok(run)
  const entry = graph.nodes.find((n) => n.kind === 'entry')
  assert.ok(entry)
  await db
    .insert(automationNodeRuns)
    .values({ runId: run.id, nodeId: entry.id, path: 'entry', initialFacts: run.facts })
  return run.id
}
async function tick(now = new Date()): Promise<void> {
  await runAutomations({ now, provider, allowTestSms: true })
}
async function drain(count = 8, now = new Date()): Promise<void> {
  for (let i = 0; i < count; i++) await tick(new Date(Math.max(now.getTime(), Date.now()) + 200))
}
async function park(id: string): Promise<void> {
  await db.update(automations).set({ status: 'paused' }).where(eq(automations.id, id))
}
async function nodeFor(runId: string, nodeId: string) {
  const row = await db.query.automationNodeRuns.findFirst({
    where: and(eq(automationNodeRuns.runId, runId), eq(automationNodeRuns.nodeId, nodeId)),
  })
  assert.ok(row)
  return row
}
async function httpCall(
  name: string,
  data: unknown,
  authCookie = '',
): Promise<{ ok: boolean; text: string }> {
  const id = Buffer.from(
    JSON.stringify({
      file: '/src/lib/server/automations.ts?tss-serverfn-split',
      export: `${name}_createServerFn_handler`,
    }),
  ).toString('base64url')
  const response = await fetch(`${BASE}/_serverFn/${id}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tsr-serverFn': 'true',
      Origin: BASE,
      Cookie: authCookie,
    },
    body: JSON.stringify(toJSON({ data })),
  })
  const text = await response.text()
  return { ok: response.ok && !text.includes('$TSR/Error'), text }
}
async function setup(): Promise<void> {
  await db.insert(user).values([
    {
      id: owner,
      name: `${PREFIX} Staff`,
      email: syntheticEmailForPhone(PHONE),
      phoneNumber: PHONE,
      phoneNumberVerified: true,
      banned: false,
    },
    { id: reader, name: `${PREFIX} Reader`, email: `${reader}@example.invalid`, banned: false },
  ])
  await db.insert(roles).values({ id: roleId, slug: PREFIX, name: PREFIX, isProtected: true })
  await db.insert(userRoles).values({ userId: owner, roleId })
  const ctx = await auth.$context
  await ctx.internalAdapter.createAccount({
    userId: owner,
    providerId: 'credential',
    accountId: owner,
    password: await ctx.password.hash(PASSWORD),
  })
  const response = await auth.api.signInEmail({
    body: { email: syntheticEmailForPhone(PHONE), password: PASSWORD },
    asResponse: true,
  })
  assert.equal(
    response.ok,
    true,
    `Fixture sign-in failed (${response.status}): ${(await response.text()).slice(0, 100)}`,
  )
  cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  assert.ok(cookie)
  await db
    .insert(roles)
    .values({ id: limitedRoleId, slug: `${PREFIX}-limited`, name: `${PREFIX} Limited` })
  await db
    .insert(rolePermissions)
    .values(
      [
        'automations.read',
        'automations.create',
        'automations.update',
        'automations.publish',
        'members.read',
      ].map((permission) => ({ roleId: limitedRoleId, permission })),
    )
  await db.insert(userRoles).values({ userId: reader, roleId: limitedRoleId })
  await ctx.internalAdapter.createAccount({
    userId: reader,
    providerId: 'credential',
    accountId: reader,
    password: await ctx.password.hash(PASSWORD),
  })
  const limitedSignIn = await auth.api.signInEmail({
    body: { email: `${reader}@example.invalid`, password: PASSWORD },
    asResponse: true,
  })
  assert.equal(limitedSignIn.ok, true, 'Limited fixture sign-in failed.')
  limitedCookie = limitedSignIn.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  assert.ok(limitedCookie)
}
async function cleanup(): Promise<void> {
  if (workflowIds.length) await db.delete(automations).where(inArray(automations.id, workflowIds))
  await db.delete(automations).where(like(automations.name, `${PREFIX}%`))
  await db.delete(followUpTasks).where(eq(followUpTasks.createdBy, owner))
  await db.delete(staffNotifications).where(eq(staffNotifications.userId, owner))
  if (memberIds.length) {
    await db.delete(automationEvents).where(inArray(automationEvents.memberId, memberIds))
    await db.delete(members).where(inArray(members.id, memberIds))
  }
  await db.delete(auditLog).where(inArray(auditLog.actorUserId, [owner, reader]))
  if (serviceIds.length) {
    await db.execute(
      sql`delete from automation_events where facts->>'service.id' in (${sql.join(
        serviceIds.map((id) => sql`${id}`),
        sql`,`,
      )})`,
    )
    await db.delete(services).where(inArray(services.id, serviceIds))
  }
  if (serviceTypeIds.length)
    await db.delete(serviceTypes).where(inArray(serviceTypes.id, serviceTypeIds))
  await db.delete(roles).where(inArray(roles.id, [roleId, limitedRoleId]))
  await db.delete(user).where(inArray(user.id, [owner, reader]))
}
try {
  await setup()
  await check(
    'HTTP management rejects anonymous writes and saves authenticated drafts',
    async () => {
      const graph = createBlankGraph()
      const denied = await httpCall('saveAutomation', { name: `${PREFIX} forbidden`, graph })
      assert.equal(denied.ok, false)
      const accepted = await httpCall(
        'saveAutomation',
        { name: `${PREFIX} HTTP draft`, graph },
        cookie,
      )
      assert.equal(accepted.ok, true, accepted.text)
      const row = await db.query.automations.findFirst({
        where: eq(automations.name, `${PREFIX} HTTP draft`),
      })
      assert.ok(row)
      workflowIds.push(row.id)
      assert.equal(row.status, 'draft')
    },
  )
  await check('HTTP scheduler refuses unauthenticated calls', async () => {
    const response = await fetch(`${BASE}/api/automations/run`, { method: 'POST' })
    assert.ok(
      [401, 503].includes(response.status),
      `Unexpected scheduler response ${response.status}`,
    )
  })
  const subject = await member('subject', '+233240700001')
  await check(
    'idle runner checks delivery reports and due nodes without reading the roster',
    async () => {
      const previouslyActive = await db
        .select({ id: automations.id })
        .from(automations)
        .where(eq(automations.status, 'active'))
      const previouslyActiveIds = previouslyActive.map((row) => row.id)
      if (previouslyActiveIds.length) {
        await db
          .update(automations)
          .set({ status: 'paused' })
          .where(inArray(automations.id, previouslyActiveIds))
      }
      const queries = mock.method(Client.prototype, 'query')
      try {
        const result = await runAutomations({ provider, allowTestSms: true })
        assert.deepEqual(result, { checked: 0, advanced: 0, failures: 0 })
        const statements = statementsFrom(queries)
        assert.ok(statements.some((statement) => statement.includes('from "automation_effects"')))
        assert.ok(statements.some((statement) => statement.includes('from "automation_node_runs"')))
        assert.ok(!statements.some((statement) => statement.includes('from "members"')))
      } finally {
        queries.mock.restore()
        if (previouslyActiveIds.length) {
          await db
            .update(automations)
            .set({ status: 'active' })
            .where(inArray(automations.id, previouslyActiveIds))
        }
      }
    },
  )
  await check(
    'stop-event checks batch across versions and member partitions without pulling events or facts',
    async () => {
      const previouslyActive = await db
        .select({ id: automations.id })
        .from(automations)
        .where(eq(automations.status, 'active'))
      const previouslyActiveIds = previouslyActive.map((row) => row.id)
      const insertedEventIds: string[] = []
      let workflowId: string | null = null
      try {
        if (previouslyActiveIds.length) {
          await db
            .update(automations)
            .set({ status: 'paused' })
            .where(inArray(automations.id, previouslyActiveIds))
        }
        const [maxEventRow] = await db
          .select({ maxCreatedAt: sql<Date | null>`max(${automationEvents.createdAt})` })
          .from(automationEvents)
        const floorMs = Math.max(
          Date.now(),
          maxEventRow?.maxCreatedAt ? new Date(maxEventRow.maxCreatedAt).getTime() : 0,
        )
        const baseTime = new Date(floorMs + 120_000)
        const tBefore = new Date(baseTime.getTime() - 30_000)
        const tRunEarly = new Date(baseTime.getTime())
        const tEventMid = new Date(baseTime.getTime() + 60_000)
        const tRunLate = new Date(baseTime.getTime() + 120_000)
        const tNow = new Date(baseTime.getTime() + 180_000)
        const tFuture = new Date(baseTime.getTime() + 3_600_000)

        const makeScheduleGraph = (
          stopEvents: WorkflowGraph['policies']['stopEvents'],
        ): WorkflowGraph => {
          const graph = createBlankGraph()
          graph.trigger = {
            kind: 'schedule',
            everyMinutes: 60,
            anchor: tFuture.toISOString(),
            mode: 'per_member',
            condition: { kind: 'all', conditions: [] },
          }
          graph.policies.stopEvents = stopEvents
          return graph
        }

        const v1Graph = makeScheduleGraph([])
        const v2Graph = makeScheduleGraph(['attendance.recorded', 'member.updated'])
        const [wf] = await db
          .insert(automations)
          .values({
            name: `${PREFIX} batched stop checks`,
            graph: v2Graph,
            version: 2,
            status: 'active',
            createdBy: owner,
            activatedAt: tBefore,
            nextScheduledAt: tFuture,
          })
          .returning({ id: automations.id })
        assert.ok(wf)
        workflowId = wf.id
        workflowIds.push(workflowId)
        await db.insert(automationVersions).values([
          { automationId: workflowId, version: 1, graph: v1Graph, snapshots: {} },
          { automationId: workflowId, version: 2, graph: v2Graph, snapshots: {} },
        ])

        const batchMembers: string[] = []
        for (let i = 0; i < 35; i++) {
          batchMembers.push(await member(`stop-batch-${i}`))
        }

        const expectedCanceled = new Set<string>()
        const allRunIds: string[] = []
        const insertRun = async (
          version: number,
          memberId: string | null,
          createdAt: Date,
          shouldCancel: boolean,
        ) => {
          const [run] = await db
            .insert(automationRuns)
            .values({
              automationId: workflowId!,
              version,
              occurrenceKey: crypto.randomUUID(),
              memberId,
              createdAt,
              facts: { 'member.id': memberId },
            })
            .returning({ id: automationRuns.id })
          assert.ok(run)
          allRunIds.push(run.id)
          if (shouldCancel) expectedCanceled.add(run.id)
        }
        const insertEvent = async (type: string, memberId: string | null, createdAt: Date) => {
          const [ev] = await db
            .insert(automationEvents)
            .values({ type, memberId, createdAt, facts: {} })
            .returning({ id: automationEvents.id })
          assert.ok(ev)
          insertedEventIds.push(ev.id)
        }

        // Version 1 (no stopEvents): 10 member-scoped + 5 null-member -> all remain running
        for (let i = 0; i < 10; i++) {
          await insertRun(1, batchMembers[i]!, tRunEarly, false)
          await insertEvent('attendance.recorded', batchMembers[i]!, tEventMid)
        }
        for (let i = 0; i < 5; i++) {
          await insertRun(1, null, tRunEarly, false)
        }

        // Version 2 (with stopEvents):
        // 10 member-scoped with matching event at/after createdAt -> canceled
        for (let i = 10; i < 20; i++) {
          await insertRun(2, batchMembers[i]!, tRunEarly, true)
          await insertEvent(
            i % 2 === 0 ? 'attendance.recorded' : 'member.updated',
            batchMembers[i]!,
            tEventMid,
          )
        }
        // 10 member-scoped with matching event strictly before createdAt -> ignored
        for (let i = 20; i < 30; i++) {
          await insertRun(2, batchMembers[i]!, tRunLate, false)
          await insertEvent('attendance.recorded', batchMembers[i]!, tBefore)
        }
        // 5 member-scoped with non-matching event type after createdAt -> ignored
        for (let i = 30; i < 35; i++) {
          await insertRun(2, batchMembers[i]!, tRunEarly, false)
          await insertEvent('task.created', batchMembers[i]!, tEventMid)
        }
        // 5 null-member runs created before a null-member stopEvent -> canceled
        for (let i = 0; i < 5; i++) {
          await insertRun(2, null, tRunEarly, true)
        }
        await insertEvent('member.updated', null, tEventMid)
        // 5 null-member runs created after the null-member stopEvent -> ignored even when member-scoped stopEvents occur later
        for (let i = 0; i < 5; i++) {
          await insertRun(2, null, tRunLate, false)
        }
        await insertEvent(
          'attendance.recorded',
          batchMembers[10]!,
          new Date(tRunLate.getTime() + 10_000),
        )

        const queries = mock.method(Client.prototype, 'query')
        let statements: string[] = []
        try {
          const result = await runAutomations({ now: tNow, provider })
          assert.deepEqual(result, { checked: 0, advanced: 0, failures: 0 })
          statements = queries.mock.calls.map((call) => {
            const query: unknown = call.arguments[0]
            return typeof query === 'string' ? query : (query as QueryConfig).text
          })
        } finally {
          queries.mock.restore()
        }

        const versionSelects = statements.filter((s) =>
          /select .* from "automation_versions"/i.test(s),
        )
        const directEventSelects = statements.filter((s) =>
          /^\s*select .* from "automation_events"/i.test(s),
        )
        const runSelects = statements.filter((s) => /^\s*select .* from "automation_runs"/i.test(s))
        const runUpdates = statements.filter((s) => /^\s*update "automation_runs"/i.test(s))

        assert.equal(versionSelects.length, 1, 'Expected 1 batched automation_versions query')
        assert.equal(
          directEventSelects.length,
          0,
          'Expected 0 direct automation_events SELECT queries into Node',
        )
        assert.equal(runSelects.length, 1)
        assert.ok(
          !runSelects[0]?.includes('"facts"'),
          'Expected activeRuns SELECT to omit unused facts JSONB',
        )
        assert.equal(
          runUpdates.length,
          2,
          'Expected 2 set-based automation_runs UPDATEs (non-null and null memberId partitions)',
        )
        assert.ok(
          statements.length <= 25,
          `Expected bounded SQL query count (<= 25), got ${statements.length}`,
        )

        const rows = await db
          .select({
            id: automationRuns.id,
            status: automationRuns.status,
            error: automationRuns.error,
            finishedAt: automationRuns.finishedAt,
          })
          .from(automationRuns)
          .where(inArray(automationRuns.id, allRunIds))
        assert.equal(rows.length, 50)
        for (const row of rows) {
          if (expectedCanceled.has(row.id)) {
            assert.equal(row.status, 'canceled')
            assert.equal(row.error, 'Configured stop event occurred.')
            assert.equal(row.finishedAt?.getTime(), tNow.getTime())
          } else {
            assert.equal(row.status, 'running')
            assert.equal(row.error, null)
            assert.equal(row.finishedAt, null)
          }
        }
      } finally {
        if (insertedEventIds.length) {
          await db.delete(automationEvents).where(inArray(automationEvents.id, insertedEventIds))
        }
        if (workflowId) {
          await park(workflowId)
        }
        if (previouslyActiveIds.length) {
          await db
            .update(automations)
            .set({ status: 'active' })
            .where(inArray(automations.id, previouslyActiveIds))
        }
      }
    },
  )
  await check(
    'concurrent runners create each branched notification and follow-up task once',
    async () => {
      const branch = action('condition')
      branch.condition = {
        kind: 'predicate',
        field: 'member.membershipStage',
        operator: 'eq',
        value: 'first_timer',
      }
      const notify = action('notify')
      notify.title = `${PREFIX} branch notice`
      notify.recipients = { kind: 'staff', userIds: [owner] }
      const task = action('task')
      task.title = `${PREFIX} branch task`
      task.recipients = { kind: 'staff', userIds: [owner] }
      const graph = singleGraph([branch, notify, task])
      const end = graph.nodes.at(-1)
      assert.ok(end)
      const branchEdge = graph.edges.find((e) => e.source === branch.id)
      assert.ok(branchEdge)
      branchEdge.port = 'yes'
      graph.edges.push({ id: crypto.randomUUID(), source: branch.id, target: end.id, port: 'no' })
      const id = await publish(graph, 'branch'),
        run = await seed(id, graph, subject)
      for (let i = 0; i < 6; i++) await Promise.all([tick(), tick()])
      assert.equal(
        (
          await db
            .select()
            .from(staffNotifications)
            .where(eq(staffNotifications.title, notify.title))
        ).length,
        1,
      )
      assert.equal(
        (await db.select().from(followUpTasks).where(eq(followUpTasks.title, task.title))).length,
        1,
      )
      assert.equal(
        (await db.query.automationRuns.findFirst({ where: eq(automationRuns.id, run) }))?.status,
        'completed',
      )
      await park(id)
    },
  )
  await check('real registration event starts one workflow and is not replayed', async () => {
    const notify = action('notify')
    notify.title = `${PREFIX} registered`
    notify.recipients = { kind: 'staff', userIds: [owner] }
    const graph = singleGraph([notify])
    graph.trigger = {
      kind: 'event',
      event: 'member.created',
      condition: {
        kind: 'predicate',
        field: 'member.displayName',
        operator: 'contains',
        value: PREFIX,
      },
    }
    const saved = await httpCall(
      'saveAutomation',
      { name: `${PREFIX} registration`, graph },
      cookie,
    )
    assert.equal(saved.ok, true, saved.text)
    const draft = await db.query.automations.findFirst({
      where: eq(automations.name, `${PREFIX} registration`),
    })
    assert.ok(draft)
    const id = draft.id
    workflowIds.push(id)
    await member('before-activation')
    const activated = await httpCall('setAutomationStatus', { id, status: 'active' }, cookie)
    assert.equal(activated.ok, true, activated.text)
    await member('registered')
    await drain(5)
    const runs = await db.select().from(automationRuns).where(eq(automationRuns.automationId, id))
    assert.equal(runs.length, 1)
    assert.equal(runs[0]?.status, 'completed')
    await drain(2)
    assert.equal(
      (await db.select().from(automationRuns).where(eq(automationRuns.automationId, id))).length,
      1,
    )
    await park(id)
  })
  await check('SMS provider ambiguity is recorded and never retried automatically', async () => {
    const sms = action('sms')
    sms.message = 'Hello {firstname}'
    const graph = singleGraph([sms])
    const id = await publish(graph, 'ambiguous'),
      run = await seed(id, graph, subject)
    const before = sent.length
    ambiguous = true
    await drain(4)
    ambiguous = false
    assert.equal(sent.length - before, 1)
    const node = await nodeFor(run, sms.id)
    const effects = await db
      .select()
      .from(automationEffects)
      .where(eq(automationEffects.nodeRunId, node.id))
    assert.equal(effects[0]?.status, 'unknown')
    await drain(2)
    assert.equal(sent.length - before, 1)
    assert.equal(
      (await db.query.automationRuns.findFirst({ where: eq(automationRuns.id, run) }))?.status,
      'failed',
    )
    await park(id)
  })
  await check(
    'daily cap defers unsent handsets and resumes without duplicating accepted sends',
    async () => {
      const second = await member('second', '+233240700002')
      const sms = action('sms')
      sms.recipients = { kind: 'members', memberIds: [subject, second] }
      const graph = singleGraph([sms])
      graph.policies.dailyCap = 1
      const id = await publish(graph, 'cap'),
        run = await seed(id, graph, subject),
        before = sent.length
      await drain(3)
      assert.equal(sent.length - before, 1)
      let node = await nodeFor(run, sms.id)
      assert.equal(node.status, 'pending')
      assert.match(node.result ?? '', /cap/)
      await drain(2, new Date(Date.now() + 86400000))
      assert.equal(sent.length - before, 2)
      node = await nodeFor(run, sms.id)
      assert.equal(node.status, 'completed')
      assert.notEqual(
        sent[before]?.recipients[0]?.phoneE164,
        sent[before + 1]?.recipients[0]?.phoneE164,
      )
      await park(id)
    },
  )
  await check(
    'event waits with a long timeout poll promptly and resume when the event arrives',
    async () => {
      const wait: WorkflowNode = {
        id: crypto.randomUUID(),
        kind: 'wait',
        label: 'Wait for member change',
        position: { x: 0, y: 0 },
        mode: 'event',
        event: 'member.updated',
        timeoutMinutes: 43200,
      }
      const graph = singleGraph([wait])
      const end = graph.nodes.at(-1)
      assert.ok(end)
      graph.edges.push({
        id: crypto.randomUUID(),
        source: wait.id,
        target: end.id,
        port: 'timeout',
      })
      const id = await publish(graph, 'event wait'),
        run = await seed(id, graph, subject)
      await drain(2)
      let node = await nodeFor(run, wait.id)
      assert.equal(node.status, 'pending')
      assert.ok(
        node.dueAt.getTime() - Date.now() < 120000,
        'Wait must poll before its 30-day timeout.',
      )
      await db.update(members).set({ maritalStatus: 'single' }).where(eq(members.id, subject))
      await drain(2, new Date(Date.now() + 120000))
      node = await nodeFor(run, wait.id)
      assert.equal(node.status, 'completed')
      await park(id)
    },
  )
  await check('a configured stop condition cancels a run before an SMS action', async () => {
    const sms = action('sms'),
      graph = singleGraph([sms])
    graph.policies.stopCondition = {
      kind: 'predicate',
      field: 'member.status',
      operator: 'eq',
      value: 'inactive',
    }
    const id = await publish(graph, 'stop'),
      run = await seed(id, graph, subject),
      before = sent.length
    await db.update(members).set({ status: 'inactive' }).where(eq(members.id, subject))
    await drain(3)
    assert.equal(sent.length, before)
    assert.equal(
      (await db.query.automationRuns.findFirst({ where: eq(automationRuns.id, run) }))?.status,
      'canceled',
    )
    await db.update(members).set({ status: 'active' }).where(eq(members.id, subject))
    await park(id)
  })
  await check(
    'audience exit and re-entry starts a fresh run while old completions remain historical',
    async () => {
      const notify = action('notify')
      notify.title = `${PREFIX} reentry`
      notify.recipients = { kind: 'staff', userIds: [owner] }
      const graph = singleGraph([notify])
      graph.trigger = {
        kind: 'audience',
        condition: {
          kind: 'all',
          conditions: [
            { kind: 'predicate', field: 'member.id', operator: 'eq', value: subject },
            { kind: 'predicate', field: 'member.maritalStatus', operator: 'eq', value: 'single' },
          ],
        },
      }
      graph.policies.includeExisting = true
      graph.policies.reentry = 'after_end'
      const id = await publish(graph, 'reentry')
      await drain(4)
      assert.equal(
        (await db.select().from(automationRuns).where(eq(automationRuns.automationId, id))).length,
        1,
      )
      await db.update(members).set({ maritalStatus: 'married' }).where(eq(members.id, subject))
      await tick()
      await db.update(members).set({ maritalStatus: 'single' }).where(eq(members.id, subject))
      await drain(4)
      const runs = await db.select().from(automationRuns).where(eq(automationRuns.automationId, id))
      assert.equal(runs.length, 2)
      assert.ok(runs.every((r) => r.status === 'completed'))
      await park(id)
    },
  )
  await check(
    'publishing does not grant SMS authority to a workflow-only administrator',
    async () => {
      const graph = singleGraph([action('sms')])
      const saved = await httpCall(
        'saveAutomation',
        { name: `${PREFIX} forbidden SMS`, graph },
        limitedCookie,
      )
      assert.equal(saved.ok, true, saved.text)
      const row = await db.query.automations.findFirst({
        where: eq(automations.name, `${PREFIX} forbidden SMS`),
      })
      assert.ok(row)
      workflowIds.push(row.id)
      const activation = await httpCall(
        'setAutomationStatus',
        { id: row.id, status: 'active' },
        limitedCookie,
      )
      assert.equal(
        activation.ok,
        false,
        'A publisher without SMS send permission must not activate an SMS action.',
      )
      assert.equal(
        (await db.query.automations.findFirst({ where: eq(automations.id, row.id) }))?.status,
        'draft',
      )
    },
  )
  await check(
    'action events chain into another workflow once and ancestry prevents a feedback cycle',
    async () => {
      const chainSubject = await member('chain subject')
      const taskA = action('task')
      taskA.title = `${PREFIX} chain A`
      taskA.recipients = { kind: 'staff', userIds: [owner] }
      const taskB = action('task')
      taskB.title = `${PREFIX} chain B`
      taskB.recipients = { kind: 'staff', userIds: [owner] }
      const graphA = singleGraph([taskA]),
        graphB = singleGraph([taskB])
      const trigger = {
        kind: 'event',
        event: 'task.created',
        condition: { kind: 'predicate', field: 'member.id', operator: 'eq', value: chainSubject },
      } satisfies WorkflowGraph['trigger']
      graphA.trigger = trigger
      graphB.trigger = trigger
      const idA = await publish(graphA, 'chain A'),
        idB = await publish(graphB, 'chain B')
      await seed(idA, graphA, chainSubject, { 'workflow.ancestry': [idA] })
      await drain(10)
      const runs = await db
        .select()
        .from(automationRuns)
        .where(inArray(automationRuns.automationId, [idA, idB]))
      assert.equal(runs.length, 2, 'Exactly the seeded A and derived B executions should exist.')
      assert.ok(runs.every((r) => r.status === 'completed'))
      const derived = runs.find((r) => r.automationId === idB)
      assert.ok(derived)
      assert.deepEqual(derived.facts['workflow.ancestry'], [idA, idB])
      assert.equal(
        (
          await db
            .select()
            .from(followUpTasks)
            .where(inArray(followUpTasks.title, [taskA.title, taskB.title]))
        ).length,
        2,
      )
      await drain(3)
      assert.equal(
        (
          await db
            .select()
            .from(automationRuns)
            .where(inArray(automationRuns.automationId, [idA, idB]))
        ).length,
        2,
      )
      await park(idA)
      await park(idB)
    },
  )
  await check(
    'attendance stops a sleeping sequence, retains first-timer enrollment after promotion, and allows a fresh absence episode',
    async () => {
      const person = await member('returning first timer', '+233240700003')
      const today = new Date().toISOString().slice(0, 10)
      const dateOffset = (days: number) =>
        new Date(Date.parse(`${today}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
      await db
        .update(members)
        .set({ joinedAt: dateOffset(-2) })
        .where(eq(members.id, person))
      const [type] = await db
        .insert(serviceTypes)
        .values({
          name: `${PREFIX} counting service`,
          countsTowardAbsenceStreak: true,
          cadence: 'occasional',
        })
        .returning({ id: serviceTypes.id })
      assert.ok(type)
      const typeId = type.id
      serviceTypeIds.push(typeId)
      async function service(days: number): Promise<string> {
        const [row] = await db
          .insert(services)
          .values({
            serviceTypeId: typeId,
            serviceDate: dateOffset(days),
            rollClosedAt: new Date(),
            title: `${PREFIX} service ${days}`,
          })
          .returning({ id: services.id })
        assert.ok(row)
        serviceIds.push(row.id)
        return row.id
      }
      const first = await service(-2)
      await db.insert(attendance).values({ serviceId: first, memberId: person })
      await service(-1)
      const wait: WorkflowNode = {
        id: crypto.randomUUID(),
        kind: 'wait',
        label: 'Wait 30 days',
        position: { x: 0, y: 0 },
        mode: 'duration',
        minutes: 43200,
      }
      const graph = singleGraph([wait, action('sms')])
      graph.trigger = {
        kind: 'audience',
        condition: {
          kind: 'all',
          conditions: [
            { kind: 'predicate', field: 'member.id', operator: 'eq', value: person },
            {
              kind: 'predicate',
              field: 'member.membershipStage',
              operator: 'eq',
              value: 'first_timer',
            },
            { kind: 'predicate', field: 'missedCount', operator: 'gte', value: 1 },
          ],
        },
      }
      graph.policies.includeExisting = true
      graph.policies.retainEnrollment = true
      graph.policies.reentry = 'after_end'
      graph.policies.stopEvents = ['attendance.recorded']
      const id = await publish(graph, 'first timer return')
      await drain(2)
      let runs = await db.select().from(automationRuns).where(eq(automationRuns.automationId, id))
      assert.equal(runs.length, 1)
      assert.equal(runs[0]?.status, 'running')
      const initialRun = runs[0]
      assert.ok(initialRun)
      const waiting = await nodeFor(initialRun.id, wait.id)
      assert.equal(waiting.status, 'pending')
      assert.equal(waiting.result, 'Waiting.')
      const returningService = await service(0)
      await db.insert(attendance).values({ serviceId: returningService, memberId: person })
      await db.update(members).set({ membershipStage: 'regular' }).where(eq(members.id, person))
      const before = sent.length
      await drain(2)
      assert.equal(
        (await db.query.automationRuns.findFirst({ where: eq(automationRuns.id, initialRun.id) }))
          ?.status,
        'canceled',
        'Stop event must cancel the sleeping run without waiting 30 days.',
      )
      assert.equal(sent.length, before)
      await service(1)
      await drain(2)
      runs = await db.select().from(automationRuns).where(eq(automationRuns.automationId, id))
      assert.equal(runs.length, 2)
      const fresh = runs.find((r) => r.id !== initialRun.id)
      assert.ok(fresh)
      assert.equal(fresh.status, 'running')
      assert.equal(fresh.facts['member.membershipStage'], 'regular')
      assert.equal(fresh.facts['enrollment.membershipStage'], 'first_timer')
      await park(id)
    },
  )
  await check(
    'a recurring audience workflow sends once per handset and creates a new scheduled occurrence',
    async () => {
      const a = await member('scheduled A', '+233240700004'),
        b = await member('scheduled B', '+233240700005')
      const sms = action('sms')
      sms.recipients = { kind: 'audience' }
      const graph = singleGraph([sms])
      const now = new Date()
      graph.trigger = {
        kind: 'schedule',
        everyMinutes: 5,
        anchor: new Date(now.getTime() + 60000).toISOString(),
        mode: 'audience',
        condition: { kind: 'predicate', field: 'member.id', operator: 'in', value: [a, b] },
      }
      const id = await publish(graph, 'scheduled audience'),
        before = sent.length
      await drain(4, new Date(now.getTime() + 120000))
      assert.equal(sent.length - before, 2)
      await drain(4, new Date(now.getTime() + 420000))
      assert.equal(sent.length - before, 4)
      const runs = await db.select().from(automationRuns).where(eq(automationRuns.automationId, id))
      assert.equal(runs.length, 2)
      assert.ok(runs.every((r) => r.status === 'completed'))
      await park(id)
    },
  )
  await check(
    'condition waits read the current task state rather than the triggering snapshot',
    async () => {
      const person = await member('task state subject')
      const wait: WorkflowNode = {
        id: crypto.randomUUID(),
        kind: 'wait',
        label: 'Wait for completion',
        position: { x: 0, y: 0 },
        mode: 'condition',
        condition: { kind: 'predicate', field: 'task.status', operator: 'eq', value: 'completed' },
        pastPolicy: 'run_once',
      }
      const notify = action('notify')
      notify.title = `${PREFIX} completed task`
      notify.recipients = { kind: 'staff', userIds: [owner] }
      const graph = singleGraph([wait, notify])
      graph.trigger = {
        kind: 'event',
        event: 'task.created',
        condition: { kind: 'predicate', field: 'member.id', operator: 'eq', value: person },
      }
      const id = await publish(graph, 'current task state')
      const [task] = await db
        .insert(followUpTasks)
        .values({
          title: `${PREFIX} pending task`,
          memberId: person,
          assigneeUserId: owner,
          createdBy: owner,
        })
        .returning()
      assert.ok(task)
      await drain(2)
      const run = await db.query.automationRuns.findFirst({
        where: eq(automationRuns.automationId, id),
      })
      assert.ok(run)
      assert.equal((await nodeFor(run.id, wait.id)).result, 'Waiting.')
      await db
        .update(followUpTasks)
        .set({ status: 'completed', completedAt: new Date() })
        .where(eq(followUpTasks.id, task.id))
      await drain(4, new Date(Date.now() + 120000))
      assert.equal(
        (await db.query.automationRuns.findFirst({ where: eq(automationRuns.id, run.id) }))?.status,
        'completed',
      )
      assert.equal(
        (
          await db
            .select()
            .from(staffNotifications)
            .where(eq(staffNotifications.title, notify.title))
        ).length,
        1,
      )
      await park(id)
    },
  )
  await check(
    'member event snapshots exclude contact changes and retain supported field transitions',
    async () => {
      const person = await member('private event subject')
      const phone = '+233240799999'
      await db.update(members).set({ phoneE164: phone }).where(eq(members.id, person))
      const events = await db
        .select()
        .from(automationEvents)
        .where(
          and(eq(automationEvents.memberId, person), eq(automationEvents.type, 'member.updated')),
        )
      assert.ok(events.length)
      assert.ok(events.every((event) => !JSON.stringify(event.facts).includes(phone)))
      await db.update(members).set({ membershipStage: 'regular' }).where(eq(members.id, person))
      const transitions = await db
        .select()
        .from(automationEvents)
        .where(
          and(eq(automationEvents.memberId, person), eq(automationEvents.type, 'member.updated')),
        )
      assert.ok(
        transitions.some(
          (event) =>
            event.facts['event.field'] === 'membershipStage' &&
            event.facts['event.oldValue'] === 'first_timer' &&
            event.facts['event.newValue'] === 'regular',
        ),
      )
    },
  )
  await check(
    'due member-scoped steps reuse missed counts from roster facts and recompute after status updates',
    async () => {
      const previouslyActive = await db
        .select({ id: automations.id })
        .from(automations)
        .where(eq(automations.status, 'active'))
      const previouslyActiveIds = previouslyActive.map((row) => row.id)
      const localWorkflowIds: string[] = []
      const localMemberIds: string[] = []
      let localServiceId: string | null = null
      let localServiceTypeId: string | null = null
      try {
        if (previouslyActiveIds.length) {
          await db
            .update(automations)
            .set({ status: 'paused' })
            .where(inArray(automations.id, previouslyActiveIds))
        }
        const today = new Date().toISOString().slice(0, 10)
        const dateOffset = (days: number) =>
          new Date(Date.parse(`${today}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
        const [st] = await db
          .insert(serviceTypes)
          .values({
            name: `${PREFIX} reuse missed count service`,
            countsTowardAbsenceStreak: true,
            cadence: 'weekly',
          })
          .returning({ id: serviceTypes.id })
        assert.ok(st)
        localServiceTypeId = st.id
        const [svc] = await db
          .insert(services)
          .values({
            serviceTypeId: st.id,
            serviceDate: dateOffset(10),
            rollClosedAt: new Date(),
            title: `${PREFIX} reuse missed count closed`,
          })
          .returning({ id: services.id })
        assert.ok(svc)
        localServiceId = svc.id

        const activePeople: string[] = []
        for (let i = 0; i < 5; i++) {
          const [row] = await db
            .insert(members)
            .values({
              displayName: `${PREFIX} missed-reuse active ${i}`,
              givenName: `Active${i}`,
              membershipStage: 'regular',
              status: 'active',
              joinedAt: dateOffset(-3),
              source: 'app',
            })
            .returning({ id: members.id })
          assert.ok(row)
          activePeople.push(row.id)
          localMemberIds.push(row.id)
        }
        const [inactiveRow] = await db
          .insert(members)
          .values({
            displayName: `${PREFIX} missed-reuse inactive`,
            givenName: 'Inactive',
            membershipStage: 'regular',
            status: 'inactive',
            joinedAt: dateOffset(-3),
            source: 'app',
          })
          .returning({ id: members.id })
        assert.ok(inactiveRow)
        localMemberIds.push(inactiveRow.id)

        // Inactive members short-circuit to missedCount = 0 with zero watchlist queries.
        const inactiveQueries = mock.method(Client.prototype, 'query')
        try {
          await db.transaction(async (tx) => {
            const inactiveFacts = await subjectFacts(tx, inactiveRow.id)
            assert.equal(inactiveFacts?.missedCount, 0)
          })
          const statements = statementsFrom(inactiveQueries)
          assert.ok(
            !statements.some((s) => s.includes('from "app_settings"')),
            'Inactive member should skip watchlistData completely',
          )
        } finally {
          inactiveQueries.mock.restore()
        }

        // Active member subjectFacts scopes watchlistData to that single member inside tx,
        // and reflects attendance corrections immediately.
        const firstActiveId = activePeople[0]
        assert.ok(firstActiveId)
        const scopedQueries = mock.method(Client.prototype, 'query')
        try {
          await db.transaction(async (tx) => {
            const directActiveFacts = await subjectFacts(tx, firstActiveId)
            assert.ok(
              typeof directActiveFacts?.missedCount === 'number' &&
                directActiveFacts.missedCount >= 1,
              `Expected active member missedCount >= 1, got ${String(directActiveFacts?.missedCount)}`,
            )
          })
          const statements = statementsFrom(scopedQueries)
          const watchlistMemberQueries = statements.filter(
            (s) => s.includes('from "members"') && s.includes('left join "groups"'),
          )
          const watchlistAttendanceQueries = statements.filter(
            (s) => s.includes('from "attendance"') && !s.includes('inner join "services"'),
          )
          assert.equal(watchlistMemberQueries.length, 1)
          assert.ok(watchlistMemberQueries[0]?.includes('"members"."id" ='))
          assert.equal(watchlistAttendanceQueries.length, 1)
          assert.ok(watchlistAttendanceQueries[0]?.includes('"attendance"."member_id" ='))
        } finally {
          scopedQueries.mock.restore()
        }

        // A roll correction committed right before subjectFacts is reflected immediately.
        await db.insert(attendance).values({
          serviceId: localServiceId,
          memberId: firstActiveId,
          method: 'group_leader',
        })
        await db.transaction(async (tx) => {
          const correctedFacts = await subjectFacts(tx, firstActiveId)
          assert.equal(correctedFacts?.missedCount, 0)
        })
        await db
          .delete(attendance)
          .where(
            and(eq(attendance.serviceId, localServiceId), eq(attendance.memberId, firstActiveId)),
          )

        // 5 due member-scoped condition steps never trigger unscoped full-church watchlist scans.
        const cond = action('condition')
        cond.condition = { kind: 'predicate', field: 'missedCount', operator: 'gte', value: 1 }
        const reuseGraph = singleGraph([cond])
        const reuseEnd = reuseGraph.nodes.at(-1)
        assert.ok(reuseEnd)
        const reuseCondEdge = reuseGraph.edges.find((e) => e.source === cond.id)
        assert.ok(reuseCondEdge)
        reuseCondEdge.port = 'yes'
        reuseGraph.edges.push({
          id: crypto.randomUUID(),
          source: cond.id,
          target: reuseEnd.id,
          port: 'no',
        })
        reuseGraph.trigger = {
          kind: 'event',
          event: 'member.created',
          condition: {
            kind: 'predicate',
            field: 'member.displayName',
            operator: 'contains',
            value: PREFIX,
          },
        }
        const reuseWfId = await publish(reuseGraph, 'reuse missed count')
        localWorkflowIds.push(reuseWfId)
        const reuseNow = new Date()
        const reuseRunIds: string[] = []
        for (const memberId of activePeople) {
          const [run] = await db
            .insert(automationRuns)
            .values({
              automationId: reuseWfId,
              version: 1,
              occurrenceKey: crypto.randomUUID(),
              memberId,
              facts: { 'member.id': memberId, 'member.displayName': `${PREFIX} missed-reuse` },
            })
            .returning()
          assert.ok(run)
          reuseRunIds.push(run.id)
          await db.insert(automationNodeRuns).values({
            runId: run.id,
            nodeId: cond.id,
            path: 'entry/next',
            dueAt: new Date(reuseNow.getTime() - 1000),
            initialFacts: run.facts,
          })
        }

        const reuseQueries = mock.method(Client.prototype, 'query')
        try {
          const result = await runAutomations({ now: reuseNow, provider, allowTestSms: true })
          assert.deepEqual(result, { checked: 5, advanced: 5, failures: 0 })
          const statements = statementsFrom(reuseQueries)
          const unscopedWatchlistMemberScans = statements.filter(
            (s) =>
              s.includes('from "members"') &&
              s.includes('left join "groups"') &&
              !s.includes('"members"."id" ='),
          ).length
          const unscopedWatchlistAttendanceScans = statements.filter(
            (s) =>
              s.includes('from "attendance"') &&
              !s.includes('inner join "services"') &&
              !s.includes('"attendance"."member_id" ='),
          ).length
          assert.equal(
            unscopedWatchlistMemberScans,
            1,
            `Expected only rosterFacts to scan all members, saw ${unscopedWatchlistMemberScans}`,
          )
          assert.equal(
            unscopedWatchlistAttendanceScans,
            1,
            `Expected only rosterFacts to scan all attendance, saw ${unscopedWatchlistAttendanceScans}`,
          )
        } finally {
          reuseQueries.mock.restore()
        }
        const completedReuse = await db
          .select()
          .from(automationNodeRuns)
          .where(
            and(
              inArray(automationNodeRuns.runId, reuseRunIds),
              eq(automationNodeRuns.nodeId, cond.id),
            ),
          )
        assert.equal(completedReuse.length, 5)
        assert.ok(
          completedReuse.every((n) => n.status === 'completed' && n.result === 'Follow yes.'),
        )
        await park(reuseWfId)

        // Updating member.status in-batch invalidates missedByMember and recomputes once outside tx.
        const reactivate = action('update_member')
        reactivate.field = 'status'
        reactivate.value = 'active'
        const statusCond = action('condition')
        statusCond.condition = {
          kind: 'predicate',
          field: 'missedCount',
          operator: 'gte',
          value: 1,
        }
        const statusGraph = singleGraph([reactivate, statusCond])
        const statusEnd = statusGraph.nodes.at(-1)
        assert.ok(statusEnd)
        const statusCondEdge = statusGraph.edges.find((e) => e.source === statusCond.id)
        assert.ok(statusCondEdge)
        statusCondEdge.port = 'yes'
        statusGraph.edges.push({
          id: crypto.randomUUID(),
          source: statusCond.id,
          target: statusEnd.id,
          port: 'no',
        })
        statusGraph.trigger = {
          kind: 'event',
          event: 'member.created',
          condition: {
            kind: 'predicate',
            field: 'member.displayName',
            operator: 'contains',
            value: PREFIX,
          },
        }
        const statusWfId = await publish(statusGraph, 'invalidate missed count on status update')
        localWorkflowIds.push(statusWfId)
        const now = new Date()
        const [run1] = await db
          .insert(automationRuns)
          .values({
            automationId: statusWfId,
            version: 1,
            occurrenceKey: crypto.randomUUID(),
            memberId: inactiveRow.id,
            facts: { 'member.id': inactiveRow.id, 'member.displayName': `${PREFIX} inactive` },
          })
          .returning()
        const [run2] = await db
          .insert(automationRuns)
          .values({
            automationId: statusWfId,
            version: 1,
            occurrenceKey: crypto.randomUUID(),
            memberId: inactiveRow.id,
            facts: { 'member.id': inactiveRow.id, 'member.displayName': `${PREFIX} inactive` },
          })
          .returning()
        assert.ok(run1 && run2)
        await db.insert(automationNodeRuns).values([
          {
            runId: run1.id,
            nodeId: reactivate.id,
            path: 'entry/next',
            dueAt: new Date(now.getTime() - 2000),
            initialFacts: run1.facts,
          },
          {
            runId: run2.id,
            nodeId: statusCond.id,
            path: 'entry/next/next',
            dueAt: new Date(now.getTime() - 1000),
            initialFacts: run2.facts,
          },
        ])

        const result = await runAutomations({ now, provider, allowTestSms: true })
        assert.deepEqual(result, { checked: 2, advanced: 2, failures: 0 })
        const statusCondNode = await nodeFor(run2.id, statusCond.id)
        assert.equal(statusCondNode.status, 'completed')
        assert.equal(statusCondNode.result, 'Follow yes.')
        await park(statusWfId)
      } finally {
        if (localWorkflowIds.length) {
          await db.delete(automations).where(inArray(automations.id, localWorkflowIds))
        }
        if (localMemberIds.length) {
          await db
            .delete(automationEvents)
            .where(inArray(automationEvents.memberId, localMemberIds))
          await db.delete(members).where(inArray(members.id, localMemberIds))
        }
        if (localServiceId) {
          await db.execute(
            sql`delete from automation_events where facts->>'service.id' = ${localServiceId}`,
          )
          await db.delete(services).where(eq(services.id, localServiceId))
        }
        if (localServiceTypeId) {
          await db.delete(serviceTypes).where(eq(serviceTypes.id, localServiceTypeId))
        }
        if (previouslyActiveIds.length) {
          await db
            .update(automations)
            .set({ status: 'active' })
            .where(inArray(automations.id, previouslyActiveIds))
        }
      }
    },
  )
  await check(
    'audience enrollments batch initial inserts, skip steady-state writes, preserve retainEnrollment facts, and detect transitions',
    async () => {
      const previouslyActive = await db
        .select({ id: automations.id })
        .from(automations)
        .where(eq(automations.status, 'active'))
      const previouslyActiveIds = previouslyActive.map((row) => row.id)
      const localMemberIds: string[] = []
      const localServiceIds: string[] = []
      let localServiceTypeId: string | null = null
      let localWorkflowId: string | null = null
      try {
        if (previouslyActiveIds.length) {
          await db
            .update(automations)
            .set({ status: 'paused' })
            .where(inArray(automations.id, previouslyActiveIds))
        }

        const today = new Date().toISOString().slice(0, 10)
        const dateOffset = (days: number) =>
          new Date(Date.parse(`${today}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
        const [st] = await db
          .insert(serviceTypes)
          .values({
            name: `${PREFIX} audience batch service`,
            countsTowardAbsenceStreak: false,
            cadence: 'occasional',
          })
          .returning({ id: serviceTypes.id })
        assert.ok(st)
        localServiceTypeId = st.id

        const [earlyService] = await db
          .insert(services)
          .values({
            serviceTypeId: st.id,
            serviceDate: dateOffset(-2),
            rollClosedAt: new Date(),
            title: `${PREFIX} audience batch early`,
          })
          .returning({ id: services.id })
        const [laterService] = await db
          .insert(services)
          .values({
            serviceTypeId: st.id,
            serviceDate: dateOffset(0),
            rollClosedAt: new Date(),
            title: `${PREFIX} audience batch later`,
          })
          .returning({ id: services.id })
        assert.ok(earlyService && laterService)
        localServiceIds.push(earlyService.id, laterService.id)

        const memberTag = `${PREFIX} audience-batch`
        const insertedMembers = await db
          .insert(members)
          .values(
            Array.from({ length: 12 }, (_, i) => ({
              displayName: `${memberTag} ${i}`,
              givenName: `Audience${i}`,
              membershipStage: 'first_timer' as const,
              maritalStatus: i === 0 ? ('single' as const) : ('married' as const),
              status: 'active' as const,
              joinedAt: dateOffset(-5),
              source: 'app' as const,
            })),
          )
          .returning({ id: members.id })
        assert.equal(insertedMembers.length, 12)
        for (const row of insertedMembers) localMemberIds.push(row.id)
        const retainedId = insertedMembers[0]!.id
        const transitionIds = insertedMembers.slice(1, 4).map((r) => r.id)

        await db.insert(attendance).values({
          serviceId: earlyService.id,
          memberId: retainedId,
          method: 'group_leader',
        })

        const graph = singleGraph([])
        graph.trigger = {
          kind: 'audience',
          condition: {
            kind: 'all',
            conditions: [
              {
                kind: 'predicate',
                field: 'member.displayName',
                operator: 'contains',
                value: memberTag,
              },
              {
                kind: 'predicate',
                field: 'member.membershipStage',
                operator: 'eq',
                value: 'first_timer',
              },
              { kind: 'predicate', field: 'member.maritalStatus', operator: 'eq', value: 'single' },
            ],
          },
        }
        graph.policies.includeExisting = true
        graph.policies.retainEnrollment = true
        graph.policies.reentry = 'after_end'
        localWorkflowId = await publish(graph, 'audience batch enrollments')

        const t0 = new Date()

        // 1. Initial tick batches all active roster enrollments into ceil(roster / 500) upsert queries.
        const [activeRosterRow] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(members)
          .where(and(isNull(members.mergedIntoId), eq(members.status, 'active')))
        const expectedInitialBatches = Math.max(1, Math.ceil((activeRosterRow?.count ?? 0) / 500))
        const initialQueries = mock.method(Client.prototype, 'query')
        try {
          await runAutomations({ now: t0, provider, allowTestSms: true })
          const inserts = countEnrollmentInserts(statementsFrom(initialQueries))
          assert.equal(
            inserts,
            expectedInitialBatches,
            `Expected initial audience tick to batch into ${expectedInitialBatches} enrollment upsert(s), saw ${inserts}`,
          )
        } finally {
          initialQueries.mock.restore()
        }

        const initialEnrollments = await db
          .select()
          .from(automationEnrollments)
          .where(
            and(
              eq(automationEnrollments.automationId, localWorkflowId),
              inArray(automationEnrollments.memberId, localMemberIds),
            ),
          )
        assert.equal(initialEnrollments.length, 12)
        const retainedInitial = initialEnrollments.find((e) => e.memberId === retainedId)
        assert.ok(retainedInitial)
        assert.equal(retainedInitial.matches, true)
        assert.equal(retainedInitial.facts['member.membershipStage'], 'first_timer')
        assert.equal(retainedInitial.facts['attendance.lastDate'], dateOffset(-2))
        assert.ok(
          initialEnrollments
            .filter((e) => e.memberId !== retainedId)
            .every((e) => e.matches === false),
        )

        // 2. Steady-state tick performs 0 enrollment writes.
        const steadyQueries = mock.method(Client.prototype, 'query')
        try {
          await runAutomations({
            now: new Date(t0.getTime() + 60_000),
            provider,
            allowTestSms: true,
          })
          const inserts = countEnrollmentInserts(statementsFrom(steadyQueries))
          assert.equal(
            inserts,
            0,
            `Expected steady-state audience tick to perform 0 enrollment writes, saw ${inserts}`,
          )
        } finally {
          steadyQueries.mock.restore()
        }

        // Complete the initial run so reentry: 'after_end' allows a second run on attendance.lastDate change.
        await drain(2, new Date(t0.getTime() + 61_000))

        let runs = await db
          .select()
          .from(automationRuns)
          .where(eq(automationRuns.automationId, localWorkflowId))
        assert.equal(runs.length, 1)
        const initialRun = runs[0]
        assert.ok(initialRun)
        assert.equal(initialRun.memberId, retainedId)
        assert.equal(initialRun.status, 'completed')

        // 3. Partial-change tick:
        //    - Promote retained member to regular AND record new attendance.lastDate;
        //      retainEnrollment must keep old.facts['member.membershipStage'] === 'first_timer'
        //      and trigger a new run on the attendance.lastDate change.
        //    - Flip 3 non-matching members from married -> single (false -> true transition).
        await db
          .update(members)
          .set({ membershipStage: 'regular' })
          .where(eq(members.id, retainedId))
        await db.insert(attendance).values({
          serviceId: laterService.id,
          memberId: retainedId,
          method: 'group_leader',
        })
        await db
          .update(members)
          .set({ maritalStatus: 'single' })
          .where(inArray(members.id, transitionIds))

        const partialQueries = mock.method(Client.prototype, 'query')
        try {
          await runAutomations({
            now: new Date(t0.getTime() + 120_000),
            provider,
            allowTestSms: true,
          })
          const inserts = countEnrollmentInserts(statementsFrom(partialQueries))
          assert.equal(
            inserts,
            1,
            `Expected partial-change audience tick to batch into 1 enrollment upsert, saw ${inserts}`,
          )
        } finally {
          partialQueries.mock.restore()
        }

        const retainedAfter = await db.query.automationEnrollments.findFirst({
          where: and(
            eq(automationEnrollments.automationId, localWorkflowId),
            eq(automationEnrollments.memberId, retainedId),
          ),
        })
        assert.ok(retainedAfter)
        assert.equal(retainedAfter.matches, true)
        assert.equal(
          retainedAfter.facts['member.membershipStage'],
          'first_timer',
          'retainEnrollment must preserve original member.membershipStage across updates',
        )
        assert.equal(retainedAfter.facts['attendance.lastDate'], dateOffset(0))

        runs = await db
          .select()
          .from(automationRuns)
          .where(eq(automationRuns.automationId, localWorkflowId))
        assert.equal(runs.length, 5)
        const retainedRuns = runs.filter((r) => r.memberId === retainedId)
        assert.equal(retainedRuns.length, 2)
        const latestRetainedRun = retainedRuns.find((r) => r.id !== initialRun.id)
        assert.ok(latestRetainedRun)
        assert.equal(latestRetainedRun.facts['member.membershipStage'], 'regular')
        assert.equal(latestRetainedRun.facts['enrollment.membershipStage'], 'first_timer')
        for (const id of transitionIds) {
          assert.equal(
            runs.filter((r) => r.memberId === id).length,
            1,
            'Expected false -> true transition to create 1 run per newly matching member',
          )
        }

        // 4. Subsequent steady-state tick writes 0 enrollment rows and creates 0 new runs.
        const postChangeSteady = mock.method(Client.prototype, 'query')
        try {
          await runAutomations({
            now: new Date(t0.getTime() + 180_000),
            provider,
            allowTestSms: true,
          })
          const inserts = countEnrollmentInserts(statementsFrom(postChangeSteady))
          assert.equal(
            inserts,
            0,
            `Expected post-change steady-state tick to perform 0 enrollment writes, saw ${inserts}`,
          )
        } finally {
          postChangeSteady.mock.restore()
        }
        assert.equal(
          (
            await db
              .select({ id: automationRuns.id })
              .from(automationRuns)
              .where(eq(automationRuns.automationId, localWorkflowId))
          ).length,
          5,
        )
        // 5. Crossing the 500-row chunk boundary batches 505 new enrollments into 2 upserts.
        const boundaryRows = await db
          .insert(members)
          .values(
            Array.from({ length: 505 }, (_, index) => ({
              displayName: `${PREFIX} chunk-boundary-${index}`,
              givenName: `Chunk${index}`,
              membershipStage: 'regular' as const,
              maritalStatus: 'married' as const,
              status: 'active' as const,
              joinedAt: dateOffset(-5),
              source: 'app' as const,
            })),
          )
          .returning({ id: members.id })
        const boundaryIds = boundaryRows.map((row) => row.id)
        localMemberIds.push(...boundaryIds)
        const boundaryQueries = mock.method(Client.prototype, 'query')
        try {
          await runAutomations({
            now: new Date(t0.getTime() + 240_000),
            provider,
            allowTestSms: true,
          })
          const inserts = countEnrollmentInserts(statementsFrom(boundaryQueries))
          assert.equal(
            inserts,
            2,
            `Expected 505 new enrollments to split across 2 chunked upserts, saw ${inserts}`,
          )
        } finally {
          boundaryQueries.mock.restore()
        }
        const boundaryEnrollments = await db
          .select({ id: automationEnrollments.id })
          .from(automationEnrollments)
          .where(
            and(
              eq(automationEnrollments.automationId, localWorkflowId),
              inArray(automationEnrollments.memberId, boundaryIds),
            ),
          )
        assert.equal(boundaryEnrollments.length, 505)
        await park(localWorkflowId)
      } finally {
        if (localWorkflowId) {
          await db.delete(automations).where(eq(automations.id, localWorkflowId))
        }
        if (localMemberIds.length) {
          await db
            .delete(automationEvents)
            .where(inArray(automationEvents.memberId, localMemberIds))
          await db.delete(members).where(inArray(members.id, localMemberIds))
        }
        if (localServiceIds.length) {
          await db.execute(
            sql`delete from automation_events where facts->>'service.id' in (${sql.join(
              localServiceIds.map((id) => sql`${id}`),
              sql`,`,
            )})`,
          )
          await db.delete(services).where(inArray(services.id, localServiceIds))
        }
        if (localServiceTypeId) {
          await db.delete(serviceTypes).where(eq(serviceTypes.id, localServiceTypeId))
        }
        if (previouslyActiveIds.length) {
          await db
            .update(automations)
            .set({ status: 'active' })
            .where(inArray(automations.id, previouslyActiveIds))
        }
      }
    },
  )
  await check(
    'recipient actions batch effects, tasks, notifications, preserve SMS cap/failed cutoff, and dedupe handsets',
    async () => {
      const previouslyActive = await db
        .select({ id: automations.id })
        .from(automations)
        .where(eq(automations.status, 'active'))
      const previouslyActiveIds = previouslyActive.map((row) => row.id)
      const localWorkflowIds: string[] = []
      const localMemberIds: string[] = []
      const localStaffIds: string[] = []
      const localTaskTitles: string[] = []
      try {
        if (previouslyActiveIds.length) {
          await db
            .update(automations)
            .set({ status: 'paused' })
            .where(inArray(automations.id, previouslyActiveIds))
        }

        // Part A: 35-recipient task + notify steps batch into constant SQL queries and fire task.created events.
        for (let i = 0; i < 35; i++) localStaffIds.push(crypto.randomUUID())
        await db.insert(user).values(
          localStaffIds.map((id, i) => ({
            id,
            name: `${PREFIX} Batch Staff ${i}`,
            email: `${id}@example.invalid`,
            banned: false,
          })),
        )
        const taskSubject = await member('batch-recipient-subject', '+233249870000')
        localMemberIds.push(taskSubject)

        const taskNode = action('task')
        taskNode.title = `${PREFIX} batched task`
        taskNode.description = 'Follow up with subject'
        taskNode.recipients = { kind: 'staff', userIds: localStaffIds }
        localTaskTitles.push(taskNode.title)

        const notifyNode = action('notify')
        notifyNode.title = `${PREFIX} batched notify`
        notifyNode.message = 'Broadcast notice'
        notifyNode.recipients = { kind: 'staff', userIds: localStaffIds }

        const staffGraph = singleGraph([taskNode, notifyNode])
        staffGraph.policies.dailyCap = 500
        const staffWfId = await publish(staffGraph, 'batched task and notify')
        localWorkflowIds.push(staffWfId)
        const staffRunId = await seed(staffWfId, staffGraph, taskSubject)

        // Advance entry -> task step
        const t0 = new Date(Date.now() + 5000)
        await runAutomations({ now: t0, provider, allowTestSms: true })
        const taskStep = await nodeFor(staffRunId, taskNode.id)
        assert.equal(taskStep.status, 'pending')

        const taskQueries = mock.method(Client.prototype, 'query')
        try {
          const result = await runAutomations({
            now: new Date(t0.getTime() + 1000),
            provider,
            allowTestSms: true,
          })
          assert.deepEqual(result, { checked: 1, advanced: 1, failures: 0 })
          const statements = statementsFrom(taskQueries)
          const effectSelects = statements.filter(
            (s) =>
              /select .* from "automation_effects".*"node_run_id"/i.test(s) &&
              !/count\(\*\)/i.test(s),
          )
          const effectInserts = statements.filter((s) =>
            /insert into "automation_effects"/i.test(s),
          )
          const taskInserts = statements.filter((s) => /insert into "follow_up_tasks"/i.test(s))
          assert.equal(effectSelects.length, 1, 'Expected 1 preloaded automation_effects SELECT')
          assert.equal(effectInserts.length, 1, 'Expected 1 batched automation_effects INSERT')
          assert.equal(taskInserts.length, 1, 'Expected 1 batched follow_up_tasks INSERT')
        } finally {
          taskQueries.mock.restore()
        }

        const createdTasks = await db
          .select()
          .from(followUpTasks)
          .where(eq(followUpTasks.title, taskNode.title))
        assert.equal(createdTasks.length, 35)
        assert.equal(
          new Set(createdTasks.map((t) => t.assigneeUserId)).size,
          35,
          'Expected one follow-up task per staff recipient',
        )
        const taskEvents = await db
          .select()
          .from(automationEvents)
          .where(
            and(
              eq(automationEvents.type, 'task.created'),
              eq(automationEvents.originRunId, staffRunId),
            ),
          )
        assert.equal(
          taskEvents.length,
          35,
          'Expected bulk follow_up_tasks insert to fire task.created trigger for all 35 rows',
        )

        const notifyStep = await nodeFor(staffRunId, notifyNode.id)
        assert.equal(notifyStep.status, 'pending')
        const notifyQueries = mock.method(Client.prototype, 'query')
        try {
          const result = await runAutomations({
            now: new Date(t0.getTime() + 2000),
            provider,
            allowTestSms: true,
          })
          assert.deepEqual(result, { checked: 1, advanced: 1, failures: 0 })
          const statements = statementsFrom(notifyQueries)
          const effectSelects = statements.filter(
            (s) =>
              /select .* from "automation_effects".*"node_run_id"/i.test(s) &&
              !/count\(\*\)/i.test(s),
          )
          const effectInserts = statements.filter((s) =>
            /insert into "automation_effects"/i.test(s),
          )
          const notifyInserts = statements.filter((s) =>
            /insert into "staff_notifications"/i.test(s),
          )
          assert.equal(effectSelects.length, 1, 'Expected 1 preloaded automation_effects SELECT')
          assert.equal(effectInserts.length, 1, 'Expected 1 batched automation_effects INSERT')
          assert.equal(notifyInserts.length, 1, 'Expected 1 batched staff_notifications INSERT')
        } finally {
          notifyQueries.mock.restore()
        }

        const createdNotifs = await db
          .select()
          .from(staffNotifications)
          .where(eq(staffNotifications.title, notifyNode.title))
        assert.equal(createdNotifs.length, 35)
        assert.equal(new Set(createdNotifs.map((n) => n.userId)).size, 35)
        await park(staffWfId)

        // Part B: SMS daily-cap deferred cutoff stops BEFORE a later failed effect, preserves sends order,
        // and unreachable + duplicate handset deduping works identically.
        const smsMemberRows = await db
          .insert(members)
          .values([
            {
              displayName: `${PREFIX} sms-unreach-0`,
              givenName: 'Unreach0',
              phoneE164: null,
              membershipStage: 'first_timer',
              status: 'active',
              source: 'app',
            },
            {
              displayName: `${PREFIX} sms-dup-0`,
              givenName: 'Dup0',
              phoneE164: '+233249880001',
              membershipStage: 'first_timer',
              status: 'active',
              source: 'app',
            },
            {
              displayName: `${PREFIX} sms-dup-1`,
              givenName: 'Dup1',
              phoneE164: '+233249880001',
              membershipStage: 'first_timer',
              status: 'active',
              source: 'app',
            },
            {
              displayName: `${PREFIX} sms-unreach-1`,
              givenName: 'Unreach1',
              phoneE164: null,
              membershipStage: 'first_timer',
              status: 'active',
              source: 'app',
            },
            ...Array.from({ length: 6 }, (_, i) => ({
              displayName: `${PREFIX} sms-uniq-${i}`,
              givenName: `Uniq${i}`,
              phoneE164: `+23324988000${i + 2}`,
              membershipStage: 'first_timer' as const,
              status: 'active' as const,
              source: 'app' as const,
            })),
          ])
          .returning({ id: members.id })
        const smsMemberIds = smsMemberRows.map((r) => r.id)
        localMemberIds.push(...smsMemberIds)

        const resolvedTargets = await recipients({ kind: 'members', memberIds: smsMemberIds }, null)
        const uniquePhonesInOrder: string[] = []
        const seenPhones = new Set<string>()
        for (const t of resolvedTargets) {
          if (t.phone && !seenPhones.has(t.phone)) {
            seenPhones.add(t.phone)
            uniquePhonesInOrder.push(t.phone)
          }
        }
        assert.equal(uniquePhonesInOrder.length, 7)

        // Pre-seed a `failed` effect on the 6th unique phone (index 5). With dailyCap = 4 and 1 existing effect
        // created today, remaining = 3 -> should prepare phones [0, 1, 2], hit cap on index 3, defer without throwing!
        const smsCapNode = action('sms')
        smsCapNode.message = 'Cap test {firstname}'
        smsCapNode.recipients = { kind: 'members', memberIds: smsMemberIds }
        const smsCapGraph = singleGraph([smsCapNode])
        smsCapGraph.policies.dailyCap = 4
        const smsCapWfId = await publish(smsCapGraph, 'batched sms cap cutoff')
        localWorkflowIds.push(smsCapWfId)
        const smsCapRunId = await seed(smsCapWfId, smsCapGraph, taskSubject)

        const tSms = new Date(Date.now() + 5000)
        const tSmsCapTick = new Date(tSms.getTime() + 1000)
        await runAutomations({ now: tSms, provider, allowTestSms: true })
        const smsCapStep = await nodeFor(smsCapRunId, smsCapNode.id)
        assert.equal(smsCapStep.status, 'pending')

        const smsCapWorkflow = await db.query.automations.findFirst({
          where: eq(automations.id, smsCapWfId),
        })
        const smsCapVersion = await db.query.automationVersions.findFirst({
          where: and(
            eq(automationVersions.automationId, smsCapWfId),
            eq(automationVersions.version, 1),
          ),
        })
        const smsCapRun = await db.query.automationRuns.findFirst({
          where: eq(automationRuns.id, smsCapRunId),
        })
        assert.ok(smsCapWorkflow && smsCapVersion && smsCapRun)

        const failedPhone = uniquePhonesInOrder[5]!
        await db.insert(automationEffects).values({
          nodeRunId: smsCapStep.id,
          recipientKey: failedPhone,
          status: 'failed',
          error: 'Simulated prior failure past cap',
          createdAt: tSmsCapTick,
        })

        const capQueries = mock.method(Client.prototype, 'query')
        let capPrepared: Awaited<ReturnType<typeof prepareRecipientActions>>
        try {
          capPrepared = await db.transaction((tx) =>
            prepareRecipientActions({
              tx,
              a: smsCapWorkflow,
              run: smsCapRun,
              step: smsCapStep,
              node: smsCapNode,
              facts: smsCapRun.facts,
              version: smsCapVersion,
              now: tSmsCapTick,
            }),
          )
          const statements = statementsFrom(capQueries)
          const effectSelects = statements.filter(
            (s) =>
              /select .* from "automation_effects".*"node_run_id"/i.test(s) &&
              !/count\(\*\)/i.test(s),
          )
          const effectInserts = statements.filter((s) =>
            /insert into "automation_effects"/i.test(s),
          )
          assert.equal(effectSelects.length, 1, 'Expected 1 preloaded automation_effects SELECT')
          assert.ok(
            effectInserts.length >= 1 && effectInserts.length <= 2,
            `Expected 1-2 batched automation_effects INSERTs, got ${effectInserts.length}`,
          )
        } finally {
          capQueries.mock.restore()
        }

        assert.equal(capPrepared.deferred, true, 'Expected daily cap to defer remaining recipients')
        assert.deepEqual(
          capPrepared.sends.map((s) => s.phone),
          uniquePhonesInOrder.slice(0, 3),
          'Expected deferred SMS sends to preserve exact recipient ordering',
        )
        const deferredStep = await nodeFor(smsCapRunId, smsCapNode.id)
        assert.equal(deferredStep.status, 'pending')
        assert.match(deferredStep.result ?? '', /Daily cap reached/)

        // Mark the first 3 dispatching effects as accepted, then advance to the next day: remaining resets to 4,
        // so the loop reaches failedPhone (index 5) and throws, rolling back queued inserts for indices 3 and 4.
        await db
          .update(automationEffects)
          .set({ status: 'accepted' })
          .where(
            and(
              eq(automationEffects.nodeRunId, smsCapStep.id),
              inArray(automationEffects.recipientKey, uniquePhonesInOrder.slice(0, 3)),
            ),
          )
        await assert.rejects(
          () =>
            db.transaction((tx) =>
              prepareRecipientActions({
                tx,
                a: smsCapWorkflow,
                run: smsCapRun,
                step: deferredStep,
                node: smsCapNode,
                facts: smsCapRun.facts,
                version: smsCapVersion,
                now: new Date(tSmsCapTick.getTime() + 86400000),
              }),
            ),
          /unresolved or failed outcome/,
        )
        const postRollbackEffects = await db
          .select()
          .from(automationEffects)
          .where(eq(automationEffects.nodeRunId, smsCapStep.id))
        const postRollbackKeys = new Set(postRollbackEffects.map((e) => e.recipientKey))
        assert.equal(postRollbackKeys.has(uniquePhonesInOrder[3]!), false)
        assert.equal(postRollbackKeys.has(uniquePhonesInOrder[4]!), false)
        await park(smsCapWfId)

        // Part C: Clean SMS broadcast with unreachable + duplicate handsets completes in constant batched queries.
        const smsCleanNode = action('sms')
        smsCleanNode.message = 'Clean batch {firstname}'
        smsCleanNode.recipients = { kind: 'members', memberIds: smsMemberIds }
        const smsCleanGraph = singleGraph([smsCleanNode])
        smsCleanGraph.policies.dailyCap = 500
        const smsCleanWfId = await publish(smsCleanGraph, 'batched sms clean dedupe')
        localWorkflowIds.push(smsCleanWfId)
        const smsCleanRunId = await seed(smsCleanWfId, smsCleanGraph, taskSubject)

        const tClean = new Date(Date.now() + 5000)
        await runAutomations({ now: tClean, provider, allowTestSms: true })
        const smsCleanStep = await nodeFor(smsCleanRunId, smsCleanNode.id)
        const sentBeforeClean = sent.length
        const cleanQueries = mock.method(Client.prototype, 'query')
        try {
          const result = await runAutomations({
            now: new Date(tClean.getTime() + 1000),
            provider,
            allowTestSms: true,
          })
          assert.deepEqual(result, { checked: 1, advanced: 0, failures: 0 })
          const statements = statementsFrom(cleanQueries)
          const effectPreloadSelects = statements.filter(
            (s) =>
              /select .* from "automation_effects".*"node_run_id"/i.test(s) &&
              !/count\(\*\)/i.test(s) &&
              !/in \(/i.test(s),
          )
          const effectInserts = statements.filter((s) =>
            /insert into "automation_effects"/i.test(s),
          )
          assert.equal(
            effectPreloadSelects.length,
            1,
            'Expected 1 preloaded automation_effects SELECT in prepareRecipientActions',
          )
          assert.equal(
            effectInserts.length,
            2,
            'Expected 2 batched automation_effects INSERTs (1 skipped + 1 active)',
          )
        } finally {
          cleanQueries.mock.restore()
        }

        const cleanSentPhones = sent
          .slice(sentBeforeClean)
          .map((req) => req.recipients[0]?.phoneE164 ?? '')
        assert.deepEqual(
          cleanSentPhones,
          uniquePhonesInOrder,
          'Expected deduped SMS sends in exact recipient order',
        )
        const cleanEffects = await db
          .select()
          .from(automationEffects)
          .where(eq(automationEffects.nodeRunId, smsCleanStep.id))
        assert.equal(cleanEffects.filter((e) => e.status === 'skipped').length, 2)
        assert.equal(cleanEffects.filter((e) => e.status === 'accepted').length, 7)
        assert.equal((await nodeFor(smsCleanRunId, smsCleanNode.id)).status, 'completed')
        await park(smsCleanWfId)

        // Part C: Crossing the 500-row chunk limit in prepareRecipientActions (501 targets)
        // splits effect, task, and notification inserts across 2 batches and fires all 501 task events.
        const chunkStaffIds: string[] = []
        for (let i = 0; i < 501; i++) chunkStaffIds.push(crypto.randomUUID())
        localStaffIds.push(...chunkStaffIds)
        await db.insert(user).values(
          chunkStaffIds.map((id, i) => ({
            id,
            name: `${PREFIX} Chunk Staff ${i}`,
            email: `${id}@example.invalid`,
            banned: false,
          })),
        )
        const [chunkWf] = await db.select().from(automations).where(eq(automations.id, staffWfId))
        const [chunkVersion] = await db
          .select()
          .from(automationVersions)
          .where(eq(automationVersions.automationId, staffWfId))
        assert.ok(chunkWf && chunkVersion)
        const highCapVersion = {
          ...chunkVersion,
          graph: {
            ...chunkVersion.graph,
            policies: { ...chunkVersion.graph.policies, dailyCap: 1200 },
          },
        }
        const [chunkRun] = await db
          .insert(automationRuns)
          .values({
            automationId: staffWfId,
            version: chunkVersion.version,
            occurrenceKey: crypto.randomUUID(),
            memberId: taskSubject,
            facts: { 'member.id': taskSubject, 'member.displayName': `${PREFIX} chunk subject` },
          })
          .returning()
        assert.ok(chunkRun)
        const chunkTaskNode = action('task')
        chunkTaskNode.title = `${PREFIX} chunked 501 task`
        chunkTaskNode.description = 'Multi-batch follow-up'
        chunkTaskNode.recipients = { kind: 'staff', userIds: chunkStaffIds }
        localTaskTitles.push(chunkTaskNode.title)
        const chunkNotifyNode = action('notify')
        chunkNotifyNode.title = `${PREFIX} chunked 501 notify`
        chunkNotifyNode.message = 'Multi-batch notice'
        chunkNotifyNode.recipients = { kind: 'staff', userIds: chunkStaffIds }
        const [chunkTaskStep, chunkNotifyStep] = await db
          .insert(automationNodeRuns)
          .values([
            {
              runId: chunkRun.id,
              nodeId: chunkTaskNode.id,
              path: 'chunk/task',
              initialFacts: chunkRun.facts,
            },
            {
              runId: chunkRun.id,
              nodeId: chunkNotifyNode.id,
              path: 'chunk/notify',
              initialFacts: chunkRun.facts,
            },
          ])
          .returning()
        assert.ok(chunkTaskStep && chunkNotifyStep)

        const chunkNow = new Date(Date.now() + 86_400_000)
        const chunkTaskQueries = mock.method(Client.prototype, 'query')
        try {
          const outcome = await db.transaction(async (tx) => {
            await tx.execute(sql`select set_config('automation.origin_run', ${chunkRun.id}, true)`)
            return prepareRecipientActions({
              tx,
              a: chunkWf,
              run: chunkRun,
              step: chunkTaskStep,
              node: chunkTaskNode,
              facts: chunkRun.facts,
              version: highCapVersion,
              now: chunkNow,
            })
          })
          assert.equal(outcome.deferred, false)
          const statements = statementsFrom(chunkTaskQueries)
          assert.equal(
            statements.filter((s) => /insert into "automation_effects"/i.test(s)).length,
            2,
            'Expected 2 chunked automation_effects INSERTs for 501 task recipients',
          )
          assert.equal(
            statements.filter((s) => /insert into "follow_up_tasks"/i.test(s)).length,
            2,
            'Expected 2 chunked follow_up_tasks INSERTs for 501 task recipients',
          )
        } finally {
          chunkTaskQueries.mock.restore()
        }
        assert.equal(
          (
            await db
              .select({ id: automationEffects.id })
              .from(automationEffects)
              .where(eq(automationEffects.nodeRunId, chunkTaskStep.id))
          ).length,
          501,
        )
        assert.equal(
          (
            await db
              .select({ id: followUpTasks.id })
              .from(followUpTasks)
              .where(eq(followUpTasks.title, chunkTaskNode.title))
          ).length,
          501,
        )
        assert.equal(
          (
            await db
              .select({ id: automationEvents.id })
              .from(automationEvents)
              .where(
                and(
                  eq(automationEvents.type, 'task.created'),
                  eq(automationEvents.originRunId, chunkRun.id),
                ),
              )
          ).length,
          501,
        )

        const chunkNotifyQueries = mock.method(Client.prototype, 'query')
        try {
          const outcome = await db.transaction((tx) =>
            prepareRecipientActions({
              tx,
              a: chunkWf,
              run: chunkRun,
              step: chunkNotifyStep,
              node: chunkNotifyNode,
              facts: chunkRun.facts,
              version: highCapVersion,
              now: chunkNow,
            }),
          )
          assert.equal(outcome.deferred, false)
          const statements = statementsFrom(chunkNotifyQueries)
          assert.equal(
            statements.filter((s) => /insert into "automation_effects"/i.test(s)).length,
            2,
            'Expected 2 chunked automation_effects INSERTs for 501 notify recipients',
          )
          assert.equal(
            statements.filter((s) => /insert into "staff_notifications"/i.test(s)).length,
            2,
            'Expected 2 chunked staff_notifications INSERTs for 501 notify recipients',
          )
        } finally {
          chunkNotifyQueries.mock.restore()
        }
        assert.equal(
          (
            await db
              .select({ id: automationEffects.id })
              .from(automationEffects)
              .where(eq(automationEffects.nodeRunId, chunkNotifyStep.id))
          ).length,
          501,
        )
        assert.equal(
          (
            await db
              .select({ id: staffNotifications.id })
              .from(staffNotifications)
              .where(eq(staffNotifications.title, chunkNotifyNode.title))
          ).length,
          501,
        )
      } finally {
        if (localWorkflowIds.length) {
          await db.delete(automations).where(inArray(automations.id, localWorkflowIds))
        }
        if (localTaskTitles.length) {
          await db.delete(followUpTasks).where(inArray(followUpTasks.title, localTaskTitles))
        }
        if (localStaffIds.length) {
          await db
            .delete(staffNotifications)
            .where(inArray(staffNotifications.userId, localStaffIds))
        }
        if (localMemberIds.length) {
          await db
            .delete(automationEvents)
            .where(inArray(automationEvents.memberId, localMemberIds))
          await db.delete(members).where(inArray(members.id, localMemberIds))
        }
        if (localStaffIds.length) {
          await db.delete(user).where(inArray(user.id, localStaffIds))
        }
        if (previouslyActiveIds.length) {
          await db
            .update(automations)
            .set({ status: 'active' })
            .where(inArray(automations.id, previouslyActiveIds))
        }
      }
    },
  )
  process.stdout.write(
    `\n${passed} automation integration checks passed. SMS provider was fake throughout.\n`,
  )
} finally {
  await cleanup()
  await pool.end()
}
