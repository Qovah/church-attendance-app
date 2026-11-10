/** Server-only manual enrollment. The existing processor executes these durable node runs. */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '@/db'
import {
  automations,
  automationVersions,
  automationRuns,
  automationNodeRuns,
  automationManualRequests,
  auditLog,
  user,
} from '@/db/schema'
import { activeOn, conditionMatches } from '@/lib/automations/rules'
import { workflowGraphSchema, type Facts } from '@/lib/automations/types'
import { can, type PermissionSet } from '@/lib/permission-catalog'
import { rosterFacts } from './automation-context'
import { requiredWorkflowPermissions } from './automation-permissions'
import { resolveAccess } from './role-resolution'

export async function queueManualAutomation(input: {
  id: string
  requestId: string
  actorUserId: string
  permissions: PermissionSet
}) {
  return db.transaction(async (tx) => {
    const [workflow] = await tx
      .select()
      .from(automations)
      .where(eq(automations.id, input.id))
      .for('update')
    if (!workflow) throw new Error('Workflow not found.')
    const graph = workflowGraphSchema.parse(workflow.graph)
    if (graph.trigger.kind !== 'manual')
      throw new Error('This workflow does not use a manual trigger.')
    for (const permission of requiredWorkflowPermissions(graph)) {
      if (!can(input.permissions, permission))
        throw new Error(`This workflow requires ${permission}.`)
    }
    const existingRequest = await tx.query.automationManualRequests.findFirst({
      where: eq(automationManualRequests.id, input.requestId),
    })
    if (existingRequest) {
      if (
        existingRequest.automationId !== input.id ||
        existingRequest.requestedBy !== input.actorUserId
      )
        throw new Error('That start request belongs to a different workflow or user.')
      return {
        requestId: existingRequest.id,
        matched: existingRequest.matchedCount,
        started: existingRequest.startedCount,
        replayed: true,
      }
    }
    if (workflow.status !== 'active')
      throw new Error('Publish this workflow before running it manually.')
    const version = await tx.query.automationVersions.findFirst({
      where: and(
        eq(automationVersions.automationId, workflow.id),
        eq(automationVersions.version, workflow.version),
      ),
    })
    if (!version) throw new Error('Publish this workflow revision before running it.')
    if (!activeOn(graph.policies, new Date()))
      throw new Error('This workflow is outside its allowed dates or weekdays.')
    const publisher = workflow.createdBy
      ? await tx.query.user.findFirst({ where: eq(user.id, workflow.createdBy) })
      : null
    const access = publisher && !publisher.banned ? await resolveAccess(publisher.id) : null
    if (!access || requiredWorkflowPermissions(graph).some((p) => !access.permissions.has(p)))
      throw new Error(
        'The workflow publisher no longer has its required permissions. Republish it with an authorised account.',
      )
    const roster = await rosterFacts()
    const matches = roster.filter((row) => conditionMatches(graph.trigger.condition, row.facts))
    const candidates: { memberId: string | null; facts: Facts }[] =
      graph.trigger.mode === 'audience'
        ? matches.length
          ? [
              {
                memberId: null,
                facts: { 'audience.memberIds': matches.map((row) => row.member.id) },
              },
            ]
          : []
        : matches.map((row) => ({ memberId: row.member.id, facts: row.facts }))
    // One grouped query covers the whole audience. The workflow lock serializes this with other starts.
    const history = await tx
      .select({
        memberId: automationRuns.memberId,
        running: sql<boolean>`bool_or(${automationRuns.status} = 'running')`,
      })
      .from(automationRuns)
      .where(eq(automationRuns.automationId, workflow.id))
      .groupBy(automationRuns.memberId)
    const previous = new Map(history.map((row) => [row.memberId, row.running]))
    const eligible = candidates.filter((row) =>
      graph.policies.reentry === 'never'
        ? !previous.has(row.memberId)
        : graph.policies.reentry === 'after_end'
          ? !previous.get(row.memberId)
          : true,
    )
    if (graph.policies.reentry === 'restart' && eligible.length) {
      const memberIds = eligible.flatMap((row) => (row.memberId ? [row.memberId] : []))
      await tx
        .update(automationRuns)
        .set({
          status: 'canceled',
          error: 'Restarted by a manual trigger.',
          finishedAt: new Date(),
        })
        .where(
          and(
            eq(automationRuns.automationId, workflow.id),
            eq(automationRuns.status, 'running'),
            graph.trigger.mode === 'audience'
              ? isNull(automationRuns.memberId)
              : inArray(automationRuns.memberId, memberIds),
          ),
        )
    }
    const runs = eligible.length
      ? await tx
          .insert(automationRuns)
          .values(
            eligible.map((row) => ({
              automationId: workflow.id,
              version: workflow.version,
              memberId: row.memberId,
              occurrenceKey: `manual:${input.requestId}:${row.memberId ?? 'audience'}`,
              facts: { ...row.facts, 'workflow.ancestry': [workflow.id] },
            })),
          )
          .onConflictDoNothing()
          .returning()
      : []
    const entry = graph.nodes.find((node) => node.kind === 'entry')
    if (!entry) throw new Error('This workflow has no Start block.')
    if (runs.length)
      await tx
        .insert(automationNodeRuns)
        .values(
          runs.map((run) => ({
            runId: run.id,
            nodeId: entry.id,
            path: 'entry',
            initialFacts: run.facts,
          })),
        )
        .onConflictDoNothing()
    await tx.insert(automationManualRequests).values({
      id: input.requestId,
      automationId: workflow.id,
      version: workflow.version,
      requestedBy: input.actorUserId,
      mode: graph.trigger.mode,
      matchedCount: matches.length,
      startedCount: runs.length,
    })
    await tx.insert(auditLog).values({
      actorUserId: input.actorUserId,
      action: 'automation.manual_started',
      entityType: 'automation',
      entityId: workflow.id,
      after: {
        requestId: input.requestId,
        version: workflow.version,
        mode: graph.trigger.mode,
        matched: matches.length,
        started: runs.length,
      },
    })
    return {
      requestId: input.requestId,
      matched: matches.length,
      started: runs.length,
      replayed: false,
    }
  })
}
