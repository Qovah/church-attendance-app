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
const BATCH_SIZE = 500
function chunks<T>(items: T[], size = BATCH_SIZE): T[][] {
  const result: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size))
  }
  return result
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
  const existing = new Map(
    (await tx.select().from(automationEffects).where(eq(automationEffects.nodeRunId, step.id))).map(
      (effect) => [effect.recipientKey, effect],
    ),
  )
  let remaining = graph.policies.dailyCap - (used[0]?.n ?? 0)
  const handsets = new Set<string>()
  const skippedKeys = new Set<string>()
  const skippedRows: Array<typeof automationEffects.$inferInsert> = []
  const activeItems: Array<{ key: string; target: (typeof targets)[number] }> = []
  let deferred = false
  for (const target of targets) {
    const key = node.kind === 'sms' ? target.phone : target.userId
    if (!key) {
      const skippedKey = `unreachable:${target.key}`
      if (!existing.has(skippedKey) && !skippedKeys.has(skippedKey)) {
        skippedKeys.add(skippedKey)
        skippedRows.push({
          nodeRunId: step.id,
          recipientKey: skippedKey,
          status: 'skipped',
          error: node.kind === 'sms' ? 'No phone number.' : 'No staff account.',
        })
      }
      continue
    }
    if (handsets.has(key)) continue
    handsets.add(key)
    const previous = existing.get(key)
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
      deferred = true
      break
    }
    remaining--
    activeItems.push({ key, target })
  }

  for (const chunk of chunks(skippedRows)) {
    await tx.insert(automationEffects).values(chunk).onConflictDoNothing()
  }

  if (activeItems.length) {
    const activeStatus: 'dispatching' | 'completed' =
      node.kind === 'sms' ? 'dispatching' : 'completed'
    const effectByKey = new Map<string, typeof automationEffects.$inferSelect>()
    for (const chunk of chunks(activeItems)) {
      const inserted = await tx
        .insert(automationEffects)
        .values(
          chunk.map((item) => ({
            nodeRunId: step.id,
            recipientKey: item.key,
            status: activeStatus,
          })),
        )
        .returning()
      for (const effect of inserted) {
        effectByKey.set(effect.recipientKey, effect)
      }
    }

    if (node.kind === 'sms') {
      const renderedMessage = render(node.message, facts)
      for (const item of activeItems) {
        const effect = effectByKey.get(item.key)
        if (!effect) continue
        sends.push({
          effectId: effect.id,
          nodeId: step.id,
          phone: item.key,
          first: item.target.first,
          last: item.target.last,
          message: renderTemplate(renderedMessage, {
            phoneE164: item.key,
            firstname: item.target.first,
            lastname: item.target.last,
          }),
        })
      }
    } else if (node.kind === 'task') {
      const title = render(node.title, facts)
      const description = render(node.description, facts)
      const dueAt = new Date(now.getTime() + node.dueInMinutes * 60000)
      const taskRows: Array<typeof followUpTasks.$inferInsert> = []
      for (const item of activeItems) {
        const effect = effectByKey.get(item.key)
        if (!effect || !item.target.userId) continue
        taskRows.push({
          effectKey: effect.id,
          memberId: run.memberId,
          assigneeUserId: item.target.userId,
          title,
          description,
          dueAt,
          createdBy: a.createdBy,
        })
      }
      for (const chunk of chunks(taskRows)) {
        await tx.insert(followUpTasks).values(chunk).onConflictDoNothing()
      }
    } else {
      const title = render(node.title, facts)
      const body = render(node.message, facts)
      const notificationRows: Array<typeof staffNotifications.$inferInsert> = []
      for (const item of activeItems) {
        const effect = effectByKey.get(item.key)
        if (!effect || !item.target.userId) continue
        notificationRows.push({
          effectKey: effect.id,
          userId: item.target.userId,
          memberId: run.memberId,
          title,
          body,
        })
      }
      for (const chunk of chunks(notificationRows)) {
        await tx.insert(staffNotifications).values(chunk).onConflictDoNothing()
      }
    }
  }

  if (deferred) {
    await tx
      .update(automationNodeRuns)
      .set({
        dueAt: new Date(
          `${new Date(now.getTime() + 86400000).toISOString().slice(0, 10)}T00:00:00Z`,
        ),
        result: 'Daily cap reached; remaining recipients deferred.',
      })
      .where(eq(automationNodeRuns.id, step.id))
  }

  return { sends, deferred }
}
