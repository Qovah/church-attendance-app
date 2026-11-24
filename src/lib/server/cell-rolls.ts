/**
 * Per-cell roll completion — "I have walked my people."
 *
 * ## Why this exists at all
 *
 * Absence is derived, not stored (ARCHITECTURE.md §4.1): a member is absent if
 * the *service's* roll closed and no attendance row exists for them. That is
 * the right anchor, because most of this roster belongs to no cell and
 * anchoring absence to a cell would leave those people permanently uncounted.
 *
 * But it leaves one question unanswerable, and it is the question a pastor
 * actually asks on a Monday: a cell with zero marks — did nobody come, or did
 * nobody look? Those are opposite facts with opposite responses (visit the
 * members, or ring the leader), and until now the app could not tell them
 * apart. `group_rolls` has been in the schema since the first migration for
 * exactly this and was never written to.
 *
 * So this is a **progress and accountability marker, never a source of truth
 * for absence**. Nothing here changes who is absent. `services.rollClosedAt`
 * remains the only thing that turns blanks into absences.
 *
 * ## Who may do it
 *
 * Completing is `attendance.create` — the same permission as marking, held by
 * every seeded role, deliberately not cell-scoped. On a Sunday morning the
 * bottleneck must never be a permission (ARCHITECTURE.md §5), and a leader
 * who can mark their cell but not say they finished would be told to do half
 * a job. Withdrawing a completion is `attendance.update`, because by then the
 * grid has reported that cell as done and changing it rewrites a claim
 * somebody may already have acted on.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, eq, isNotNull, ne, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import { db } from '@/db'
import {
  attendance,
  groupRolls,
  groups,
  members,
  serviceTypes,
  services,
  user as userTable,
} from '@/db/schema'
import { can } from '@/lib/permission-catalog'
import { recordAudit } from './audit'
import { requirePermission } from './middleware'

/** The region a cell sits under, for grouping the grid. */
const cellRegion = alias(groups, 'cell_region')
const completedByUser = alias(userTable, 'completed_by_user')
const leaderMember = alias(members, 'roll_leader_member')

/** Markable matches the attendance screen: merged away or deceased, no. */
const markableMember = and(isNull(members.mergedIntoId), ne(members.status, 'deceased'))

export type CellRollRow = {
  cellId: string
  cellName: string
  isUnassignedBucket: boolean
  regionId: string | null
  regionName: string | null
  /** A member, not a login — see `groups.leaderMemberId`. */
  leaderName: string | null
  /** Markable members in the cell right now. */
  rosterSize: number
  /** How many of them are marked present for this service. */
  markedCount: number
  completedAt: string | null
  completedByName: string | null
  /** Roster size when it was completed, so an old row stays honest. */
  rosterSizeAtClose: number | null
}

export type CellRollsPayload = {
  service: {
    id: string
    date: string
    typeName: string
    closedAt: string | null
  }
  rolls: CellRollRow[]
  /** Whether this viewer may withdraw a completion, not merely add one. */
  canReopen: boolean
}

const serviceIdInput = z.object({ serviceId: z.string().uuid() })

/**
 * Every cell's progress for one service, with its region.
 *
 * Includes cells with nobody marked and cells nobody has reported — those are
 * the rows the whole feature exists to show, so filtering to "cells with
 * activity" would hide precisely the problem.
 */
