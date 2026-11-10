/** Built Cloudflare Workers runtime smoke, local isolated database and internal actions only. */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { eq, sql } from 'drizzle-orm'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import {
  automations,
  automationRuns,
  automationEvents,
  staffNotifications,
  members,
  user,
  auditLog,
} from '../src/db/schema'
import { createBlankGraph, createNode } from '../src/lib/automations/catalog'
const base = process.env.AUTOMATION_RUNTIME_BASE_URL ?? 'http://localhost:3010'
const connection = new URL(process.env.DATABASE_URL ?? 'postgres://missing')
assert.ok(
  ['localhost', '127.0.0.1'].includes(connection.hostname) &&
    connection.pathname === '/ghlc_automation_test',
  'Use the local automation test database.',
)
assert.ok(new URL(base).hostname === 'localhost', 'Use a local Workers runtime.')
const prefix = `zz-runtime-${crypto.randomUUID()}`
const manifest = readFileSync('.output/server/chunks/virtual/entry.mjs', 'utf8')
let cookie = '',
  workflowId: string | undefined,
  memberId: string | undefined
let checks = 0
function check(label: string, condition: boolean) {
  assert.ok(condition, label)
  checks++
  console.info(`PASS ${label}`)
}
async function call(name: string, data: unknown) {
  const match = [
    ...manifest.matchAll(/["']?([a-f0-9]{64})["']?:\{functionName:["']([^"']+)["']/g),
  ].find((entry) => entry[2] === `${name}_createServerFn_handler`)
  assert.ok(match?.[1], `Built function ${name} exists`)
  const response = await fetch(`${base}/_serverFn/${match[1]}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tsr-serverFn': 'true',
      Origin: base,
      Cookie: cookie,
    },
    body: JSON.stringify(toJSON({ data })),
  })
  const body = await response.text()
  assert.ok(response.ok && !body.includes('$TSR/Error'), `${name} response: ${body.slice(0, 300)}`)
  return body
}
async function main() {
  const owner = await db.query.user.findFirst({
    where: eq(user.email, 'automation-demo@example.invalid'),
  })
  assert.ok(owner, 'Run demo:automations first')
  const login = await fetch(`${base}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ phoneNumber: '+233240000099', password: 'automation-demo-local' }),
  })
  check('Workers accepts local demo sign-in with the actual origin', login.ok)
  cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  const page = await fetch(`${base}/automations/new`, { headers: { Cookie: cookie } })
  check(
    'authenticated canvas renders in workerd',
    page.status === 200 && (await page.text()).includes('Workflow canvas'),
  )
  const graph = createBlankGraph(),
    notify = createNode('notify')
  assert.ok(notify.kind === 'notify')
  notify.title = prefix
  notify.message = 'Runtime notification'
  notify.recipients = { kind: 'staff', userIds: [owner.id] }
  const start = graph.nodes[0],
    end = graph.nodes[1]
  assert.ok(start && end)
  graph.nodes = [start, notify, end]
  graph.edges = [
    { id: crypto.randomUUID(), source: start.id, target: notify.id, port: 'next' },
    { id: crypto.randomUUID(), source: notify.id, target: end.id, port: 'next' },
  ]
  graph.trigger = {
    kind: 'event',
    event: 'member.created',
    condition: { kind: 'predicate', field: 'member.displayName', operator: 'eq', value: prefix },
  }
  graph.policies.sendStart = '00:00'
  graph.policies.sendEnd = '00:00'
  await call('saveAutomation', { name: prefix, graph })
  const saved = await db.query.automations.findFirst({ where: eq(automations.name, prefix) })
  assert.ok(saved)
  workflowId = saved.id
  check('built server function persists the canvas definition', saved.status === 'draft')
  await call('setAutomationStatus', { id: workflowId, status: 'active' })
  const [person] = await db
    .insert(members)
    .values({ displayName: prefix, source: 'app' })
    .returning()
  assert.ok(person)
  memberId = person.id
  const tick = () =>
    fetch(`${base}/api/automations/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.AUTOMATION_CRON_SECRET ?? ''}` },
    })
  for (let i = 0; i < 4; i++) assert.ok((await tick()).ok, 'Workers runner response')
  check(
    'concurrent Workers ticks remain successful',
    (await Promise.all([tick(), tick()])).every((response) => response.ok),
  )
  const runs = await db
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.automationId, workflowId))
  const notes = await db
    .select()
    .from(staffNotifications)
    .where(eq(staffNotifications.title, prefix))
  check(
    'database event advances to one completed execution in workerd',
    runs.length === 1 && runs[0]?.status === 'completed',
  )
  check(
    'workflow action creates one staff notification',
    notes.length === 1 && notes[0]?.userId === owner.id,
  )
  const inbox = await fetch(`${base}/notifications`, { headers: { Cookie: cookie } })
  check(
    'staff inbox reads and renders the new notification in workerd',
    inbox.status === 200 && (await inbox.text()).includes(prefix),
  )
  check(
    'scheduler refuses missing shared secret',
    (await fetch(`${base}/api/automations/run`, { method: 'POST' })).status === 401,
  )
  await call('setAutomationStatus', { id: workflowId, status: 'paused' })
  graph.trigger = { kind: 'manual', mode: 'per_member', condition: graph.trigger.condition }
  graph.policies.reentry = 'parallel'
  await call('saveAutomation', { id: workflowId, name: prefix, graph })
  await call('setAutomationStatus', { id: workflowId, status: 'active' })
  await tick()
  check(
    'Workers scheduler leaves manual revision idle',
    (await db.select().from(automationRuns).where(eq(automationRuns.automationId, workflowId)))
      .length === 1,
  )
  const requestId = crypto.randomUUID()
  await call('runAutomationManually', { id: workflowId, requestId })
  await call('runAutomationManually', { id: workflowId, requestId })
  for (let i = 0; i < 4; i++) assert.ok((await tick()).ok)
  const manualRuns = await db
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.automationId, workflowId))
  check(
    'Workers manual endpoint queues once and completes through processor',
    manualRuns.length === 2 && manualRuns.every((run) => run.status === 'completed'),
  )
  const manualNotes = await db
    .select()
    .from(staffNotifications)
    .where(eq(staffNotifications.title, prefix))
  check('Workers duplicate manual request creates only one new effect', manualNotes.length === 2)
  console.info(`${checks} Workers runtime checks passed. No SMS was sent.`)
}
main()
  .finally(async () => {
    const cleanupId =
      workflowId ??
      (await db.query.automations.findFirst({ where: eq(automations.name, prefix) }))?.id
    if (cleanupId) {
      await db.delete(automations).where(eq(automations.id, cleanupId))
      await db.delete(auditLog).where(eq(auditLog.entityId, cleanupId))
    }
    await db.delete(staffNotifications).where(eq(staffNotifications.title, prefix))
    if (memberId) await db.delete(members).where(eq(members.id, memberId))
    await db
      .delete(automationEvents)
      .where(sql`${automationEvents.facts}->>'member.displayName'=${prefix}`)
    await pool.end()
  })
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
