import { prepareRecipientActions } from './automation-actions'
import {
  DrizzleQueryError,
  and,
  asc,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm'
import { db } from '@/db'
import {
  automations,
  automationVersions,
  automationRuns,
  automationNodeRuns,
  automationEffects,
  automationEvents,
  automationEventReceipts,
  automationEnrollments,
  members,
  groups,
  groupMembers,
  followUpTasks,
  user,
} from '@/db/schema'
import type { Facts, WorkflowGraph, Port } from '@/lib/automations/types'
import {
  conditionMatches,
  activeOn,
  nextWindowAt,
  sendWindowOpen,
  waitDecision,
  nextScheduleAt,
} from '@/lib/automations/rules'
import { getSmsProvider, smsProviderStatus } from '@/lib/sms'
import type { SmsProvider } from '@/lib/sms'
import { resolveAccess } from './role-resolution'
import { requiredWorkflowPermissions } from './automation-permissions'
import { rosterFacts, subjectFacts } from './automation-context'
import type { AutomationTransaction } from './automation-context'

type Run = typeof automationRuns.$inferSelect
type NodeRun = typeof automationNodeRuns.$inferSelect
const ENROLLMENT_UPSERT_BATCH_SIZE = 500
async function enqueue(
  tx: AutomationTransaction,
  run: Run,
  graph: WorkflowGraph,
  source: NodeRun,
  port: Port,
  iterations = source.iterations,
  dueAt = new Date(),
) {
  const edge = graph.edges.find((e) => e.source === source.nodeId && e.port === port)
  if (edge) {
    await tx.execute(sql`select pg_advisory_xact_lock(819725)`)
    await tx
      .insert(automationNodeRuns)
      .values({
        runId: run.id,
        nodeId: edge.target,
        path: `${source.path}/${port}`,
        iterations,
        dueAt,
        enteredAt: new Date(Math.max(Date.now(), dueAt.getTime())),
        initialFacts: run.facts,
      })
      .onConflictDoNothing()
  }
}
async function finishNode(
  tx: AutomationTransaction,
  run: Run,
  graph: WorkflowGraph,
  node: NodeRun,
  port: Port,
  result: string,
  iterations = node.iterations,
  dueAt = new Date(),
) {
  await tx
    .update(automationNodeRuns)
    .set({ status: 'completed', result })
    .where(eq(automationNodeRuns.id, node.id))
  await enqueue(tx, run, graph, node, port, iterations, dueAt)
}
async function createRun(
  tx: AutomationTransaction,
  automation: typeof automations.$inferSelect,
  key: string,
  memberId: string | null,
  facts: Facts,
) {
  const existing = await tx
    .select()
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.automationId, automation.id),
        memberId ? eq(automationRuns.memberId, memberId) : isNull(automationRuns.memberId),
      ),
    )
    .orderBy(sql`${automationRuns.status} = 'running' desc`)
    .limit(1)
  const policy = automation.graph.policies.reentry
  if (policy === 'never' && existing.length) return
  if (policy === 'after_end' && existing.some((r) => r.status === 'running')) return
  if (policy === 'restart')
    await tx
      .update(automationRuns)
      .set({ status: 'canceled', error: 'Restarted by a new trigger.', finishedAt: new Date() })
      .where(
        and(
          eq(automationRuns.automationId, automation.id),
          memberId ? eq(automationRuns.memberId, memberId) : isNull(automationRuns.memberId),
          eq(automationRuns.status, 'running'),
        ),
      )
  const [run] = await tx
    .insert(automationRuns)
    .values({
      automationId: automation.id,
      version: automation.version,
      occurrenceKey: key,
      memberId,
      facts: {
        ...facts,
        'workflow.ancestry': [
          ...(Array.isArray(facts['workflow.ancestry']) ? facts['workflow.ancestry'] : []),
          automation.id,
        ],
      },
    })
    .onConflictDoNothing()
    .returning()
  const entry = automation.graph.nodes.find((n) => n.kind === 'entry')
  if (run && entry)
    await tx
      .insert(automationNodeRuns)
      .values({ runId: run.id, nodeId: entry.id, path: 'entry', initialFacts: facts })
}
async function generateWork(now: Date) {
  const definitions = await db
    .select({ id: automations.id })
    .from(automations)
    .where(eq(automations.status, 'active'))
    .orderBy(asc(automations.updatedAt))
    .limit(200)
  if (!definitions.length) return

  const roster = await rosterFacts()
  for (const item of definitions)
    await db.transaction(async (tx) => {
      const [a] = await tx
        .select()
        .from(automations)
        .where(eq(automations.id, item.id))
        .for('update')
      if (!a || a.status !== 'active' || !activeOn(a.graph.policies, now)) return
      const access = a.createdBy ? await resolveAccess(a.createdBy) : null
      const account = a.createdBy
        ? await tx.query.user.findFirst({ where: eq(user.id, a.createdBy) })
        : null
      if (
        !account ||
        account.banned ||
        !access ||
        requiredWorkflowPermissions(a.graph).some((p) => !access.permissions.has(p))
      ) {
        await tx.update(automations).set({ status: 'paused' }).where(eq(automations.id, a.id))
        return
      }
      await tx.update(automations).set({ updatedAt: now }).where(eq(automations.id, a.id))
      const activeRuns = await tx
        .select({
          id: automationRuns.id,
          version: automationRuns.version,
          memberId: automationRuns.memberId,
          createdAt: automationRuns.createdAt,
        })
        .from(automationRuns)
        .where(and(eq(automationRuns.automationId, a.id), eq(automationRuns.status, 'running')))
        .limit(2000)
      if (activeRuns.length) {
        const distinctVersions = [...new Set(activeRuns.map((run) => run.version))]
        const versions = await tx
          .select({
            version: automationVersions.version,
            graph: automationVersions.graph,
          })
          .from(automationVersions)
          .where(
            and(
              eq(automationVersions.automationId, a.id),
              inArray(automationVersions.version, distinctVersions),
            ),
          )
        const versionByNumber = new Map(versions.map((v) => [v.version, v]))
        const runsByVersion = new Map<number, typeof activeRuns>()
        for (const currentRun of activeRuns) {
          const group = runsByVersion.get(currentRun.version)
          if (group) group.push(currentRun)
          else runsByVersion.set(currentRun.version, [currentRun])
        }
        for (const [versionNumber, versionRuns] of runsByVersion) {
          const stops = versionByNumber.get(versionNumber)?.graph.policies.stopEvents ?? []
          if (!stops.length) continue
          const nonNullRunIds: string[] = []
          const nullRunIds: string[] = []
          for (const currentRun of versionRuns) {
            if (currentRun.memberId !== null) nonNullRunIds.push(currentRun.id)
            else nullRunIds.push(currentRun.id)
          }
          const partitions = [
            {
              ids: nonNullRunIds,
              memberMatch: eq(automationEvents.memberId, automationRuns.memberId),
            },
            {
              ids: nullRunIds,
              memberMatch: isNull(automationEvents.memberId),
            },
          ]
          for (const { ids, memberMatch } of partitions) {
            if (!ids.length) continue
            await tx
              .update(automationRuns)
              .set({
                status: 'canceled',
                finishedAt: now,
                error: 'Configured stop event occurred.',
              })
              .where(
                and(
                  inArray(automationRuns.id, ids),
                  eq(automationRuns.status, 'running'),
                  exists(
                    tx
                      .select({ one: sql`1` })
                      .from(automationEvents)
                      .where(
                        and(
                          inArray(automationEvents.type, stops),
                          memberMatch,
                          gte(automationEvents.createdAt, automationRuns.createdAt),
                        ),
                      ),
                  ),
                ),
              )
          }
        }
      }
      const trigger = a.graph.trigger
      if (trigger.kind === 'event') {
        const events = await tx
          .select()
          .from(automationEvents)
          .where(
            and(
              eq(automationEvents.type, trigger.event),
              sql`not exists (select 1 from automation_event_receipts r where r.automation_id=${a.id} and r.event_id=${automationEvents.id})`,
            ),
          )
          .orderBy(asc(automationEvents.createdAt), asc(automationEvents.id))
          .limit(100)
        for (const event of events) {
          await tx
            .insert(automationEventReceipts)
            .values({ automationId: a.id, eventId: event.id })
            .onConflictDoNothing()
          const parent = event.originRunId
            ? await tx.query.automationRuns.findFirst({
                where: eq(automationRuns.id, event.originRunId),
              })
            : null
          const ancestry = parent?.facts['workflow.ancestry']
          if (Array.isArray(ancestry) && (ancestry.includes(a.id) || ancestry.length >= 16))
            continue
          const current = roster.find((r) => r.member.id === event.memberId)
          const facts: Facts = {
            ...current?.facts,
            ...event.facts,
            'event.type': event.type,
            'workflow.ancestry': Array.isArray(ancestry) ? ancestry : [],
          }
          if (conditionMatches(trigger.condition, facts))
            await createRun(tx, a, `event:${event.id}`, event.memberId, facts)
        }
        const last = events.at(-1)
        if (last)
          await tx
            .update(automations)
            .set({ eventCursor: last.createdAt, eventCursorId: last.id })
            .where(eq(automations.id, a.id))
      } else if (trigger.kind === 'schedule') {
        const due = nextScheduleAt(trigger.anchor, trigger.everyMinutes, a.nextScheduledAt ?? now)
        if (due > now) return
        const matches = roster.filter((r) => conditionMatches(trigger.condition, r.facts))
        if (trigger.mode === 'audience') {
          if (matches.length)
            await createRun(tx, a, `schedule:${due.toISOString()}`, null, {
              'audience.memberIds': matches.map((r) => r.member.id),
            })
        } else
          for (const row of matches)
            await createRun(
              tx,
              a,
              `schedule:${due.toISOString()}:${row.member.id}`,
              row.member.id,
              row.facts,
            )
        await tx
          .update(automations)
          .set({
            nextScheduledAt: nextScheduleAt(
              trigger.anchor,
              trigger.everyMinutes,
              new Date(now.getTime() + 1),
            ),
          })
          .where(eq(automations.id, a.id))
      } else if (trigger.kind === 'audience') {
        const enrolled = await tx
          .select()
          .from(automationEnrollments)
          .where(eq(automationEnrollments.automationId, a.id))
        const known = new Map(enrolled.map((e) => [e.memberId, e]))
        const pendingUpserts = new Map<string, typeof automationEnrollments.$inferInsert>()
        const pendingRuns: Array<{ memberId: string; facts: Facts }> = []
        for (const row of roster) {
          const old = known.get(row.member.id)
          const facts: Facts = {
            ...row.facts,
            'enrollment.membershipStage':
              old?.facts['member.membershipStage'] ?? row.facts['member.membershipStage'] ?? null,
          }
          const comparison =
            a.graph.policies.retainEnrollment && old
              ? {
                  ...facts,
                  'member.membershipStage':
                    old.facts['member.membershipStage'] ?? facts['member.membershipStage'] ?? null,
                }
              : facts
          const matches = conditionMatches(trigger.condition, comparison)
          const nextLastDate = row.facts['attendance.lastDate'] ?? null
          const unchanged =
            old !== undefined &&
            old.matches === matches &&
            old.facts !== null &&
            typeof old.facts === 'object' &&
            Object.hasOwn(old.facts, 'attendance.lastDate') &&
            old.facts['attendance.lastDate'] === nextLastDate
          if (!unchanged) {
            pendingUpserts.set(row.member.id, {
              automationId: a.id,
              memberId: row.member.id,
              matches,
              facts: old ? { ...old.facts, 'attendance.lastDate': nextLastDate } : row.facts,
            })
          }
          if (
            matches &&
            (!old ||
              !old.matches ||
              old.facts['attendance.lastDate'] !== row.facts['attendance.lastDate']) &&
            (old ||
              a.graph.policies.includeExisting ||
              row.member.createdAt > (a.activatedAt ?? now))
          ) {
            pendingRuns.push({ memberId: row.member.id, facts })
          }
        }
        const upsertRows = [...pendingUpserts.values()]
        for (let i = 0; i < upsertRows.length; i += ENROLLMENT_UPSERT_BATCH_SIZE) {
          const chunk = upsertRows.slice(i, i + ENROLLMENT_UPSERT_BATCH_SIZE)
          await tx
            .insert(automationEnrollments)
            .values(chunk)
            .onConflictDoUpdate({
              target: [automationEnrollments.automationId, automationEnrollments.memberId],
              set: {
                matches: sql`excluded.matches`,
                facts: sql`excluded.facts`,
              },
            })
        }
        for (const pending of pendingRuns) {
          await createRun(
            tx,
            a,
            `audience:${pending.memberId}:${now.toISOString()}`,
            pending.memberId,
            pending.facts,
          )
        }
      }
    })
}
/** Test injection is internal only; HTTP and server functions never accept a provider. */
export async function runAutomations(
  options: { now?: Date; provider?: SmsProvider; allowTestSms?: boolean } = {},
) {
  const now = options.now ?? new Date()
  if (!smsProviderStatus().dryRun || options.allowTestSms) {
    const pending = await db
      .select()
      .from(automationEffects)
      .where(
        and(
          eq(automationEffects.status, 'accepted'),
          or(
            isNull(automationEffects.reportCheckedAt),
            lte(automationEffects.reportCheckedAt, new Date(now.getTime() - 300000)),
          ),
        ),
      )
      .orderBy(asc(automationEffects.reportCheckedAt))
      .limit(25)
    for (const effect of pending) {
      if (!effect.providerId) continue
      await db
        .update(automationEffects)
        .set({ reportCheckedAt: now })
        .where(eq(automationEffects.id, effect.id))
      try {
        const report = await (options.provider ?? getSmsProvider()).report(effect.providerId)
        if (report.ok && report.summary.total === 1) {
          if (report.summary.delivered === 1)
            await db
              .update(automationEffects)
              .set({ status: 'delivered' })
              .where(eq(automationEffects.id, effect.id))
          else if (report.summary.failed === 1)
            await db
              .update(automationEffects)
              .set({ status: 'failed', error: 'Provider reports delivery failure.' })
              .where(eq(automationEffects.id, effect.id))
        }
      } catch {
        console.warn(
          JSON.stringify({
            job: 'automations',
            effectId: effect.id,
            error: 'Delivery reconciliation unavailable.',
          }),
        )
      }
    }
  }
  await generateWork(now)
  const due = await db
    .select({
      id: automationNodeRuns.id,
      runId: automationNodeRuns.runId,
      automationId: automationRuns.automationId,
    })
    .from(automationNodeRuns)
    .innerJoin(automationRuns, eq(automationRuns.id, automationNodeRuns.runId))
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(
      and(
        eq(automations.status, 'active'),
        eq(automationNodeRuns.status, 'pending'),
        eq(automationRuns.status, 'running'),
        lte(automationNodeRuns.dueAt, now),
      ),
    )
    .orderBy(asc(automationNodeRuns.dueAt))
    .limit(50)
  let advanced = 0
  let failures = 0
  for (const candidate of due) {
    const sends: Array<{
      effectId: string
      nodeId: string
      phone: string
      first: string
      last: string
      message: string
    }> = []
    try {
      await db.transaction(async (tx) => {
        const [a] = await tx
          .select()
          .from(automations)
          .where(eq(automations.id, candidate.automationId))
          .for('update')
        const [run] = await tx
          .select()
          .from(automationRuns)
          .where(eq(automationRuns.id, candidate.runId))
          .for('update')
        const [step] = await tx
          .select()
          .from(automationNodeRuns)
          .where(eq(automationNodeRuns.id, candidate.id))
          .for('update')
        if (
          !a ||
          a.status !== 'active' ||
          !run ||
          run.status !== 'running' ||
          !step ||
          step.status !== 'pending' ||
          step.dueAt > now
        )
          return
        const version = await tx.query.automationVersions.findFirst({
          where: and(
            eq(automationVersions.automationId, a.id),
            eq(automationVersions.version, run.version),
          ),
        })
        if (!version) throw new Error('Published workflow version is missing.')
        const graph = version.graph
        const live = run.memberId ? await subjectFacts(tx, run.memberId) : null
        const taskId = run.facts['task.id']
        const task =
          typeof taskId === 'string'
            ? await tx.query.followUpTasks.findFirst({ where: eq(followUpTasks.id, taskId) })
            : null
        const facts: Facts = {
          ...run.facts,
          ...live,
          ...(typeof taskId === 'string' ? { 'task.status': task?.status ?? null } : {}),
          'enrollment.membershipStage': run.facts['member.membershipStage'] ?? null,
        }
        const end = graph.policies.endDate
        const stopEvent = graph.policies.stopEvents?.length
          ? await tx.query.automationEvents.findFirst({
              where: and(
                inArray(automationEvents.type, graph.policies.stopEvents),
                run.memberId
                  ? eq(automationEvents.memberId, run.memberId)
                  : isNull(automationEvents.memberId),
                gte(automationEvents.createdAt, run.createdAt),
              ),
            })
          : null
        const shouldStop =
          !!stopEvent ||
          (end && now.toISOString().slice(0, 10) > end) ||
          (run.memberId && !live) ||
          (graph.policies.stopCondition && conditionMatches(graph.policies.stopCondition, facts)) ||
          (!graph.policies.retainEnrollment && !conditionMatches(graph.trigger.condition, facts))
        if (shouldStop) {
          await tx
            .update(automationRuns)
            .set({
              status: 'canceled',
              finishedAt: now,
              error: 'Stop condition, eligibility, or end date reached.',
            })
            .where(eq(automationRuns.id, run.id))
          return
        }
        if (!activeOn(graph.policies, now)) return
        const access = a.createdBy ? await resolveAccess(a.createdBy) : null
        const account = a.createdBy
          ? await tx.query.user.findFirst({ where: eq(user.id, a.createdBy) })
          : null
        if (
          !access ||
          !account ||
          account.banned ||
          requiredWorkflowPermissions(graph).some((p) => !access.permissions.has(p))
        ) {
          await tx.update(automations).set({ status: 'paused' }).where(eq(automations.id, a.id))
          return
        }
        const node = graph.nodes.find((n) => n.id === step.nodeId)
        if (!node) throw new Error('Execution references a missing node.')
        const steps = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(automationNodeRuns)
          .where(eq(automationNodeRuns.runId, run.id))
        if ((steps[0]?.n ?? 0) > 5000) throw new Error('Execution reached its 5,000-step limit.')
        await tx.execute(sql`select set_config('automation.origin_run', ${run.id}, true)`)
        if (node.kind === 'end') {
          await tx
            .update(automationNodeRuns)
            .set({ status: 'completed', result: 'Completed.' })
            .where(eq(automationNodeRuns.id, step.id))
          await tx
            .update(automationRuns)
            .set({ status: 'completed', finishedAt: now })
            .where(eq(automationRuns.id, run.id))
          advanced++
          return
        }
        if (node.kind === 'entry' || node.kind === 'condition') {
          const port =
            node.kind === 'condition'
              ? conditionMatches(node.condition, facts)
                ? 'yes'
                : 'no'
              : 'next'
          await finishNode(tx, run, graph, step, port, `Follow ${port}.`)
          advanced++
          return
        }
        if (node.kind === 'wait') {
          const event =
            node.mode === 'event'
              ? await tx.query.automationEvents.findFirst({
                  where: and(
                    eq(automationEvents.type, node.event),
                    run.memberId ? eq(automationEvents.memberId, run.memberId) : sql`true`,
                    gte(automationEvents.createdAt, step.enteredAt),
                    lte(automationEvents.createdAt, now),
                  ),
                })
              : null
          const decision = waitDecision(node, {
            now,
            enteredAt: step.enteredAt,
            facts,
            initialFacts: step.initialFacts,
            eventOccurred: !!event,
            state: step.waitState,
          })
          if (decision.status === 'wait')
            await tx
              .update(automationNodeRuns)
              .set({
                dueAt: new Date(
                  Math.min(decision.dueAt?.getTime() ?? Infinity, now.getTime() + 60000),
                ),
                waitState: decision.state,
                result: 'Waiting.',
              })
              .where(eq(automationNodeRuns.id, step.id))
          else {
            await finishNode(
              tx,
              run,
              graph,
              step,
              decision.status === 'ready' ? 'next' : 'timeout',
              decision.status,
            )
            advanced++
          }
          return
        }
        if (node.kind === 'repeat') {
          const count = step.iterations[node.id] ?? 0
          const done =
            count >= node.maxIterations || (node.until && conditionMatches(node.until, facts))
          await finishNode(
            tx,
            run,
            graph,
            step,
            done ? 'done' : 'repeat',
            done ? 'Repeat complete.' : `Iteration ${count + 1}.`,
            { ...step.iterations, [node.id]: count + 1 },
            new Date(now.getTime() + (done ? 0 : node.everyMinutes * 60000)),
          )
          advanced++
          return
        }
        if (node.kind === 'sms' && !sendWindowOpen(graph.policies, now)) {
          const next = nextWindowAt(graph.policies, now)
          if (next)
            await tx
              .update(automationNodeRuns)
              .set({ dueAt: next, result: 'Outside sending hours.' })
              .where(eq(automationNodeRuns.id, step.id))
          return
        }
        if (node.kind === 'sms' && smsProviderStatus().dryRun && !options.allowTestSms) {
          await tx
            .update(automationNodeRuns)
            .set({
              dueAt: new Date(now.getTime() + 60000),
              result: 'SMS unavailable; awaiting configured provider.',
            })
            .where(eq(automationNodeRuns.id, step.id))
          return
        }
        if (node.kind === 'update_member' || node.kind === 'ministry') {
          if (!run.memberId)
            throw new Error('This action needs a member subject; use a per-member trigger.')
          if (node.kind === 'update_member') {
            await tx
              .update(members)
              .set({ [node.field]: node.value, updatedAt: now })
              .where(eq(members.id, run.memberId))
          } else {
            const group = await tx.query.groups.findFirst({
              where: and(
                eq(groups.id, node.groupId),
                eq(groups.type, 'ministry'),
                eq(groups.isActive, true),
              ),
            })
            if (!group) throw new Error('Selected ministry is unavailable.')
            if (node.operation === 'add')
              await tx
                .insert(groupMembers)
                .values({ groupId: node.groupId, memberId: run.memberId })
                .onConflictDoNothing()
            else
              await tx
                .delete(groupMembers)
                .where(
                  and(
                    eq(groupMembers.groupId, node.groupId),
                    eq(groupMembers.memberId, run.memberId),
                  ),
                )
          }
          await tx
            .insert(automationEffects)
            .values({ nodeRunId: step.id, recipientKey: run.memberId, status: 'completed' })
            .onConflictDoNothing()
          await finishNode(tx, run, graph, step, 'next', 'Member updated.')
          advanced++
          return
        }
        const prepared = await prepareRecipientActions({
          tx,
          a,
          run,
          step,
          node,
          facts,
          version,
          now,
        })
        sends.push(...prepared.sends)
        if (prepared.deferred) return
        if (sends.length) {
          await tx
            .update(automationNodeRuns)
            .set({ dueAt: new Date(now.getTime() + 600000), result: 'Dispatch started.' })
            .where(eq(automationNodeRuns.id, step.id))
        } else {
          await finishNode(tx, run, graph, step, 'next', 'Action completed.')
          advanced++
        }
      })
      for (const send of sends) {
        try {
          const provider = options.provider ?? getSmsProvider()
          let timeout: ReturnType<typeof setTimeout> | undefined
          const request = provider.send({
            recipients: [{ phoneE164: send.phone, firstname: send.first, lastname: send.last }],
            message: send.message,
          })
          const result = await Promise.race([
            request,
            new Promise<never>((_, reject) => {
              timeout = setTimeout(() => reject(new Error('Provider timeout')), 15000)
            }),
          ]).finally(() => {
            if (timeout) clearTimeout(timeout)
          })
          await db
            .update(automationEffects)
            .set(
              result.ok
                ? { status: 'accepted', providerId: result.providerCampaignId }
                : {
                    status:
                      result.status && result.status >= 400 && result.status < 500
                        ? 'failed'
                        : 'unknown',
                    error: result.error,
                  },
            )
            .where(eq(automationEffects.id, send.effectId))
        } catch {
          await db
            .update(automationEffects)
            .set({
              status: 'unknown',
              error: 'Provider outcome unknown. Do not resend automatically.',
            })
            .where(eq(automationEffects.id, send.effectId))
        }
      }
      if (sends.length)
        await db.transaction(async (tx) => {
          const [run] = await tx
            .select()
            .from(automationRuns)
            .where(eq(automationRuns.id, candidate.runId))
            .for('update')
          const [step] = await tx
            .select()
            .from(automationNodeRuns)
            .where(eq(automationNodeRuns.id, candidate.id))
            .for('update')
          if (!run || !step || run.status !== 'running') return
          const unresolved = await tx.query.automationEffects.findFirst({
            where: and(
              eq(automationEffects.nodeRunId, step.id),
              inArray(automationEffects.status, ['failed', 'unknown', 'dispatching']),
            ),
          })
          if (unresolved) {
            await tx
              .update(automationNodeRuns)
              .set({ status: 'failed', result: 'Dispatch failed or outcome unknown.' })
              .where(eq(automationNodeRuns.id, step.id))
            await tx
              .update(automationRuns)
              .set({
                status: 'failed',
                error: 'SMS failed or outcome unknown.',
                finishedAt: new Date(),
              })
              .where(eq(automationRuns.id, run.id))
            return
          }
          if (step.result === 'Daily cap reached; remaining recipients deferred.') return
          const version = await tx.query.automationVersions.findFirst({
            where: and(
              eq(automationVersions.automationId, run.automationId),
              eq(automationVersions.version, run.version),
            ),
          })
          if (version)
            await finishNode(tx, run, version.graph, step, 'next', 'SMS accepted by provider.')
        })
    } catch (error) {
      failures++
      const message =
        error instanceof DrizzleQueryError
          ? 'The workflow could not save an action. Investigate using the execution ID.'
          : error instanceof Error
            ? error.message
            : 'Workflow step failed.'
      await db
        .update(automationEffects)
        .set({
          status: 'unknown',
          error: 'Dispatch outcome unknown; investigate before any resend.',
        })
        .where(
          and(
            eq(automationEffects.nodeRunId, candidate.id),
            eq(automationEffects.status, 'dispatching'),
          ),
        )
      console.error(
        JSON.stringify({
          job: 'automations',
          nodeRunId: candidate.id,
          runId: candidate.runId,
          error: message,
        }),
      )
      await db
        .update(automationNodeRuns)
        .set({ status: 'failed', result: message })
        .where(eq(automationNodeRuns.id, candidate.id))
      await db
        .update(automationRuns)
        .set({ status: 'failed', error: message, finishedAt: new Date() })
        .where(eq(automationRuns.id, candidate.runId))
    }
  }
  console.info(
    JSON.stringify({
      job: 'automations',
      runId: crypto.randomUUID(),
      checked: due.length,
      advanced,
      failures,
      at: now.toISOString(),
    }),
  )
  return { checked: due.length, advanced, failures }
}
