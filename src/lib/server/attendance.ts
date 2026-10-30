/**
 * Taking attendance.
 *
 * Four decisions shape this module.
 *
 * **1. Presence only.** A row here means "this person was here". Absence is
 * never stored; it is derived from the service being closed with no row
 * present (ARCHITECTURE.md §4.1). So unmarking somebody is a DELETE, and
 * fixing the roster retroactively fixes history for free.
 *
 * **2. The service closes, not the cell.** Cell membership is optional and
 * most of this roster has none, so a per-cell close could never account for
 * everybody. See `services.rollClosedAt`.
 *
 * **3. Marking is idempotent, and that is load-bearing.** The deployment
 * environment is a phone on one patchy bar of signal, so the client retries.
 * `onConflictDoNothing` against `attendance_service_member_unique` means a
 * retry, a double-tap, and two people marking the same person from opposite
 * ends of the hall all collapse to one row rather than erroring. The reported
 * count comes from a re-read, never from counting what we tried to write.
 *
 * **4. Names are not contact details.** Anyone who can record attendance can
 * read every member's *name* — otherwise a person in no cell could never be
 * found and marked. Phone numbers and addresses are not in any payload here at
 * all, regardless of role. Roughly a third of the roster are minors.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, count, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import {
  attendance,
  auditLog,
  groups,
  members,
  serviceTypes,
  services,
  user as userTable,
} from '@/db/schema'
import type { ServiceCadence } from '@/lib/dates'
import { can } from '@/lib/permissions'
import { authedMiddleware, requireCapability } from '@/lib/server/middleware'

/** A member is markable unless they have been merged away or are deceased. */
const markable = and(isNull(members.mergedIntoId), ne(members.status, 'deceased'))

export type AttendanceRosterRow = {
  id: string
  displayName: string
  cellId: string | null
  cellName: string | null
  /** Shown so a leader marking a visitor knows who is new. */
  membershipStage: string
  status: string
  present: boolean
}

export type AttendanceSession = {
  service: {
    id: string
    date: string
    typeName: string
    title: string | null
    closedAt: string | null
    closedByName: string | null
    doorHeadcount: number | null
  }
  roster: AttendanceRosterRow[]
  presentCount: number
  /** Cells offered as a narrowing filter, never as a requirement. */
  cells: { id: string; name: string }[]
  canAmend: boolean
}

/* ------------------------------------------------------------------ */
/* Services                                                            */
/* ------------------------------------------------------------------ */

export type ServiceListRow = {
  id: string
  date: string
  typeName: string
  title: string | null
  closedAt: string | null
  presentCount: number
}

/**
 * Recent gatherings, newest first, each with its marked count.
 *
 * Capped at 40: this is the "which Sunday?" picker, not a report. The reports
 * in phase 2 aggregate properly rather than paging through this.
 */
export const fetchServices = createServerFn({ method: 'GET' })
  .middleware([requireCapability('attendance:record')])
  .handler(
    async (): Promise<{
      services: ServiceListRow[]
      /**
       * The schedule is carried so the "mark another date" picker can default
       * to the right day — choosing Midweek Service offers last Wednesday
       * rather than today, which is what the dialog is almost always opened
       * for. The cadence matters here: for a first-Sunday-of-the-month
       * service, "last Sunday" is wrong three weeks out of four.
       *
       * It is a default, never a filter: a Sunday service moved for a funeral
       * still has to be markable.
       */
      types: {
        id: string
        name: string
        dayOfWeek: number | null
        cadence: ServiceCadence
        weekOfMonth: number | null
      }[]
    }> => {
      const [rows, types] = await Promise.all([
        db
          .select({
            id: services.id,
            date: services.serviceDate,
            typeName: serviceTypes.name,
            title: services.title,
            closedAt: services.rollClosedAt,
            presentCount: sql<number>`(
            select count(*) from ${attendance} where ${attendance.serviceId} = ${services.id}
          )`.mapWith(Number),
          })
          .from(services)
          .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
          .orderBy(desc(services.serviceDate), asc(serviceTypes.sortOrder))
          .limit(40),
        db
          .select({
            id: serviceTypes.id,
            name: serviceTypes.name,
            dayOfWeek: serviceTypes.dayOfWeek,
            cadence: serviceTypes.cadence,
            weekOfMonth: serviceTypes.weekOfMonth,
          })
          .from(serviceTypes)
          .where(eq(serviceTypes.isActive, true))
          .orderBy(asc(serviceTypes.sortOrder)),
      ])

      return {
        services: rows.map((r) => ({
          id: r.id,
          date: r.date,
          typeName: r.typeName,
          title: r.title,
          closedAt: r.closedAt?.toISOString() ?? null,
          presentCount: r.presentCount,
        })),
        types,
      }
    },
  )

