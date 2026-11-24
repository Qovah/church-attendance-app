/**
 * Cell meetings — a cell's own gathering, usually in a home.
 *
 * Why these are not `services`, and why they are deliberately outside the
 * absence machinery, is on the `cell_meetings` table itself. Two things that
 * belong here, next to the code that enforces them:
 *
 * **1. Presence only, again.** A member of the cell with no attendance row did
 * not come — provided the roll was completed. `completedAt` is what separates
 * "nobody came" from "nobody has entered it yet", exactly as
 * `group_rolls.completedAt` does for a Sunday. Neither makes anybody absent in
 * the sense the watchlist means; missing cell meetings never feeds the
 * 3-consecutive-misses alarm.
 *
 * **2. The offering is redacted server-side.** A role without
 * `cell_meetings.read.offering` never receives the number — it is not hidden
 * by the UI, it is absent from the payload, and absent from exports. Same
 * arrangement as `members.read.address`, and for a sharper reason: this is
 * cash counted in somebody's living room and attributed to a named host.
 * Writing a figure needs that permission too, because a value you cannot read
 * back is one you cannot check, and a wrong offering nobody can see is worse
 * than none.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import { db } from '@/db'
import {
  cellMeetingAttendance,
  cellMeetingVisitors,
  cellMeetings,
  groups,
  members,
  user as userTable,
} from '@/db/schema'
import { can } from '@/lib/permission-catalog'
import { parsePhone } from '@/lib/phone'
import { recordAudit } from './audit'
import { requirePermission } from './middleware'

const cellRegion = alias(groups, 'cm_cell_region')
const hostMember = alias(members, 'cm_host_member')
const completedByUser = alias(userTable, 'cm_completed_by')

/** Markable matches the attendance screen: merged away or deceased, no. */
const markableMember = and(isNull(members.mergedIntoId), ne(members.status, 'deceased'))

export type CellMeetingRow = {
  id: string
  cellId: string
  cellName: string
  regionName: string | null
  meetingDate: string
  startedAt: string | null
  hostName: string | null
  venue: string | null
  visitorCount: number
  notes: string | null
  /** Pesewas. **Null when the viewer lacks the permission** — not hidden, absent. */
  offeringMinor: number | null
  completedAt: string | null
  completedByName: string | null
  rosterSizeAtClose: number | null
  presentCount: number
  /** Markable members in the cell right now. */
  rosterSize: number
}

export type CellMeetingsPayload = {
  meetings: CellMeetingRow[]
  /** Active cells, region-qualified by the caller for display. */
  cells: { id: string; name: string; regionName: string | null }[]
  canCreate: boolean
  canUpdate: boolean
  canDelete: boolean
  /** So the UI knows whether a blank offering means "none" or "not for you". */
  canSeeOffering: boolean
}

const listInput = z.object({
  cellId: z.string().uuid().nullable().optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  limit: z.number().int().min(1).max(200).default(60),
})