export const fetchCellRolls = createServerFn({ method: 'GET' })
  .middleware([requirePermission('attendance.read')])
  .validator((data: unknown) => serviceIdInput.parse(data))
  .handler(async ({ data, context }): Promise<CellRollsPayload> => {
    const [service] = await db
      .select({
        id: services.id,
        date: services.serviceDate,
        typeName: serviceTypes.name,
        closedAt: services.rollClosedAt,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .where(eq(services.id, data.serviceId))
      .limit(1)

    if (!service) throw new Error('That service no longer exists.')

    /*
     * Roster and marked counts come from their own grouped queries rather than
     * correlated subqueries. Both would need `members` twice over, and an
     * alias interpolated into a `sql` template renders as a bare alias with no
     * table behind it (README trap 22) — which took out `/groups` once already.
     */
    const [cells, rosterCounts, markedCounts, rollRows] = await Promise.all([
      db
        .select({
          cellId: groups.id,
          cellName: groups.name,
          isUnassignedBucket: groups.isUnassignedBucket,
          regionId: groups.parentId,
          regionName: cellRegion.name,
          leaderName: leaderMember.displayName,
        })
        .from(groups)
        .leftJoin(cellRegion, eq(cellRegion.id, groups.parentId))
        .leftJoin(leaderMember, eq(leaderMember.id, groups.leaderMemberId))
        .where(and(eq(groups.type, 'cell'), eq(groups.isActive, true)))
        .orderBy(asc(cellRegion.name), asc(groups.name)),

      db
        .select({ cellId: members.primaryCellId, value: sql<number>`count(*)::int` })
        .from(members)
        .where(markableMember)
        .groupBy(members.primaryCellId),

      db
        .select({ cellId: members.primaryCellId, value: sql<number>`count(*)::int` })
        .from(attendance)
        .innerJoin(members, eq(members.id, attendance.memberId))
        .where(and(eq(attendance.serviceId, data.serviceId), markableMember))
        .groupBy(members.primaryCellId),

      db
        .select({
          groupId: groupRolls.groupId,
          completedAt: groupRolls.completedAt,
          completedByName: completedByUser.name,
          rosterSizeAtClose: groupRolls.rosterSizeAtClose,
        })
        .from(groupRolls)
        .leftJoin(completedByUser, eq(completedByUser.id, groupRolls.completedBy))
        .where(eq(groupRolls.serviceId, data.serviceId)),
    ])

    const rosterByCell = new Map(rosterCounts.map((r) => [r.cellId, r.value] as const))
    const markedByCell = new Map(markedCounts.map((r) => [r.cellId, r.value] as const))
    const rollByCell = new Map(rollRows.map((r) => [r.groupId, r] as const))

    return {
      service: {
        id: service.id,
        date: service.date,
        typeName: service.typeName,
        closedAt: service.closedAt?.toISOString() ?? null,
      },
      rolls: cells.map((c) => {
        const roll = rollByCell.get(c.cellId)
        return {
          ...c,
          rosterSize: rosterByCell.get(c.cellId) ?? 0,
          markedCount: markedByCell.get(c.cellId) ?? 0,
          completedAt: roll?.completedAt?.toISOString() ?? null,
          completedByName: roll?.completedByName ?? null,
          rosterSizeAtClose: roll?.rosterSizeAtClose ?? null,
        }
      }),
      canReopen: can(context.permissions, 'attendance.update'),
    }
  })

const cellRollInput = z.object({
  serviceId: z.string().uuid(),
  cellId: z.string().uuid(),
})

/**
 * Record that a cell has been walked through for this service.
 *
 * Idempotent on purpose — a double tap on a phone must not produce two
 * conflicting claims — and it deliberately does **not** require that anybody
 * was marked present. A cell where genuinely nobody came is a real and
 * important report: it is the difference between a zero that is a fact and a
 * zero that is a gap, which is the entire point of this table.
 */
export const completeCellRoll = createServerFn({ method: 'POST' })
  .middleware([requirePermission('attendance.create')])
  .validator((data: unknown) => cellRollInput.parse(data))
  .handler(async ({ data, context }) => {
    const [service, cell] = await Promise.all([
      db.query.services.findFirst({
        where: eq(services.id, data.serviceId),
        columns: { id: true, rollClosedAt: true },
      }),
      db.query.groups.findFirst({
        where: eq(groups.id, data.cellId),
        columns: { id: true, name: true, type: true, isActive: true },
      }),
    ])

    if (!service) throw new Error('That service no longer exists.')
    if (!cell) throw new Error('That cell no longer exists.')
    /*
     * Only a cell can report. A ministry reporting would mean the same person
     * is claimed by two leaders, which is the double-counting the cell /
     * ministry split exists to prevent; a region reports by virtue of its
     * cells, never on their behalf.
     */
    if (cell.type !== 'cell') {
      throw new Error(`${cell.name} is not a cell, so it does not have a roll of its own.`)
    }

    const [roster] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(members)
      .where(and(eq(members.primaryCellId, data.cellId), markableMember))
    const rosterSize = roster?.value ?? 0

    const existing = await db.query.groupRolls.findFirst({
      where: and(eq(groupRolls.serviceId, data.serviceId), eq(groupRolls.groupId, data.cellId)),
    })

    /* Already reported: say so rather than overwriting who reported it. */
    if (existing?.completedAt) {
      return {
        ok: true as const,
        alreadyComplete: true as const,
        cellName: cell.name,
        completedAt: existing.completedAt.toISOString(),
      }
    }

    const completedAt = new Date()
    await db
      .insert(groupRolls)
      .values({
        serviceId: data.serviceId,
        groupId: data.cellId,
        completedAt,
        completedBy: context.user.id,
        rosterSizeAtClose: rosterSize,
      })
      .onConflictDoUpdate({
        target: [groupRolls.serviceId, groupRolls.groupId],
        set: { completedAt, completedBy: context.user.id, rosterSizeAtClose: rosterSize },
      })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'cell_roll.completed',
      entityType: 'service',
      entityId: data.serviceId,
      after: { cellId: data.cellId, cellName: cell.name, rosterSizeAtClose: rosterSize },
    })

    return {
      ok: true as const,
      alreadyComplete: false as const,
      cellName: cell.name,
      completedAt: completedAt.toISOString(),
    }
  })

