import { and, eq, gte, sql } from 'drizzle-orm'
import {
  automationEffects,
  automationNodeRuns,
  automationRuns,
  followUpTasks,
  staffNotifications,
} from '@/db/schema'
import type { automations, automationVersions } from '@/db/schema'
import type { Facts, WorkflowNode } from '@/lib/automations/types'
import { formatFact } from '@/lib/automations/rules'
import { renderTemplate } from '@/lib/sms'
import { recipients } from './automation-context'
import type { AutomationTransaction } from './automation-context'
export type PreparedSms = {
  effectId: string
  nodeId: string
  phone: string
  first: string
  last: string
  message: string
}
function render(message: string, facts: Facts): string {
  return message.replace(/\{([\w.]+)\}/g, (whole, key: string) =>
    key === 'firstname' || key === 'lastname' ? whole : formatFact(facts[key]),
  )
}
/** Runs inside the caller's workflow/run lock. Effects and internal actions commit together. */
export async function prepareRecipientActions({
  tx,
  a,
  run,
  step,
  node,
  facts,
  version,
  now,
}: {
  tx: AutomationTransaction
  a: typeof automations.$inferSelect
  run: typeof automationRuns.$inferSelect
  step: typeof automationNodeRuns.$inferSelect
  node: Extract<WorkflowNode, { kind: 'sms' | 'task' | 'notify' }>
  facts: Facts
  version: typeof automationVersions.$inferSelect
  now: Date
}) {
  const graph = version.graph
  const sends: PreparedSms[] = []
  const targets = await recipients(node.recipients, run.memberId, version.snapshots, run.facts)
  if (!targets.length) throw new Error('No eligible recipients resolved for this action.')
  const used = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(automationEffects)
    .innerJoin(automationNodeRuns, eq(automationNodeRuns.id, automationEffects.nodeRunId))
    .innerJoin(automationRuns, eq(automationRuns.id, automationNodeRuns.runId))
    .where(
      and(
        eq(automationRuns.automationId, a.id),
        gte(automationEffects.createdAt, new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`)),
      ),
    )
  let remaining = graph.policies.dailyCap - (used[0]?.n ?? 0)
  const handsets = new Set<string>()
  for (const target of targets) {
    const key = node.kind === 'sms' ? target.phone : target.userId
    if (!key) {
      await tx
        .insert(automationEffects)
        .values({
          nodeRunId: step.id,
          recipientKey: `unreachable:${target.key}`,
          status: 'skipped',
          error: node.kind === 'sms' ? 'No phone number.' : 'No staff account.',
        })
        .onConflictDoNothing()
      continue
    }
    if (handsets.has(key)) continue
    handsets.add(key)
    const previous = await tx.query.automationEffects.findFirst({
      where: and(eq(automationEffects.nodeRunId, step.id), eq(automationEffects.recipientKey, key)),
    })
    if (previous) {
      if (
        previous.status === 'dispatching' ||
        previous.status === 'unknown' ||
        previous.status === 'failed'
      )
        throw new Error(
          'A previous dispatch has an unresolved or failed outcome; manual investigation required.',
        )
      continue
    }
    if (remaining <= 0) {
      await tx
        .update(automationNodeRuns)
        .set({
          dueAt: new Date(
            `${new Date(now.getTime() + 86400000).toISOString().slice(0, 10)}T00:00:00Z`,
          ),
          result: 'Daily cap reached; remaining recipients deferred.',
        })
        .where(eq(automationNodeRuns.id, step.id))
      return { sends, deferred: true }
    }
    remaining--
    const [effect] = await tx
      .insert(automationEffects)
      .values({
        nodeRunId: step.id,
        recipientKey: key,
        status: node.kind === 'sms' ? 'dispatching' : 'completed',
      })
      .returning()
    if (!effect) continue
    if (node.kind === 'sms')
      sends.push({
        effectId: effect.id,
        nodeId: step.id,
        phone: key,
        first: target.first,
        last: target.last,
        message: renderTemplate(render(node.message, facts), {
          phoneE164: key,
          firstname: target.first,
          lastname: target.last,
        }),
      })
    if (node.kind === 'task' && target.userId)
      await tx
        .insert(followUpTasks)
        .values({
          effectKey: effect.id,
          memberId: run.memberId,
          assigneeUserId: target.userId,
          title: render(node.title, facts),
          description: render(node.description, facts),
          dueAt: new Date(now.getTime() + node.dueInMinutes * 60000),
          createdBy: a.createdBy,
        })
        .onConflictDoNothing()
    if (node.kind === 'notify' && target.userId)
      await tx
        .insert(staffNotifications)
        .values({
          effectKey: effect.id,
          userId: target.userId,
          memberId: run.memberId,
          title: render(node.title, facts),
          body: render(node.message, facts),
        })
        .onConflictDoNothing()
  }

  return { sends, deferred: false }
}