export const fetchCellMeetings = createServerFn({ method: 'GET' })
  .middleware([requirePermission('cell_meetings.read')])
  .validator((data: unknown) => listInput.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<CellMeetingsPayload> => {
    const canSeeOffering = can(context.permissions, 'cell_meetings.read.offering')

    const where = [
      data.cellId ? eq(cellMeetings.cellId, data.cellId) : undefined,
      data.from ? gte(cellMeetings.meetingDate, data.from) : undefined,
      data.to ? lte(cellMeetings.meetingDate, data.to) : undefined,
    ].filter((c) => c !== undefined)

    const rows = await db
      .select({
        id: cellMeetings.id,
        cellId: cellMeetings.cellId,
        cellName: groups.name,
        regionName: cellRegion.name,
        meetingDate: cellMeetings.meetingDate,
        startedAt: cellMeetings.startedAt,
        hostName: hostMember.displayName,
        venue: cellMeetings.venue,
        visitorCount: cellMeetings.visitorCount,
        notes: cellMeetings.notes,
        offeringMinor: cellMeetings.offeringMinor,
        completedAt: cellMeetings.completedAt,
        completedByName: completedByUser.name,
        rosterSizeAtClose: cellMeetings.rosterSizeAtClose,
      })
      .from(cellMeetings)
      .innerJoin(groups, eq(groups.id, cellMeetings.cellId))
      .leftJoin(cellRegion, eq(cellRegion.id, groups.parentId))
      .leftJoin(hostMember, eq(hostMember.id, cellMeetings.hostMemberId))
      .leftJoin(completedByUser, eq(completedByUser.id, cellMeetings.completedBy))
      .where(where.length > 0 ? and(...where) : undefined)
      .orderBy(desc(cellMeetings.meetingDate), asc(groups.name))
      .limit(data.limit)

    const meetingIds = rows.map((r) => r.id)
    const cellIds = [...new Set(rows.map((r) => r.cellId))]

    /*
     * Counts as their own grouped queries rather than correlated subqueries:
     * an alias interpolated into a `sql` template renders as a bare alias with
     * no table behind it, which took out `/groups` once (README trap 23).
     */
    const [presentCounts, rosterCounts] = await Promise.all([
      meetingIds.length > 0
        ? db
            .select({
              meetingId: cellMeetingAttendance.meetingId,
              value: sql<number>`count(*)::int`,
            })
            .from(cellMeetingAttendance)
            .where(inArray(cellMeetingAttendance.meetingId, meetingIds))
            .groupBy(cellMeetingAttendance.meetingId)
        : Promise.resolve([]),
      cellIds.length > 0
        ? db
            .select({ cellId: members.primaryCellId, value: sql<number>`count(*)::int` })
            .from(members)
            .where(and(markableMember, inArray(members.primaryCellId, cellIds)))
            .groupBy(members.primaryCellId)
        : Promise.resolve([]),
    ])

    const presentByMeeting = new Map(presentCounts.map((r) => [r.meetingId, r.value] as const))
    const rosterByCell = new Map(rosterCounts.map((r) => [r.cellId, r.value] as const))

    const cells = await db
      .select({ id: groups.id, name: groups.name, regionName: cellRegion.name })
      .from(groups)
      .leftJoin(cellRegion, eq(cellRegion.id, groups.parentId))
      .where(and(eq(groups.type, 'cell'), eq(groups.isActive, true)))
      .orderBy(asc(cellRegion.name), asc(groups.name))

    return {
      meetings: rows.map((r) => ({
        ...r,
        startedAt: r.startedAt?.toISOString() ?? null,
        completedAt: r.completedAt?.toISOString() ?? null,
        /* Redacted here, in the payload, not in the component. */
        offeringMinor: canSeeOffering ? r.offeringMinor : null,
        presentCount: presentByMeeting.get(r.id) ?? 0,
        rosterSize: rosterByCell.get(r.cellId) ?? 0,
      })),
      cells,
      canCreate: can(context.permissions, 'cell_meetings.create'),
      canUpdate: can(context.permissions, 'cell_meetings.update'),
      canDelete: can(context.permissions, 'cell_meetings.delete'),
      canSeeOffering,
    }
  })

export type CellMeetingDetail = {
  meeting: CellMeetingRow
  /** The cell's own members, with whether they came. */
  roster: { id: string; displayName: string; membershipStage: string; present: boolean }[]
  visitors: {
    id: string
    name: string
    phoneE164: string | null
    notes: string | null
    convertedMemberId: string | null
  }[]
  hostOptions: { id: string; name: string }[]
  canUpdate: boolean
  canSeeOffering: boolean
}

const detailInput = z.object({ meetingId: z.string().uuid() })

