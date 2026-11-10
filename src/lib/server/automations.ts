import { createServerFn } from '@tanstack/react-start'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import {
  automations,
  automationVersions,
  automationRuns,
  automationNodeRuns,
  auditLog,
  groups,
  members,
  savedSegments,
  user,
} from '@/db/schema'
import { workflowGraphSchema } from '@/lib/automations/types'
import { validateGraph } from '@/lib/automations/validation'
import { conditionMatches, simulateGraph } from '@/lib/automations/rules'
import { requirePermission } from './middleware'
import { captureAudienceSnapshots, rosterFacts } from './automation-context'
import { requiredWorkflowPermissions } from './automation-permissions'
import { can } from '@/lib/permission-catalog'
import { estimateUnits } from '@/lib/sms/types'
import { recipients } from './automation-context'
const identity = z.object({ id: z.string().uuid() })
export const fetchAutomations = createServerFn({ method: 'GET' })
  .middleware([requirePermission('automations.read')])
  .handler(async () => {
    const rows = await db
      .select({
        id: automations.id,
        name: automations.name,
        status: automations.status,
        version: automations.version,
        updatedAt: automations.updatedAt,
      })
      .from(automations)
      .orderBy(desc(automations.updatedAt))
      .limit(200)
    return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }))
  })
export const fetchAutomation = createServerFn({ method: 'GET' })
  .middleware([requirePermission('automations.read')])
  .validator((input: unknown) => identity.parse(input))
  .handler(async ({ data, context }) => {
    const row = await db.query.automations.findFirst({ where: eq(automations.id, data.id) })
    if (!row) throw new Error('Workflow not found.')
    const runs = await db
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, data.id))
      .orderBy(desc(automationRuns.createdAt))
      .limit(50)
    const nodes = runs.length
      ? await db
          .select()
          .from(automationNodeRuns)
          .where(
            inArray(
              automationNodeRuns.runId,
              runs.map((r) => r.id),
            ),
          )
          .orderBy(desc(automationNodeRuns.enteredAt))
          .limit(300)
      : []
    return {
      ...row,
      canRunManually: requiredWorkflowPermissions(row.graph).every((p) =>
        context.permissions.has(p),
      ),
      updatedAt: row.updatedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      runs: runs.map((r) => ({
        id: r.id,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
        subjectLabel: r.memberId ?? 'Audience',
        error: r.error,
      })),
      nodeRuns: nodes.map((n) => ({
        ...n,
        dueAt: n.dueAt.toISOString(),
        enteredAt: n.enteredAt.toISOString(),
      })),
    }
  })
export const saveAutomation = createServerFn({ method: 'POST' })
  .middleware([requirePermission('automations.create')])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().uuid().optional(),
        name: z.string().trim().min(1).max(120),
        graph: workflowGraphSchema,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    if (data.id && !can(context.permissions, 'automations.update'))
      throw new Error('Editing requires workflow update permission.')
    return db.transaction(async (tx) => {
      if (data.id) {
        const [old] = await tx
          .select()
          .from(automations)
          .where(eq(automations.id, data.id))
          .for('update')
        if (!old) throw new Error('Workflow not found.')
        if (old.status === 'active')
          throw new Error(
            'Pause the workflow before editing. Existing runs stay pinned to their published version.',
          )
        await tx
          .update(automations)
          .set({
            name: data.name,
            graph: data.graph,
            version: old.version + 1,
            updatedAt: new Date(),
          })
          .where(eq(automations.id, data.id))
        await tx.insert(auditLog).values({
          actorUserId: context.user.id,
          action: 'automation.updated',
          entityType: 'automation',
          entityId: data.id,
        })
        return { id: data.id }
      }
      const [row] = await tx
        .insert(automations)
        .values({ name: data.name, graph: data.graph, createdBy: context.user.id })
        .returning({ id: automations.id })
      if (!row) throw new Error('Workflow could not be created.')
      await tx.insert(auditLog).values({
        actorUserId: context.user.id,
        action: 'automation.created',
        entityType: 'automation',
        entityId: row.id,
      })
      return row
    })
  })