const openServiceInput = z.object({
  serviceTypeId: z.string().uuid(),
  /** `YYYY-MM-DD`. A plain date, because a service belongs to a day, not an instant. */
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a YYYY-MM-DD date.'),
})

/**
 * Finds or creates the gathering for a type and date.
 *
 * Deliberately find-or-create rather than create: two people opening the app
 * on Sunday morning must land on the *same* roll, not create a duplicate each.
 * `services_type_date_unique` is what guarantees that, and this leans on it
 * instead of a read-then-write race.
 */
export const openService = createServerFn({ method: 'POST' })
  .middleware([requireCapability('attendance:record')])
  .validator((data: unknown) => openServiceInput.parse(data))
  .handler(async ({ data, context }): Promise<{ id: string; created: boolean }> => {
    const type = await db.query.serviceTypes.findFirst({
      where: eq(serviceTypes.id, data.serviceTypeId),
      columns: { id: true },
    })
    if (!type) throw new Error('That kind of service no longer exists.')

    /*
     * A date far in the future is almost always a typo on a phone keyboard,
     * and it would sit at the top of every "recent services" list forever.
     * Backdating is allowed without limit — catching up on a missed Sunday is
     * a real and frequent need.
     */
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    if (data.serviceDate > tomorrow) {
      throw new Error('That date is in the future. Pick today or an earlier date.')
    }

    const [created] = await db
      .insert(services)
      .values({
        serviceTypeId: data.serviceTypeId,
        serviceDate: data.serviceDate,
        createdBy: context.user.id,
      })
      .onConflictDoNothing({ target: [services.serviceTypeId, services.serviceDate] })
      .returning({ id: services.id })

    if (created) {
      await db.insert(auditLog).values({
        actorUserId: context.user.id,
        action: 'service.opened',
        entityType: 'service',
        entityId: created.id,
        after: { serviceTypeId: data.serviceTypeId, serviceDate: data.serviceDate },
      })
      return { id: created.id, created: true }
    }

    const existing = await db.query.services.findFirst({
      where: and(
        eq(services.serviceTypeId, data.serviceTypeId),
        eq(services.serviceDate, data.serviceDate),
      ),
      columns: { id: true },
    })
    if (!existing) throw new Error('Could not open that service. Try again.')
    return { id: existing.id, created: false }
  })

/* ------------------------------------------------------------------ */
/* The roll                                                            */
/* ------------------------------------------------------------------ */

const serviceIdInput = z.object({ serviceId: z.string().uuid() })

/**
 * The whole markable roster for one service, with who is already marked.
 *
 * Sent whole (~900 rows of name + flags) rather than paged or searched
 * server-side. On a bad connection one 60 KB payload then instant local
 * filtering beats a round trip per keystroke, and it means marking keeps
 * working while the signal drops in and out.
 */