/**
 * Withdraw a completion, when a leader reported the wrong cell or reported
 * before finishing.
 *
 * Behind `attendance.update` rather than `attendance.create`: the accountability
 * grid has by then told a region leader that this cell is done, and quietly
 * un-telling them is a different act from recording progress.
 */
export const reopenCellRoll = createServerFn({ method: 'POST' })
  .middleware([requirePermission('attendance.update')])
  .validator((data: unknown) => cellRollInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.groupRolls.findFirst({
      where: and(eq(groupRolls.serviceId, data.serviceId), eq(groupRolls.groupId, data.cellId)),
    })
    if (!existing?.completedAt) throw new Error('That cell has not been reported yet.')

    const cell = await db.query.groups.findFirst({
      where: eq(groups.id, data.cellId),
      columns: { name: true },
    })

    await db
      .update(groupRolls)
      .set({ completedAt: null, completedBy: null, rosterSizeAtClose: null })
      .where(and(eq(groupRolls.serviceId, data.serviceId), eq(groupRolls.groupId, data.cellId)))

    await recordAudit({
      actorUserId: context.user.id,
      action: 'cell_roll.reopened',
      entityType: 'service',
      entityId: data.serviceId,
      before: {
        cellId: data.cellId,
        cellName: cell?.name ?? null,
        completedAt: existing.completedAt.toISOString(),
      },
    })

    return { ok: true as const, cellName: cell?.name ?? 'That cell' }
  })

/* ------------------------------------------------------------------ */
/* Accountability across services                                      */
/* ------------------------------------------------------------------ */

export type AccountabilityCell = {
  cellId: string
  cellName: string
  regionId: string | null
  regionName: string | null
  leaderName: string | null
  rosterSize: number
  /** One entry per service in the window, same order as `services`. */
  reported: {
    serviceId: string
    completedAt: string | null
    markedCount: number
  }[]
}

export type AccountabilityPayload = {
  /** Closed services only, newest first — see the handler comment. */
  services: { id: string; date: string; typeName: string; closedAt: string | null }[]
  cells: AccountabilityCell[]
  regions: {
    regionId: string | null
    regionName: string
    leaderName: string | null
    cellCount: number
    memberCount: number
    /** Cells that reported for the most recent service in the window. */
    reportedLatest: number
    /** Share of (cells × services) reported across the whole window, 0–1. */
    reportingRate: number
  }[]
}