export const fetchCellMeeting = createServerFn({ method: 'GET' })
  .middleware([requirePermission('cell_meetings.read')])
  .validator((data: unknown) => detailInput.parse(data))
  .handler(async ({ data, context }): Promise<CellMeetingDetail> => {
    const canSeeOffering = can(context.permissions, 'cell_meetings.read.offering')

    const [meeting] = await db
      .select({
        id: cellMeetings.id,
        cellId: cellMeetings.cellId,
        cellName: groups.name,
        regionName: cellRegion.name,
        meetingDate: cellMeetings.meetingDate,
        startedAt: cellMeetings.startedAt,
        hostName: hostMember.displayName,
        hostMemberId: cellMeetings.hostMemberId,
        venue: cellMeetings.venue,
        visitorCount: cellMeetings.visitorCount,
        notes: cellMeetings.notes,
        offeringMinor: cellMeetings.offeringMinor,
        completedAt: cellMeetings.completedAt,
        completedByName: completedByUser.name,
        rosterSizeAtClose: cellMeetings.rosterSizeAtClose,
      })
      .from(cellMeetings)
      .innerJoin(groups, eq(groups.id, cellMeetings.cellId))
      .leftJoin(cellRegion, eq(cellRegion.id, groups.parentId))
      .leftJoin(hostMember, eq(hostMember.id, cellMeetings.hostMemberId))
      .leftJoin(completedByUser, eq(completedByUser.id, cellMeetings.completedBy))
      .where(eq(cellMeetings.id, data.meetingId))
      .limit(1)

    if (!meeting) throw new Error('That meeting no longer exists.')

    const [roster, visitors] = await Promise.all([
      db
        .select({
          id: members.id,
          displayName: members.displayName,
          membershipStage: members.membershipStage,
          presentAt: cellMeetingAttendance.recordedAt,
        })
        .from(members)
        .leftJoin(
          cellMeetingAttendance,
          and(
            eq(cellMeetingAttendance.memberId, members.id),
            eq(cellMeetingAttendance.meetingId, data.meetingId),
          ),
        )
        .where(and(eq(members.primaryCellId, meeting.cellId), markableMember))
        .orderBy(asc(members.displayName)),
      db
        .select({
          id: cellMeetingVisitors.id,
          name: cellMeetingVisitors.name,
          phoneE164: cellMeetingVisitors.phoneE164,
          notes: cellMeetingVisitors.notes,
          convertedMemberId: cellMeetingVisitors.convertedMemberId,
        })
        .from(cellMeetingVisitors)
        .where(eq(cellMeetingVisitors.meetingId, data.meetingId))
        .orderBy(asc(cellMeetingVisitors.createdAt)),
    ])

    return {
      meeting: {
        ...meeting,
        startedAt: meeting.startedAt?.toISOString() ?? null,
        completedAt: meeting.completedAt?.toISOString() ?? null,
        offeringMinor: canSeeOffering ? meeting.offeringMinor : null,
        presentCount: roster.reduce((n, r) => n + (r.presentAt === null ? 0 : 1), 0),
        rosterSize: roster.length,
      },
      roster: roster.map((r) => ({
        id: r.id,
        displayName: r.displayName,
        membershipStage: r.membershipStage,
        present: r.presentAt !== null,
      })),
      visitors,
      /* Hosting is a fact about the church: any member of the cell can host. */
      hostOptions: roster.map((r) => ({ id: r.id, name: r.displayName })),
      canUpdate: can(context.permissions, 'cell_meetings.update'),
      canSeeOffering,
    }
  })

/* ------------------------------------------------------------------ */
/* Writing                                                             */
/* ------------------------------------------------------------------ */

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give the date as YYYY-MM-DD.')

const meetingFields = {
  meetingDate: dateOnly,
  startedAt: z.string().datetime().nullable().optional(),
  hostMemberId: z.string().uuid().nullable().optional(),
  venue: z.string().trim().max(200).nullable().optional(),
  visitorCount: z.number().int().min(0).max(500).default(0),
  notes: z.string().trim().max(2000).nullable().optional(),
  /** Pesewas. Integer, because this is money somebody must account for. */
  offeringMinor: z.number().int().min(0).max(1_000_000_00).nullable().optional(),
}

const createInput = z.object({ cellId: z.string().uuid(), ...meetingFields })

/**
 * Reject an offering figure from somebody who cannot read one back.
 *
 * Every server function is publicly POST-able (CLAUDE.md §2), so this is the
 * actual guard and not a UI nicety. Written as a refusal rather than a silent
 * drop: quietly discarding a number somebody typed is how a meeting ends up
 * recorded as having collected nothing.
 */
function assertMayWriteOffering(
  permissions: Parameters<typeof can>[0],
  offeringMinor: number | null | undefined,
) {
  if (offeringMinor === null || offeringMinor === undefined) return
  if (!can(permissions, 'cell_meetings.read.offering')) {
    throw new Error('You do not have permission to record an offering figure.')
  }
}

/** Dates in the future are a typo, not a meeting that has happened. */
function assertNotFuture(meetingDate: string) {
  /* Read inside the request: a module-scope `new Date()` is 1970 on workerd
     (README trap 21). */
  const today = new Date().toISOString().slice(0, 10)
  if (meetingDate > today) {
    throw new Error('That date is in the future. Record a meeting after it has happened.')
  }
}

