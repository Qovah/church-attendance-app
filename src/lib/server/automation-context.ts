import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '@/db'
import {
  attendance,
  groupMembers,
  groups,
  members,
  services,
  user,
  savedSegments,
} from '@/db/schema'
import type { Facts, Recipient } from '@/lib/automations/types'
import { NO_PERMISSIONS } from '@/lib/permission-catalog'
import { watchlistData } from './absence'
import { resolveSegment, segmentDefinitionSchema } from './segment-engine'

export type AutomationTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
export async function missedCountByMember(): Promise<Map<string, number>> {
  const missing = await watchlistData(NO_PERMISSIONS, { threshold: 1 })
  return new Map(missing.rows.map((r) => [r.id, r.missedCount]))
}
export async function rosterFacts() {
  const [roster, ministries, missed, lastSeen] = await Promise.all([
    db
      .select()
      .from(members)
      .where(and(isNull(members.mergedIntoId), eq(members.status, 'active'))),
    db.select().from(groupMembers),
    missedCountByMember(),
    db
      .select({ memberId: attendance.memberId, date: sql<string>`max(${services.serviceDate})` })
      .from(attendance)
      .innerJoin(services, eq(services.id, attendance.serviceId))
      .groupBy(attendance.memberId),
  ])
  const seen = new Map(lastSeen.map((r) => [r.memberId, r.date]))
  return roster.map((m) => {
    const last = seen.get(m.id) ?? m.joinedAt ?? m.createdAt.toISOString().slice(0, 10)
    const facts: Facts = {
      'member.id': m.id,
      'member.displayName': m.displayName,
      'member.membershipStage': m.membershipStage,
      'member.status': m.status,
      'member.gender': m.gender,
      'member.maritalStatus': m.maritalStatus,
      'member.primaryCellId': m.primaryCellId,
      'member.birthMonth': m.birthMonth,
      'member.ministryIds': ministries.filter((g) => g.memberId === m.id).map((g) => g.groupId),
      missedCount: missed.get(m.id) ?? 0,
      daysSinceAttendance: Math.max(0, Math.floor((Date.now() - Date.parse(last)) / 86400000)),
      'attendance.lastDate': last,
    }
    return { member: m, facts }
  })
}
export type AudienceSnapshots = Record<string, unknown>
export async function captureAudienceSnapshots(graph: {
  nodes: Array<{ kind: string; recipients?: Recipient }>
}): Promise<AudienceSnapshots> {
  const snapshots: AudienceSnapshots = {}
  for (const node of graph.nodes)
    if (node.recipients?.kind === 'segment') {
      const id = node.recipients.segmentId
      const row = await db.query.savedSegments.findFirst({ where: eq(savedSegments.id, id) })
      if (!row) throw new Error('A selected saved audience no longer exists.')
      snapshots[id] = segmentDefinitionSchema.parse(row.definition)
    }
  return snapshots
}
export async function recipients(
  selector: Recipient,
  memberId: string | null,
  snapshots: AudienceSnapshots = {},
  facts: Facts = {},
) {
  let memberIds: string[] = []
  let userIds: string[] = []
  if (selector.kind === 'subject' && memberId) memberIds = [memberId]
  if (selector.kind === 'audience') {
    const ids = facts['audience.memberIds']
    memberIds = Array.isArray(ids) ? ids : memberId ? [memberId] : []
  }
  if (selector.kind === 'members') memberIds = selector.memberIds
  if (selector.kind === 'staff') userIds = selector.userIds
  if (selector.kind === 'segment') {
    const definition = segmentDefinitionSchema.parse(snapshots[selector.segmentId])
    const resolved = await resolveSegment(definition)
    memberIds = resolved.recipients.map((r) => r.memberId)
  }
  if (
    (selector.kind === 'cell_leader' || selector.kind === 'ministry_leader') &&
    (memberId || (selector.kind === 'ministry_leader' && selector.groupId))
  ) {
    const m = memberId
      ? await db.query.members.findFirst({ where: eq(members.id, memberId) })
      : null
    if (selector.kind === 'cell_leader' && m?.primaryCellId) {
      const g = await db.query.groups.findFirst({
        where: and(eq(groups.id, m.primaryCellId), eq(groups.isActive, true)),
      })
      if (g?.leaderMemberId) memberIds.push(g.leaderMemberId)
    }
    if (selector.kind === 'ministry_leader') {
      const memberships = await db
        .select({ groupId: groupMembers.groupId })
        .from(groupMembers)
        .where(memberId ? eq(groupMembers.memberId, memberId) : sql`false`)
      const ids = selector.groupId ? [selector.groupId] : memberships.map((g) => g.groupId)
      if (ids.length)
        memberIds = (
          await db
            .select({ id: groups.leaderMemberId })
            .from(groups)
            .where(
              and(inArray(groups.id, ids), eq(groups.type, 'ministry'), eq(groups.isActive, true)),
            )
        ).flatMap((g) => (g.id ? [g.id] : []))
    }
  }
  const selected = memberIds.length
    ? await db
        .select()
        .from(members)
        .where(
          and(
            inArray(members.id, memberIds),
            eq(members.status, 'active'),
            isNull(members.mergedIntoId),
          ),
        )
    : []
  const staff = userIds.length
    ? await db
        .select()
        .from(user)
        .where(and(inArray(user.id, userIds), eq(user.banned, false)))
    : []
  const accountIds = selected.flatMap((m) => (m.userId ? [m.userId] : []))
  const activeAccounts = accountIds.length
    ? new Set(
        (
          await db
            .select({ id: user.id })
            .from(user)
            .where(and(inArray(user.id, accountIds), eq(user.banned, false)))
        ).map((u) => u.id),
      )
    : new Set<string>()
  return [
    ...selected.map((m) => ({
      key: m.id,
      memberId: m.id,
      userId: m.userId && activeAccounts.has(m.userId) ? m.userId : null,
      phone: m.phoneE164,
      first: m.givenName ?? m.displayName.split(' ')[0] ?? '',
      last: m.familyName ?? '',
    })),
    ...staff.map((u) => ({
      key: u.id,
      memberId: null,
      userId: u.id,
      phone: u.phoneNumber,
      first: u.name.split(' ')[0] ?? '',
      last: '',
    })),
  ]
}