const windowInput = z.object({
  /** How many recent gatherings to show. Kept small: this is a grid on a phone. */
  limit: z.number().int().min(1).max(12).default(6),
})

/**
 * The leader accountability grid: cells down, recent services across.
 *
 * Only **closed** services are included, and that is the load-bearing choice.
 * Before a service's roll closes, "this cell has not reported" is not a
 * finding — the morning is still in progress — and a grid full of red for an
 * ongoing Sunday would train everyone to ignore it. Once closed, a blank is a
 * real and answerable question.
 */
export const fetchAccountability = createServerFn({ method: 'GET' })
  .middleware([requirePermission('attendance.read')])
  .validator((data: unknown) => windowInput.parse(data ?? {}))
  .handler(async ({ data }): Promise<AccountabilityPayload> => {
    const recent = await db
      .select({
        id: services.id,
        date: services.serviceDate,
        typeName: serviceTypes.name,
        closedAt: services.rollClosedAt,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .where(isNotNull(services.rollClosedAt))
      .orderBy(sql`${services.serviceDate} desc`, asc(serviceTypes.sortOrder))
      .limit(data.limit)

    const serviceIds = recent.map((s) => s.id)

    const [cells, rosterCounts, rollRows, markedRows] = await Promise.all([
      db
        .select({
          cellId: groups.id,
          cellName: groups.name,
          regionId: groups.parentId,
          regionName: cellRegion.name,
          regionLeaderName: sql<string | null>`null`,
          leaderName: leaderMember.displayName,
        })
        .from(groups)
        .leftJoin(cellRegion, eq(cellRegion.id, groups.parentId))
        .leftJoin(leaderMember, eq(leaderMember.id, groups.leaderMemberId))
        .where(and(eq(groups.type, 'cell'), eq(groups.isActive, true)))
        .orderBy(asc(cellRegion.name), asc(groups.name)),

      db
        .select({ cellId: members.primaryCellId, value: sql<number>`count(*)::int` })
        .from(members)
        .where(markableMember)
        .groupBy(members.primaryCellId),

      serviceIds.length > 0
        ? db
            .select({
              serviceId: groupRolls.serviceId,
              groupId: groupRolls.groupId,
              completedAt: groupRolls.completedAt,
            })
            .from(groupRolls)
            .where(
              and(
                isNotNull(groupRolls.completedAt),
                sql`${groupRolls.serviceId} = any(${sql.param(serviceIds)}::uuid[])`,
              ),
            )
        : Promise.resolve([]),

      serviceIds.length > 0
        ? db
            .select({
              serviceId: attendance.serviceId,
              cellId: members.primaryCellId,
              value: sql<number>`count(*)::int`,
            })
            .from(attendance)
            .innerJoin(members, eq(members.id, attendance.memberId))
            .where(
              and(
                markableMember,
                sql`${attendance.serviceId} = any(${sql.param(serviceIds)}::uuid[])`,
              ),
            )
            .groupBy(attendance.serviceId, members.primaryCellId)
        : Promise.resolve([]),
    ])

    const rosterByCell = new Map(rosterCounts.map((r) => [r.cellId, r.value] as const))
    const key = (serviceId: string, cellId: string) => `${serviceId}:${cellId}`
    const completedAtByKey = new Map(
      rollRows.map((r) => [key(r.serviceId, r.groupId), r.completedAt] as const),
    )
    const markedByKey = new Map(
      markedRows.map((r) => [key(r.serviceId, r.cellId ?? ''), r.value] as const),
    )

    const cellRows: AccountabilityCell[] = cells.map((c) => ({
      cellId: c.cellId,
      cellName: c.cellName,
      regionId: c.regionId,
      regionName: c.regionName,
      leaderName: c.leaderName,
      rosterSize: rosterByCell.get(c.cellId) ?? 0,
      reported: recent.map((s) => ({
        serviceId: s.id,
        completedAt: completedAtByKey.get(key(s.id, c.cellId))?.toISOString() ?? null,
        markedCount: markedByKey.get(key(s.id, c.cellId)) ?? 0,
      })),
    }))

    /* Region leaders, so the scorecard can name who to ask. */
    const regionRows = await db
      .select({ id: groups.id, name: groups.name, leaderName: leaderMember.displayName })
      .from(groups)
      .leftJoin(leaderMember, eq(leaderMember.id, groups.leaderMemberId))
      .where(eq(groups.type, 'region'))
    const regionLeaderById = new Map(regionRows.map((r) => [r.id, r.leaderName] as const))

    const byRegion = new Map<string | null, AccountabilityCell[]>()
    for (const c of cellRows) {
      const list = byRegion.get(c.regionId) ?? []
      list.push(c)
      byRegion.set(c.regionId, list)
    }

    const latestId = recent[0]?.id ?? null
    const regions = [...byRegion.entries()].map(([regionId, list]) => {
      const slots = list.length * recent.length
      const done = list.reduce(
        (n, c) => n + c.reported.filter((r) => r.completedAt !== null).length,
        0,
      )
      return {
        regionId,
        regionName: list[0]?.regionName ?? 'No region',
        leaderName: regionId ? (regionLeaderById.get(regionId) ?? null) : null,
        cellCount: list.length,
        memberCount: list.reduce((n, c) => n + c.rosterSize, 0),
        reportedLatest: latestId
          ? list.filter((c) => c.reported.some((r) => r.serviceId === latestId && r.completedAt))
              .length
          : 0,
        reportingRate: slots === 0 ? 0 : done / slots,
      }
    })

    regions.sort((a, b) => a.regionName.localeCompare(b.regionName))

    return {
      services: recent.map((s) => ({
        id: s.id,
        date: s.date,
        typeName: s.typeName,
        closedAt: s.closedAt?.toISOString() ?? null,
      })),
      cells: cellRows,
      regions,
    }
  })

/* ------------------------------------------------------------------ */
/* What the signed-in person leads                                     */
/* ------------------------------------------------------------------ */

export type MyLeadership = {
  /** The most recent gathering, open or closed — what a leader acts on today. */
  service: { id: string; date: string; typeName: string; closedAt: string | null } | null
  /** Regions this person leads, with how many of their cells have reported. */
  regions: {
    id: string
    name: string
    cellCount: number
    reportedCount: number
    memberCount: number
  }[]
  /** Cells this person leads, with their own progress. */
  cells: {
    id: string
    name: string
    regionName: string | null
    rosterSize: number
    markedCount: number
    completedAt: string | null
  }[]
}

/**
 * The "my region / my cell" view for whoever is signed in.
 *
 * Resolved through `members.userId` → `groups.leaderMemberId`, because leading
 * is a fact about the church and having a login is a fact about the app
 * (ARCHITECTURE.md §4.3). Someone can lead a cell and never sign in; someone
 * can sign in and lead nothing. Both come back empty here rather than wrong.
 *
 * Empty lists are the normal case — most logins are office staff who lead
 * nothing — so the dashboard shows nothing at all rather than an empty card.
 *
 * This is a **view**, not a permission boundary. Data access is unchanged:
 * anybody who may read attendance may read all of it, by deliberate decision
 * (ARCHITECTURE.md §5), because on a Sunday morning the bottleneck must never
 * be a permission. This only puts a leader's own people in front of them
 * first.
 */
export const fetchMyLeadership = createServerFn({ method: 'GET' })
  .middleware([requirePermission('attendance.read')])
  .handler(async ({ context }): Promise<MyLeadership> => {
    const me = await db.query.members.findFirst({
      where: eq(members.userId, context.user.id),
      columns: { id: true },
    })
    /* A login with no member record leads nothing, by definition. */
    if (!me) return { service: null, regions: [], cells: [] }

    const led = await db
      .select({
        id: groups.id,
        name: groups.name,
        type: groups.type,
        regionName: cellRegion.name,
      })
      .from(groups)
      .leftJoin(cellRegion, eq(cellRegion.id, groups.parentId))
      .where(and(eq(groups.leaderMemberId, me.id), eq(groups.isActive, true)))
      .orderBy(asc(groups.name))

    if (led.length === 0) return { service: null, regions: [], cells: [] }

    /*
     * The latest gathering, closed or not. Deliberately not "latest closed"
     * like the accountability grid: that report looks back at settled history,
     * while this card is what a leader needs to act on *now* — and the moment
     * they most need it is a Sunday whose roll is still open.
     */
    const [service] = await db
      .select({
        id: services.id,
        date: services.serviceDate,
        typeName: serviceTypes.name,
        closedAt: services.rollClosedAt,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .orderBy(sql`${services.serviceDate} desc`, asc(serviceTypes.sortOrder))
      .limit(1)

    if (!service) return { service: null, regions: [], cells: [] }

    const ledCellIds = led.filter((g) => g.type === 'cell').map((g) => g.id)
    const ledRegionIds = led.filter((g) => g.type === 'region').map((g) => g.id)

    /* Cells belonging to the regions this person leads. */
    const regionCells =
      ledRegionIds.length > 0
        ? await db
            .select({ id: groups.id, regionId: groups.parentId })
            .from(groups)
            .where(
              and(
                eq(groups.type, 'cell'),
                eq(groups.isActive, true),
                sql`${groups.parentId} = any(${sql.param(ledRegionIds)}::uuid[])`,
              ),
            )
        : []

    const relevantCellIds = [...new Set([...ledCellIds, ...regionCells.map((c) => c.id)])]

    const [rosterCounts, markedCounts, rollRows] = await Promise.all([
      relevantCellIds.length > 0
        ? db
            .select({ cellId: members.primaryCellId, value: sql<number>`count(*)::int` })
            .from(members)
            .where(
              and(
                markableMember,
                sql`${members.primaryCellId} = any(${sql.param(relevantCellIds)}::uuid[])`,
              ),
            )
            .groupBy(members.primaryCellId)
        : Promise.resolve([]),
      relevantCellIds.length > 0
        ? db
            .select({ cellId: members.primaryCellId, value: sql<number>`count(*)::int` })
            .from(attendance)
            .innerJoin(members, eq(members.id, attendance.memberId))
            .where(
              and(
                eq(attendance.serviceId, service.id),
                markableMember,
                sql`${members.primaryCellId} = any(${sql.param(relevantCellIds)}::uuid[])`,
              ),
            )
            .groupBy(members.primaryCellId)
        : Promise.resolve([]),
      db
        .select({ groupId: groupRolls.groupId, completedAt: groupRolls.completedAt })
        .from(groupRolls)
        .where(and(eq(groupRolls.serviceId, service.id), isNotNull(groupRolls.completedAt))),
    ])

    const rosterByCell = new Map(rosterCounts.map((r) => [r.cellId, r.value] as const))
    const markedByCell = new Map(markedCounts.map((r) => [r.cellId, r.value] as const))
    const reportedCells = new Set(rollRows.map((r) => r.groupId))

    return {
      service: {
        id: service.id,
        date: service.date,
        typeName: service.typeName,
        closedAt: service.closedAt?.toISOString() ?? null,
      },
      regions: led
        .filter((g) => g.type === 'region')
        .map((r) => {
          const own = regionCells.filter((c) => c.regionId === r.id)
          return {
            id: r.id,
            name: r.name,
            cellCount: own.length,
            reportedCount: own.filter((c) => reportedCells.has(c.id)).length,
            memberCount: own.reduce((n, c) => n + (rosterByCell.get(c.id) ?? 0), 0),
          }
        }),
      cells: led
        .filter((g) => g.type === 'cell')
        .map((c) => ({
          id: c.id,
          name: c.name,
          regionName: c.regionName,
          rosterSize: rosterByCell.get(c.id) ?? 0,
          markedCount: markedByCell.get(c.id) ?? 0,
          completedAt: reportedCells.has(c.id)
            ? (rollRows.find((r) => r.groupId === c.id)?.completedAt?.toISOString() ?? null)
            : null,
        })),
    }
  })