export const fetchAttendanceSession = createServerFn({ method: 'GET' })
  .middleware([requireCapability('attendance:record')])
  .validator((data: unknown) => serviceIdInput.parse(data))
  .handler(async ({ data, context }): Promise<AttendanceSession> => {
    const [service] = await db
      .select({
        id: services.id,
        date: services.serviceDate,
        typeName: serviceTypes.name,
        title: services.title,
        closedAt: services.rollClosedAt,
        closedByName: userTable.name,
        doorHeadcount: services.doorHeadcount,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .leftJoin(userTable, eq(userTable.id, services.rollClosedBy))
      .where(eq(services.id, data.serviceId))
      .limit(1)

    if (!service) throw new Error('That service no longer exists.')

    const [roster, cellRows] = await Promise.all([
      db
        .select({
          id: members.id,
          displayName: members.displayName,
          cellId: members.primaryCellId,
          cellName: groups.name,
          membershipStage: members.membershipStage,
          status: members.status,
          presentId: attendance.id,
        })
        .from(members)
        .leftJoin(groups, eq(groups.id, members.primaryCellId))
        .leftJoin(
          attendance,
          and(eq(attendance.memberId, members.id), eq(attendance.serviceId, data.serviceId)),
        )
        .where(markable)
        .orderBy(asc(members.displayName)),
      db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .where(and(eq(groups.type, 'cell'), eq(groups.isActive, true)))
        .orderBy(asc(groups.name)),
    ])

    return {
      service: {
        id: service.id,
        date: service.date,
        typeName: service.typeName,
        title: service.title,
        closedAt: service.closedAt?.toISOString() ?? null,
        closedByName: service.closedByName,
        doorHeadcount: service.doorHeadcount,
      },
      roster: roster.map((r) => ({
        id: r.id,
        displayName: r.displayName,
        cellId: r.cellId,
        cellName: r.cellName,
        membershipStage: r.membershipStage,
        status: r.status,
        present: r.presentId !== null,
      })),
      presentCount: roster.reduce((n, r) => n + (r.presentId === null ? 0 : 1), 0),
      cells: cellRows,
      canAmend: can(context.user.role, 'attendance:amend'),
    }
  })

const markInput = z.object({
  serviceId: z.string().uuid(),
  /** Batched so a flaky connection sends one request per burst of taps, not per tap. */
  memberIds: z.array(z.string().uuid()).min(1).max(500),
  present: z.boolean(),
  /** Which cell's roll this was marked from, when it was marked from one. */
  viaGroupId: z.string().uuid().nullable().default(null),
})

/**
 * Mark or unmark members for a service.
 *
 * Returns the authoritative present count read back from the database, so the
 * client never has to trust its own optimistic arithmetic after a retry.
 */
export const markAttendance = createServerFn({ method: 'POST' })
  .middleware([requireCapability('attendance:record')])
  .validator((data: unknown) => markInput.parse(data))
  .handler(async ({ data, context }): Promise<{ presentCount: number }> => {
    const service = await db.query.services.findFirst({
      where: eq(services.id, data.serviceId),
      columns: { id: true, rollClosedAt: true },
    })
    if (!service) throw new Error('That service no longer exists.')

    /*
     * Editing a closed roll is a different act from taking attendance: by then
     * every blank has already been published as an absence, and reports and
     * follow-up SMS may have gone out against it. So it needs the narrower
     * capability, and the message says how to proceed rather than just "no".
     */
    if (service.rollClosedAt && !can(context.user.role, 'attendance:amend')) {
      throw new Error(
        'This attendance has been closed. Ask a pastor or an administrator to reopen it.',
      )
    }

    /*
     * Filter to members who actually exist and are markable, rather than
     * trusting the ids. Without this a merged-away member could be marked
     * present and would then be counted twice under two names.
     */
    const valid = await db
      .select({ id: members.id })
      .from(members)
      .where(and(inArray(members.id, data.memberIds), markable))
    const validIds = valid.map((v) => v.id)

    if (validIds.length > 0) {
      if (data.present) {
        await db
          .insert(attendance)
          .values(
            validIds.map((memberId) => ({
              serviceId: data.serviceId,
              memberId,
              viaGroupId: data.viaGroupId,
              method: 'group_leader' as const,
              recordedBy: context.user.id,
            })),
          )
          /* Idempotent: a retry or a double-tap must not error. */
          .onConflictDoNothing({
            target: [attendance.serviceId, attendance.memberId],
          })
      } else {
        await db
          .delete(attendance)
          .where(
            and(eq(attendance.serviceId, data.serviceId), inArray(attendance.memberId, validIds)),
          )
      }

      /*
       * Audited only when the roll was already closed — that is history being
       * rewritten, and it is the case anyone will later want explained. Logging
       * every ordinary tap would bury it under thousands of rows.
       */
      if (service.rollClosedAt) {
        await db.insert(auditLog).values({
          actorUserId: context.user.id,
          action: data.present ? 'attendance.amended.marked' : 'attendance.amended.unmarked',
          entityType: 'service',
          entityId: data.serviceId,
          after: { memberIds: validIds, count: validIds.length },
        })
      }
    }

    const [total] = await db
      .select({ value: count() })
      .from(attendance)
      .where(eq(attendance.serviceId, data.serviceId))

    return { presentCount: total?.value ?? 0 }
  })

const closeInput = z.object({
  serviceId: z.string().uuid(),
  doorHeadcount: z.number().int().min(0).max(100_000).nullable().default(null),
})

/**
 * Close the roll. This is the single most consequential tap in the app: it is
 * the moment every unmarked active member becomes an absence.
 */
export const closeService = createServerFn({ method: 'POST' })
  .middleware([requireCapability('attendance:record')])
  .validator((data: unknown) => closeInput.parse(data))
  .handler(async ({ data, context }): Promise<{ presentCount: number; rosterSize: number }> => {
    const service = await db.query.services.findFirst({
      where: eq(services.id, data.serviceId),
      columns: { id: true, rollClosedAt: true },
    })
    if (!service) throw new Error('That service no longer exists.')
    if (service.rollClosedAt) throw new Error('This attendance is already closed.')

    const [[present], [roster]] = await Promise.all([
      db
        .select({ value: count() })
        .from(attendance)
        .where(eq(attendance.serviceId, data.serviceId)),
      /*
       * Snapshot only *active* members: the denominator for "how many came"
       * should not include people recorded as relocated or inactive, or the
       * rate drifts down for reasons that have nothing to do with Sunday.
       */
      db
        .select({ value: count() })
        .from(members)
        .where(and(markable, eq(members.status, 'active'))),
    ])

    const presentCount = present?.value ?? 0
    const rosterSize = roster?.value ?? 0

    await db
      .update(services)
      .set({
        rollClosedAt: new Date(),
        rollClosedBy: context.user.id,
        rosterSizeAtClose: rosterSize,
        doorHeadcount: data.doorHeadcount,
        updatedAt: new Date(),
      })
      .where(eq(services.id, data.serviceId))

    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: 'attendance.closed',
      entityType: 'service',
      entityId: data.serviceId,
      after: { presentCount, rosterSize, doorHeadcount: data.doorHeadcount },
    })

    return { presentCount, rosterSize }
  })