export async function subjectFacts(
  tx: AutomationTransaction,
  memberId: string,
  missedByMember?: ReadonlyMap<string, number>,
): Promise<Facts | null> {
  const [m] = await tx.select().from(members).where(eq(members.id, memberId)).for('update')
  if (!m || m.mergedIntoId || m.status === 'deceased') return null
  const isActiveUnmerged = m.status === 'active' && m.mergedIntoId === null
  const [ministries, last, missedCount] = await Promise.all([
    tx.select().from(groupMembers).where(eq(groupMembers.memberId, memberId)),
    tx
      .select({ date: sql<string>`max(${services.serviceDate})` })
      .from(attendance)
      .innerJoin(services, eq(services.id, attendance.serviceId))
      .where(eq(attendance.memberId, memberId)),
    !isActiveUnmerged
      ? Promise.resolve(0)
      : missedByMember !== undefined
        ? Promise.resolve(missedByMember.get(m.id) ?? 0)
        : watchlistData(NO_PERMISSIONS, { threshold: 1 }).then(
            (missing) => missing.rows.find((r) => r.id === m.id)?.missedCount ?? 0,
          ),
  ])
  const date = last[0]?.date ?? m.joinedAt ?? m.createdAt.toISOString().slice(0, 10)
  return {
    'member.id': m.id,
    'member.displayName': m.displayName,
    'member.membershipStage': m.membershipStage,
    'member.status': m.status,
    'member.gender': m.gender,
    'member.maritalStatus': m.maritalStatus,
    'member.primaryCellId': m.primaryCellId,
    'member.birthMonth': m.birthMonth,
    'member.ministryIds': ministries.map((g) => g.groupId),
    missedCount,
    daysSinceAttendance: Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 86400000)),
    'attendance.lastDate': date,
  }
}