export const createCellMeeting = createServerFn({ method: 'POST' })
  .middleware([requirePermission('cell_meetings.create')])
  .validator((data: unknown) => createInput.parse(data))
  .handler(async ({ data, context }) => {
    assertMayWriteOffering(context.permissions, data.offeringMinor)
    assertNotFuture(data.meetingDate)

    const cell = await db.query.groups.findFirst({
      where: eq(groups.id, data.cellId),
      columns: { id: true, name: true, type: true, isActive: true },
    })
    if (!cell) throw new Error('That cell no longer exists.')
    /*
     * Only a cell meets. A ministry's gathering is not a cell meeting — it has
     * no roster of its own in the sense this feature means, because ministry
     * membership overlaps and a region holds cells, not people.
     */
    if (cell.type !== 'cell') {
      throw new Error(`${cell.name} is not a cell, so it does not hold cell meetings.`)
    }
    if (!cell.isActive) throw new Error(`${cell.name} is archived. Restore it first.`)

    const clash = await db.query.cellMeetings.findFirst({
      where: and(
        eq(cellMeetings.cellId, data.cellId),
        eq(cellMeetings.meetingDate, data.meetingDate),
      ),
      columns: { id: true },
    })
    if (clash) {
      throw new Error(
        `${cell.name} already has a meeting recorded for that date. Open it instead of adding a second one.`,
      )
    }

    const [created] = await db
      .insert(cellMeetings)
      .values({
        cellId: data.cellId,
        meetingDate: data.meetingDate,
        startedAt: data.startedAt ? new Date(data.startedAt) : null,
        hostMemberId: data.hostMemberId ?? null,
        venue: data.venue ?? null,
        visitorCount: data.visitorCount,
        notes: data.notes ?? null,
        offeringMinor: data.offeringMinor ?? null,
        recordedBy: context.user.id,
      })
      .returning({ id: cellMeetings.id })

    if (!created) throw new Error('Could not record that meeting.')

    await recordAudit({
      actorUserId: context.user.id,
      action: 'cell_meeting.created',
      entityType: 'cell_meeting',
      entityId: created.id,
      /*
       * The offering is deliberately not in the audit payload. The audit
       * viewer has no notion of this permission, so writing the figure there
       * would publish it to every role that can read the log — undoing the
       * split the permission exists to make. That it was set, and by whom, is
       * recorded; the amount lives in one place.
       */
      after: {
        cellId: data.cellId,
        cellName: cell.name,
        meetingDate: data.meetingDate,
        visitorCount: data.visitorCount,
        offeringRecorded: data.offeringMinor !== null && data.offeringMinor !== undefined,
      },
    })

    return { ok: true as const, id: created.id, cellName: cell.name }
  })

const updateInput = z.object({ meetingId: z.string().uuid(), ...meetingFields })

export const updateCellMeeting = createServerFn({ method: 'POST' })
  .middleware([requirePermission('cell_meetings.update')])
  .validator((data: unknown) => updateInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.cellMeetings.findFirst({
      where: eq(cellMeetings.id, data.meetingId),
    })
    if (!existing) throw new Error('That meeting no longer exists.')
    assertNotFuture(data.meetingDate)

    /*
     * Only check the offering when it is actually being changed. A reader
     * without the permission receives null and would otherwise be unable to
     * edit the venue without wiping a figure they never saw — so an unchanged
     * null from such a viewer means "leave it alone", not "clear it".
     */
    const keepOffering = !can(context.permissions, 'cell_meetings.read.offering')
    if (!keepOffering) assertMayWriteOffering(context.permissions, data.offeringMinor)

    if (data.meetingDate !== existing.meetingDate) {
      const clash = await db.query.cellMeetings.findFirst({
        where: and(
          eq(cellMeetings.cellId, existing.cellId),
          eq(cellMeetings.meetingDate, data.meetingDate),
          ne(cellMeetings.id, data.meetingId),
        ),
        columns: { id: true },
      })
      if (clash) throw new Error('That cell already has a meeting recorded for that date.')
    }

    await db
      .update(cellMeetings)
      .set({
        meetingDate: data.meetingDate,
        startedAt: data.startedAt ? new Date(data.startedAt) : null,
        hostMemberId: data.hostMemberId ?? null,
        venue: data.venue ?? null,
        visitorCount: data.visitorCount,
        notes: data.notes ?? null,
        ...(keepOffering ? {} : { offeringMinor: data.offeringMinor ?? null }),
        updatedAt: new Date(),
      })
      .where(eq(cellMeetings.id, data.meetingId))

    await recordAudit({
      actorUserId: context.user.id,
      action: 'cell_meeting.updated',
      entityType: 'cell_meeting',
      entityId: data.meetingId,
      before: {
        meetingDate: existing.meetingDate,
        venue: existing.venue,
        visitorCount: existing.visitorCount,
        hostMemberId: existing.hostMemberId,
      },
      after: {
        meetingDate: data.meetingDate,
        venue: data.venue ?? null,
        visitorCount: data.visitorCount,
        hostMemberId: data.hostMemberId ?? null,
        offeringChanged: !keepOffering,
      },
    })

    return { ok: true as const }
  })