/**
 * Reopen a closed roll. Gated on `attendance:amend`, not `attendance:record`,
 * because absences for this service are already public by now.
 */
export const reopenService = createServerFn({ method: 'POST' })
  .middleware([requireCapability('attendance:amend')])
  .validator((data: unknown) => serviceIdInput.parse(data))
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    const service = await db.query.services.findFirst({
      where: eq(services.id, data.serviceId),
      columns: { id: true, rollClosedAt: true },
    })
    if (!service) throw new Error('That service no longer exists.')
    if (!service.rollClosedAt) throw new Error('This attendance is not closed.')

    await db
      .update(services)
      .set({ rollClosedAt: null, rollClosedBy: null, updatedAt: new Date() })
      .where(eq(services.id, data.serviceId))

    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: 'attendance.reopened',
      entityType: 'service',
      entityId: data.serviceId,
      before: { rollClosedAt: service.rollClosedAt.toISOString() },
    })

    return { ok: true }
  })

/**
 * What the dashboard needs to nag about: gatherings left open. An unclosed
 * roll is invisible in every report, so it has to be visible somewhere.
 */
export const fetchOpenServices = createServerFn({ method: 'GET' })
  .middleware([authedMiddleware])
  .handler(async (): Promise<{ id: string; date: string; typeName: string }[]> => {
    const rows = await db
      .select({ id: services.id, date: services.serviceDate, typeName: serviceTypes.name })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .where(isNull(services.rollClosedAt))
      .orderBy(desc(services.serviceDate))
      .limit(10)
    return rows
  })

export const servicesQueryOptions = {
  queryKey: ['services'],
  queryFn: () => fetchServices(),
}

export const attendanceSessionQueryOptions = (serviceId: string) => ({
  queryKey: ['attendance', serviceId],
  queryFn: () => fetchAttendanceSession({ data: { serviceId } }),
})