export const setAutomationStatus = createServerFn({ method: 'POST' })
  .middleware([requirePermission('automations.update')])
  .validator((input: unknown) =>
    z
      .object({ id: z.string().uuid(), status: z.enum(['active', 'paused', 'archived']) })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(automations)
        .where(eq(automations.id, data.id))
        .for('update')
      if (!row) throw new Error('Workflow not found.')
      if (data.status === 'active') {
        if (!can(context.permissions, 'automations.publish'))
          throw new Error('Activation requires publish permission.')
        const errors = validateGraph(row.graph)
        if (errors.length) throw new Error(errors.join(' '))
        for (const p of requiredWorkflowPermissions(row.graph))
          if (!can(context.permissions, p)) throw new Error(`This workflow requires ${p}.`)
        const snapshots = await captureAudienceSnapshots(row.graph)
        const alreadyPublished = await tx.query.automationVersions.findFirst({
          where: and(
            eq(automationVersions.automationId, row.id),
            eq(automationVersions.version, row.version),
          ),
        })
        if (!alreadyPublished)
          await tx.execute(
            sql`insert into automation_event_receipts(automation_id,event_id) select ${row.id}::uuid,id from automation_events on conflict do nothing`,
          )
        await tx
          .insert(automationVersions)
          .values({ automationId: row.id, version: row.version, graph: row.graph, snapshots })
          .onConflictDoNothing()
      }
      await tx
        .update(automations)
        .set({
          status: data.status,
          updatedAt: new Date(),
          ...(data.status === 'active'
            ? {
                createdBy: context.user.id,
                activatedAt: row.activatedAt ?? new Date(),
                nextScheduledAt: row.nextScheduledAt ?? new Date(),
              }
            : {}),
        })
        .where(eq(automations.id, data.id))
      if (data.status === 'archived')
        await tx
          .update(automationRuns)
          .set({ status: 'canceled', finishedAt: new Date(), error: 'Workflow archived.' })
          .where(
            and(eq(automationRuns.automationId, data.id), eq(automationRuns.status, 'running')),
          )
      await tx.insert(auditLog).values({
        actorUserId: context.user.id,
        action: `automation.${data.status}`,
        entityType: 'automation',
        entityId: data.id,
      })
      return { ok: true }
    })
  })
export const cancelAutomationRun = createServerFn({ method: 'POST' })
  .middleware([requirePermission('automations.update')])
  .validator((input: unknown) => identity.parse(input))
  .handler(async ({ data, context }) => {
    await db.transaction(async (tx) => {
      const [run] = await tx
        .select()
        .from(automationRuns)
        .where(eq(automationRuns.id, data.id))
        .for('update')
      if (!run) throw new Error('Execution not found.')
      await tx
        .update(automationRuns)
        .set({ status: 'canceled', finishedAt: new Date(), error: 'Canceled by staff.' })
        .where(eq(automationRuns.id, data.id))
      await tx
        .update(automationNodeRuns)
        .set({ status: 'canceled', result: 'Canceled by staff.' })
        .where(and(eq(automationNodeRuns.runId, data.id), eq(automationNodeRuns.status, 'pending')))
      await tx.insert(auditLog).values({
        actorUserId: context.user.id,
        action: 'automation.run_canceled',
        entityType: 'automation_run',
        entityId: data.id,
      })
    })
    return { ok: true }
  })
export const fetchAutomationOptions = createServerFn({ method: 'GET' })
  .middleware([requirePermission('automations.read')])
  .handler(async () => {
    const [people, staff, groupRows, segments] = await Promise.all([
      db
        .select({ id: members.id, name: members.displayName })
        .from(members)
        .orderBy(asc(members.displayName))
        .limit(2000),
      db
        .select({ id: user.id, name: user.name })
        .from(user)
        .where(eq(user.banned, false))
        .orderBy(asc(user.name))
        .limit(500),
      db
        .select({ id: groups.id, name: groups.name, type: groups.type })
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(asc(groups.name)),
      db
        .select({ id: savedSegments.id, name: savedSegments.name })
        .from(savedSegments)
        .orderBy(asc(savedSegments.name))
        .limit(500),
    ])
    return { members: people, staff, groups: groupRows, segments }
  })
export const simulateAutomation = createServerFn({ method: 'POST' })
  .middleware([requirePermission('automations.read')])
  .validator((input: unknown) =>
    z.object({ graph: workflowGraphSchema, memberId: z.string().uuid().optional() }).parse(input),
  )
  .handler(async ({ data }) => {
    const errors = validateGraph(data.graph)
    const roster = await rosterFacts()
    const selected = data.memberId
      ? roster.find((r) => r.member.id === data.memberId)
      : roster.find((r) => conditionMatches(data.graph.trigger.condition, r.facts))
    const trace = selected ? simulateGraph(data.graph, selected.facts) : []
    let minimumUnits = 0
    const snapshots = await captureAudienceSnapshots(data.graph)
    for (const step of trace) {
      const node = data.graph.nodes.find((n) => n.id === step.nodeId)
      if (node?.kind === 'sms' && step.status === 'action') {
        const targets = await recipients(node.recipients, selected?.member.id ?? null, snapshots, {
          'audience.memberIds': roster
            .filter((r) => conditionMatches(data.graph.trigger.condition, r.facts))
            .map((r) => r.member.id),
        })
        minimumUnits += estimateUnits(
          node.message,
          new Set(targets.flatMap((t) => (t.phone ? [t.phone] : []))).size,
        ).totalUnits
      }
    }
    return {
      smsEstimate: {
        minimumUnits,
        note: 'Estimate for the displayed sample path only. Future branches, personalized text, repeats, and other enrollments can change usage.',
      },
      trace,
      matches: roster.filter((r) => conditionMatches(data.graph.trigger.condition, r.facts)).length,
      errors,
    }
  })

export const runAutomationManually = createServerFn({ method: 'POST' })
  .middleware([requirePermission('automations.publish')])
  .validator((input: unknown) =>
    z.object({ id: z.string().uuid(), requestId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { queueManualAutomation } = await import('./automation-manual')
    return queueManualAutomation({
      ...data,
      actorUserId: context.user.id,
      permissions: context.permissions,
    })
  })