const markInput = z.object({
  meetingId: z.string().uuid(),
  memberIds: z.array(z.string().uuid()).min(1).max(500),
  present: z.boolean(),
})

/**
 * Mark or unmark members at a cell meeting.
 *
 * `cell_meetings.create` rather than a separate marking permission, for the
 * reason the Sunday screen uses `attendance.create`: whoever is recording the
 * meeting is the person doing the marking, and a second grant would only
 * produce leaders who can open a record they cannot fill in.
 *
 * Returns the count read back from the database so the client never has to
 * trust its own optimistic arithmetic after a retry.
 */
export const markCellMeetingAttendance = createServerFn({ method: 'POST' })
  .middleware([requirePermission('cell_meetings.create')])
  .validator((data: unknown) => markInput.parse(data))
  .handler(async ({ data, context }): Promise<{ presentCount: number }> => {
    const meeting = await db.query.cellMeetings.findFirst({
      where: eq(cellMeetings.id, data.meetingId),
      columns: { id: true, cellId: true, completedAt: true },
    })
    if (!meeting) throw new Error('That meeting no longer exists.')

    /*
     * A finished roll is frozen for whoever only holds `create`. Editing it
     * afterwards rewrites a claim rather than recording one, which is what
     * `cell_meetings.update` is for — the same split as the Sunday roll.
     */
    if (meeting.completedAt && !can(context.permissions, 'cell_meetings.update')) {
      throw new Error(
        'This meeting’s roll is finished. Someone with permission to edit a finished meeting can reopen it.',
      )
    }

    /*
     * Only the cell's own members. The guard matters: a cell meeting's roster
     * is its cell, so accepting any member id would let one cell's record
     * claim another cell's people and quietly inflate both.
     */
    const eligible = await db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          inArray(members.id, data.memberIds),
          eq(members.primaryCellId, meeting.cellId),
          markableMember,
        ),
      )
    const eligibleIds = eligible.map((m) => m.id)
    if (eligibleIds.length === 0) {
      throw new Error('None of those people belong to this cell.')
    }

    if (data.present) {
      await db
        .insert(cellMeetingAttendance)
        .values(
          eligibleIds.map((memberId) => ({
            meetingId: data.meetingId,
            memberId,
            recordedBy: context.user.id,
          })),
        )
        /* Idempotent: a double tap counts once. */
        .onConflictDoNothing()
    } else {
      await db
        .delete(cellMeetingAttendance)
        .where(
          and(
            eq(cellMeetingAttendance.meetingId, data.meetingId),
            inArray(cellMeetingAttendance.memberId, eligibleIds),
          ),
        )
    }

    const [count] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(cellMeetingAttendance)
      .where(eq(cellMeetingAttendance.meetingId, data.meetingId))

    return { presentCount: count?.value ?? 0 }
  })

/**
 * Finish a meeting's roll, or reopen it.
 *
 * Finishing is what makes a zero legible — "nobody came" rather than "nobody
 * has typed it in" — and like the Sunday cell report it is allowed with nobody
 * marked, because a meeting where only the leader turned up is a real and
 * useful thing to record.
 */
const completeInput = z.object({ meetingId: z.string().uuid(), completed: z.boolean() })

export const setCellMeetingComplete = createServerFn({ method: 'POST' })
  .middleware([requirePermission('cell_meetings.create')])
  .validator((data: unknown) => completeInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.cellMeetings.findFirst({
      where: eq(cellMeetings.id, data.meetingId),
    })
    if (!existing) throw new Error('That meeting no longer exists.')

    /* Reopening is an edit of a finished claim, so it needs the edit grant. */
    if (!data.completed && !can(context.permissions, 'cell_meetings.update')) {
      throw new Error('You do not have permission to reopen a finished meeting.')
    }

    if (data.completed && existing.completedAt) {
      return { ok: true as const, alreadyComplete: true as const }
    }

    const [roster] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(members)
      .where(and(eq(members.primaryCellId, existing.cellId), markableMember))

    await db
      .update(cellMeetings)
      .set(
        data.completed
          ? {
              completedAt: new Date(),
              completedBy: context.user.id,
              rosterSizeAtClose: roster?.value ?? 0,
              updatedAt: new Date(),
            }
          : {
              completedAt: null,
              completedBy: null,
              rosterSizeAtClose: null,
              updatedAt: new Date(),
            },
      )
      .where(eq(cellMeetings.id, data.meetingId))

    await recordAudit({
      actorUserId: context.user.id,
      action: data.completed ? 'cell_meeting.completed' : 'cell_meeting.reopened',
      entityType: 'cell_meeting',
      entityId: data.meetingId,
      after: data.completed ? { rosterSizeAtClose: roster?.value ?? 0 } : undefined,
    })

    return { ok: true as const, alreadyComplete: false as const }
  })

const visitorInput = z.object({
  meetingId: z.string().uuid(),
  name: z.string().trim().min(2, 'Give the visitor a name.').max(120),
  phone: z.string().trim().max(40).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
})

/**
 * Name somebody who came who is not on the roll.
 *
 * Deliberately **not** a member record. A cell meeting is where new people
 * most often appear first, and the leader entering it does not hold
 * `members.create` — putting unreviewed names straight onto the roll is what
 * the duplicate queue exists to prevent. This is a holding pen; converting a
 * visitor into a member stays a separate, permissioned act.
 */
export const addCellMeetingVisitor = createServerFn({ method: 'POST' })
  .middleware([requirePermission('cell_meetings.create')])
  .validator((data: unknown) => visitorInput.parse(data))
  .handler(async ({ data, context }) => {
    const meeting = await db.query.cellMeetings.findFirst({
      where: eq(cellMeetings.id, data.meetingId),
      columns: { id: true },
    })
    if (!meeting) throw new Error('That meeting no longer exists.')

    /* Normalised like every other number in the app; kept null if unusable. */
    const parsed = data.phone ? parsePhone(data.phone) : null
    if (data.phone && parsed && !parsed.ok) {
      throw new Error('That phone number does not look like a Ghanaian number.')
    }

    const [created] = await db
      .insert(cellMeetingVisitors)
      .values({
        meetingId: data.meetingId,
        name: data.name,
        phoneE164: parsed?.ok ? parsed.e164 : null,
        notes: data.notes ?? null,
      })
      .returning({ id: cellMeetingVisitors.id })

    if (!created) throw new Error('Could not add that visitor.')

    await recordAudit({
      actorUserId: context.user.id,
      action: 'cell_meeting.visitor_added',
      entityType: 'cell_meeting',
      entityId: data.meetingId,
      after: { name: data.name },
    })

    return { ok: true as const, id: created.id }
  })

const removeVisitorInput = z.object({ visitorId: z.string().uuid() })

export const removeCellMeetingVisitor = createServerFn({ method: 'POST' })
  .middleware([requirePermission('cell_meetings.create')])
  .validator((data: unknown) => removeVisitorInput.parse(data))
  .handler(async ({ data, context }) => {
    const visitor = await db.query.cellMeetingVisitors.findFirst({
      where: eq(cellMeetingVisitors.id, data.visitorId),
    })
    if (!visitor) throw new Error('That visitor is already gone.')

    await db.delete(cellMeetingVisitors).where(eq(cellMeetingVisitors.id, data.visitorId))

    await recordAudit({
      actorUserId: context.user.id,
      action: 'cell_meeting.visitor_removed',
      entityType: 'cell_meeting',
      entityId: visitor.meetingId,
      before: { name: visitor.name },
    })

    return { ok: true as const }
  })

const deleteInput = z.object({ meetingId: z.string().uuid() })

export const deleteCellMeeting = createServerFn({ method: 'POST' })
  .middleware([requirePermission('cell_meetings.delete')])
  .validator((data: unknown) => deleteInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.cellMeetings.findFirst({
      where: eq(cellMeetings.id, data.meetingId),
    })
    if (!existing) throw new Error('That meeting no longer exists.')

    const cell = await db.query.groups.findFirst({
      where: eq(groups.id, existing.cellId),
      columns: { name: true },
    })

    /* Attendance and visitors cascade; this is the record of the event. */
    await db.delete(cellMeetings).where(eq(cellMeetings.id, data.meetingId))

    await recordAudit({
      actorUserId: context.user.id,
      action: 'cell_meeting.deleted',
      entityType: 'cell_meeting',
      entityId: data.meetingId,
      before: {
        cellName: cell?.name ?? null,
        meetingDate: existing.meetingDate,
        visitorCount: existing.visitorCount,
      },
    })

    return { ok: true as const, cellName: cell?.name ?? 'That cell' }
  })
