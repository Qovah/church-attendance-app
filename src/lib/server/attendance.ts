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
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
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
import { auth } from '@/lib/auth'
import type { ServiceCadence } from '@/lib/dates'
import { can } from '@/lib/permission-catalog'
import { toE164 } from '@/lib/phone'
import { recordAudit } from '@/lib/server/audit'
import { authedMiddleware, requirePermission } from '@/lib/server/middleware'
import { resolveAccess } from '@/lib/server/role-resolution'
import { byName } from '@/lib/server/roster-filters'

/** A member is markable unless they have been merged away or are deceased. */
const markable = and(isNull(members.mergedIntoId), ne(members.status, 'deceased'))

/**
 * How many people a service has present — counted as PEOPLE, not as rows.
 *
 * `count(*) from attendance` is the wrong number and was being shown in three
 * places beside a different, correct one. A merge is soft: the tombstoned
 * record keeps its attendance rows (see merge.ts), so a duplicate who was
 * marked present under both names leaves two rows for one human being. The
 * marking screen counts its own roster, which excludes merged and deceased
 * records, so the list said "455 present" over a screen that said 453.
 *
 * Every present count now goes through this one predicate, so the service
 * list, the approval queue, the figure frozen at close and the marking screen
 * can no longer disagree. It also matches the reports, which canonicalise
 * merged ids before counting.
 */
const presentCountSql = (serviceIdRef: ReturnType<typeof sql>) =>
  sql<number>`(
  select count(*) from ${attendance}
  inner join ${members} on ${members.id} = ${attendance.memberId}
  where ${attendance.serviceId} = ${serviceIdRef}
    and ${members.mergedIntoId} is null
    and ${members.status} <> 'deceased'
)`.mapWith(Number)

/**
 * A second join onto `user` for the person who submitted the roll for
 * approval, since `rollClosedBy` already occupies the first one. They are
 * usually different people — that is the whole point of approval.
 */
const submitter = alias(userTable, 'submitter')

/** The region a cell sits under, for naming a cell unambiguously. */
const cellRegion = alias(groups, 'cell_region')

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
    /** Set while the roll is submitted and waiting, and kept after as provenance. */
    closureRequestedAt: string | null
    closureRequestedByName: string | null
    /** Whether this viewer is the one who submitted it — they may withdraw. */
    closureRequestedByMe: boolean
    closureRequestedHeadcount: number | null
  }
  roster: AttendanceRosterRow[]
  presentCount: number
  /**
   * Cells offered as a narrowing filter, never as a requirement.
   *
   * `regionName` because every region has a cell called "Unassigned": a row of
   * identical chips cannot say which one a leader is filtering to.
   */
  cells: { id: string; name: string; regionName: string | null }[]
  canAmend: boolean
  /** Whether this user can sign off a submitted roll themselves. */
  canApprove: boolean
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
  .middleware([requirePermission('services.read')])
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
            presentCount: presentCountSql(sql`${services.id}`),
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
  .middleware([requirePermission('services.create')])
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
      await recordAudit({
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
  .middleware([requirePermission('attendance.read')])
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
        closureRequestedAt: services.closureRequestedAt,
        closureRequestedBy: services.closureRequestedBy,
        closureRequestedByName: submitter.name,
        closureRequestedHeadcount: services.closureRequestedHeadcount,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .leftJoin(userTable, eq(userTable.id, services.rollClosedBy))
      .leftJoin(submitter, eq(submitter.id, services.closureRequestedBy))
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
        .orderBy(asc(byName)),
      db
        .select({ id: groups.id, name: groups.name, regionName: cellRegion.name })
        .from(groups)
        .leftJoin(cellRegion, eq(cellRegion.id, groups.parentId))
        .where(and(eq(groups.type, 'cell'), eq(groups.isActive, true)))
        /* Region first, so one region's cells sit together in the chip row. */
        .orderBy(asc(cellRegion.name), asc(groups.name)),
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
        closureRequestedAt: service.closureRequestedAt?.toISOString() ?? null,
        closureRequestedByName: service.closureRequestedByName,
        closureRequestedByMe: service.closureRequestedBy === context.user.id,
        closureRequestedHeadcount: service.closureRequestedHeadcount,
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
      canAmend: can(context.permissions, 'attendance.update'),
      canApprove: can(context.permissions, 'attendance.approve'),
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
  .middleware([requirePermission('attendance.create')])
  .validator((data: unknown) => markInput.parse(data))
  .handler(
    async ({ data, context }): Promise<{ presentCount: number; presentMemberIds: string[] }> => {
      /*
       * Filter to members who actually exist and are markable, rather than
       * trusting the ids. Without this a merged-away member could be marked
       * present and would then be counted twice under two names.
       */
      await db.transaction(async (tx) => {
        const [service] = await tx
          .select({
            id: services.id,
            rollClosedAt: services.rollClosedAt,
            closureRequestedAt: services.closureRequestedAt,
          })
          .from(services)
          .where(eq(services.id, data.serviceId))
          .for('update')
        if (!service) throw new Error('That service no longer exists.')

        /*
         * A submitted roll is frozen, for everybody — including an administrator
         * who could otherwise amend it. An approver has to be approving the
         * figures they were shown, so the way to change a pending roll is to
         * withdraw or send back the request, not to edit underneath it.
         */
        if (!service.rollClosedAt && service.closureRequestedAt) {
          throw new Error(
            'This attendance is waiting for approval. Withdraw the request first if you need to change it.',
          )
        }

        /*
         * Editing a closed roll is a different act from taking attendance: by then
         * every blank has already been published as an absence, and reports and
         * follow-up SMS may have gone out against it. So it needs the narrower
         * capability, and the message says how to proceed rather than just "no".
         */
        if (service.rollClosedAt && !can(context.permissions, 'attendance.update')) {
          throw new Error(
            'This attendance has been closed. Ask a pastor or an administrator to reopen it.',
          )
        }

        // Lock in a stable order: simultaneous marks at different services must
        // see each other before deciding whether this is the second attendance.
        const valid = await tx
          .select({ id: members.id })
          .from(members)
          .where(and(inArray(members.id, data.memberIds), markable))
          .orderBy(asc(members.id))
          .for('update')
        const validIds = valid.map((v) => v.id)

        if (validIds.length > 0) {
          if (data.present) {
            await tx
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

            const promoted = await tx
              .update(members)
              .set({ membershipStage: 'regular', updatedAt: new Date() })
              .where(
                and(
                  inArray(members.id, validIds),
                  eq(members.membershipStage, 'first_timer'),
                  sql`(select count(*) from ${attendance} where ${attendance.memberId} = ${members.id}) >= 2`,
                ),
              )
              .returning({ id: members.id })
            for (const member of promoted) {
              await recordAudit(
                {
                  actorUserId: context.user.id,
                  action: 'member.updated',
                  entityType: 'member',
                  entityId: member.id,
                  before: { membershipStage: 'first_timer' },
                  after: {
                    membershipStage: 'regular',
                    reason: 'second_attendance',
                    serviceId: data.serviceId,
                  },
                },
                tx,
              )
            }
          } else {
            await tx
              .delete(attendance)
              .where(
                and(
                  eq(attendance.serviceId, data.serviceId),
                  inArray(attendance.memberId, validIds),
                ),
              )
          }

          /*
           * Audited only when the roll was already closed — that is history being
           * rewritten, and it is the case anyone will later want explained. Logging
           * every ordinary tap would bury it under thousands of rows.
           */
          if (service.rollClosedAt) {
            await recordAudit(
              {
                actorUserId: context.user.id,
                action: data.present ? 'attendance.amended.marked' : 'attendance.amended.unmarked',
                entityType: 'service',
                entityId: data.serviceId,
                after: { memberIds: validIds, count: validIds.length },
              },
              tx,
            )
          }
        }
      })

      const [total] = await db
        .select({ value: count() })
        .from(attendance)
        .innerJoin(members, eq(members.id, attendance.memberId))
        .where(and(eq(attendance.serviceId, data.serviceId), markable))

      const presentRows = await db
        .select({ memberId: attendance.memberId })
        .from(attendance)
        .where(
          and(
            eq(attendance.serviceId, data.serviceId),
            inArray(attendance.memberId, data.memberIds),
          ),
        )
      return {
        presentCount: total?.value ?? 0,
        presentMemberIds: presentRows.map((row) => row.memberId),
      }
    },
  )

/* ------------------------------------------------------------------ */
/* Closing: submit, approve, withdraw                                  */
/* ------------------------------------------------------------------ */

/**
 * Closing a roll takes two people now.
 *
 * Whoever marked the roll submits it; somebody with `attendance:approve`
 * (admin, pastor, secretary) signs it off. Closing is the moment every
 * unmarked active member becomes an absence, and absence drives follow-up
 * calls and SMS — so it is worth a second pair of eyes.
 *
 * Three states, held in columns rather than a status enum so every existing
 * "is it closed?" query keeps its meaning (see `services.closureRequestedAt`):
 *
 *   open       submit  ->  submitted  approve   ->  closed
 *                      <-  withdraw / send back
 *
 * A submitted roll is frozen for everybody, so the approver approves the
 * figures they were shown rather than whatever the roll drifted to while they
 * read it. An approver can also close in one step without the submit half:
 * that is the Sunday-morning case where the person marking *is* the pastor.
 */

const closeInput = z.object({
  serviceId: z.string().uuid(),
  doorHeadcount: z.number().int().min(0).max(100_000).nullable().default(null),
})

/** The two counts frozen into the service when it closes. */
async function closingCounts(
  serviceId: string,
  reader: Pick<typeof db, 'select'> = db,
): Promise<{
  presentCount: number
  rosterSize: number
}> {
  const [[present], [roster]] = await Promise.all([
    /* People, not rows — a merged duplicate must not be frozen in as two. */
    reader
      .select({ value: count() })
      .from(attendance)
      .innerJoin(members, eq(members.id, attendance.memberId))
      .where(and(eq(attendance.serviceId, serviceId), markable)),
    /*
     * Snapshot only *active* members: the denominator for "how many came"
     * should not include people recorded as relocated or inactive, or the
     * rate drifts down for reasons that have nothing to do with Sunday.
     */
    reader
      .select({ value: count() })
      .from(members)
      .where(and(markable, eq(members.status, 'active'))),
  ])
  return { presentCount: present?.value ?? 0, rosterSize: roster?.value ?? 0 }
}

/**
 * Write the close. Shared by the three ways in — an approver closing directly,
 * an approver clearing the queue, and an approver typing their password on
 * somebody else's phone — so that all three freeze the same numbers and leave
 * the same audit row.
 *
 * `approverUserId` is always the person who *approved*, never whoever is
 * holding the device. That attribution is the entire value of the feature.
 */
async function writeClose(args: {
  serviceId: string
  approverUserId: string
  doorHeadcount: number | null
  /** Set when this close settles a pending request, for the audit row. */
  requestedBy: string | null
  /** True when the approver authenticated on the submitter's device. */
  approvedInPerson: boolean
}): Promise<{ presentCount: number; rosterSize: number }> {
  return db.transaction(async (tx) => {
    const [service] = await tx
      .select({ id: services.id, closedAt: services.rollClosedAt })
      .from(services)
      .where(eq(services.id, args.serviceId))
      .for('update')
    if (!service || service.closedAt) throw new Error('This attendance is no longer open.')
    const { presentCount, rosterSize } = await closingCounts(args.serviceId, tx)

    await tx
      .update(services)
      .set({
        rollClosedAt: new Date(),
        rollClosedBy: args.approverUserId,
        rosterSizeAtClose: rosterSize,
        doorHeadcount: args.doorHeadcount,
        /*
         * The submitted figure has been accepted, so it stops being a separate
         * pending number. `closureRequestedAt`/`By` stay as provenance: "Ama
         * submitted, the pastor approved" is readable off the row afterwards.
         */
        closureRequestedHeadcount: null,
        updatedAt: new Date(),
      })
      .where(eq(services.id, args.serviceId))

    await recordAudit(
      {
        actorUserId: args.approverUserId,
        action: 'attendance.closed',
        entityType: 'service',
        entityId: args.serviceId,
        after: {
          presentCount,
          rosterSize,
          doorHeadcount: args.doorHeadcount,
          requestedBy: args.requestedBy,
          approvedInPerson: args.approvedInPerson,
        },
      },
      tx,
    )

    return { presentCount, rosterSize }
  })
}

/**
 * Submit the roll for approval. Freezes it; marking is refused until it is
 * approved or withdrawn.
 *
 * The door headcount is frozen here rather than asked for again at approval,
 * because only the person at the door knows it.
 */
export const submitForApproval = createServerFn({ method: 'POST' })
  .middleware([requirePermission('attendance.create')])
  .validator((data: unknown) => closeInput.parse(data))
  .handler(async ({ data, context }): Promise<{ presentCount: number }> =>
    db.transaction(async (tx) => {
      const [service] = await tx
        .select({
          id: services.id,
          rollClosedAt: services.rollClosedAt,
          closureRequestedAt: services.closureRequestedAt,
        })
        .from(services)
        .where(eq(services.id, data.serviceId))
        .for('update')
      if (!service) throw new Error('That service no longer exists.')
      if (service.rollClosedAt) throw new Error('This attendance is already closed.')
      if (service.closureRequestedAt) {
        throw new Error('This attendance is already waiting for approval.')
      }

      const { presentCount } = await closingCounts(data.serviceId, tx)

      await tx
        .update(services)
        .set({
          closureRequestedAt: new Date(),
          closureRequestedBy: context.user.id,
          closureRequestedHeadcount: data.doorHeadcount,
          updatedAt: new Date(),
        })
        .where(eq(services.id, data.serviceId))

      await recordAudit(
        {
          actorUserId: context.user.id,
          action: 'attendance.closure_requested',
          entityType: 'service',
          entityId: data.serviceId,
          after: { presentCount, closureRequestedHeadcount: data.doorHeadcount },
        },
        tx,
      )

      return { presentCount }
    }),
  )

const withdrawInput = z.object({
  serviceId: z.string().uuid(),
  /** Why it is going back, when an approver is the one returning it. */
  note: z.string().trim().max(500).nullable().default(null),
})

/**
 * Take a pending roll back out of the queue, so it can be marked again.
 *
 * Two acts share one function because they do precisely the same thing to the
 * row and differ only in who did it: the submitter **withdrawing** ("someone
 * arrived late"), and an approver **sending it back** ("your numbers are
 * wrong"). They are told apart in the audit log, which is where the
 * distinction actually matters.
 *
 * Deliberately not gated on `attendance:approve`: a cell leader must be able
 * to undo their own submission without finding a pastor, or the lock becomes a
 * trap.
 */
export const withdrawClosureRequest = createServerFn({ method: 'POST' })
  .middleware([requirePermission('attendance.create')])
  .validator((data: unknown) => withdrawInput.parse(data))
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    const service = await db.query.services.findFirst({
      where: eq(services.id, data.serviceId),
      columns: {
        id: true,
        rollClosedAt: true,
        closureRequestedAt: true,
        closureRequestedBy: true,
        closureRequestedHeadcount: true,
      },
    })
    if (!service) throw new Error('That service no longer exists.')
    if (service.rollClosedAt) {
      throw new Error('This attendance has already been closed. Reopen it instead.')
    }
    if (!service.closureRequestedAt) {
      throw new Error('This attendance is not waiting for approval.')
    }

    const isSubmitter = service.closureRequestedBy === context.user.id
    const isApprover = can(context.permissions, 'attendance.approve')
    if (!isSubmitter && !isApprover) {
      throw new Error(
        'Only the person who submitted this, or an approver, can take it out of the queue.',
      )
    }

    await db
      .update(services)
      .set({
        closureRequestedAt: null,
        closureRequestedBy: null,
        closureRequestedHeadcount: null,
        updatedAt: new Date(),
      })
      .where(eq(services.id, data.serviceId))

    await recordAudit({
      actorUserId: context.user.id,
      action: isSubmitter ? 'attendance.closure_withdrawn' : 'attendance.closure_rejected',
      entityType: 'service',
      entityId: data.serviceId,
      before: {
        closureRequestedAt: service.closureRequestedAt.toISOString(),
        requestedBy: service.closureRequestedBy,
        closureRequestedHeadcount: service.closureRequestedHeadcount,
      },
      after: data.note ? { note: data.note } : null,
    })

    return { ok: true }
  })

/**
 * Close the roll.
 *
 * Gated on `attendance:approve`, not `attendance:record`: someone who can only
 * mark has to submit instead. If a request is pending this settles it, taking
 * the submitted headcount unless the approver supplies their own.
 */
export const closeService = createServerFn({ method: 'POST' })
  .middleware([requirePermission('attendance.approve')])
  .validator((data: unknown) => closeInput.parse(data))
  .handler(async ({ data, context }): Promise<{ presentCount: number; rosterSize: number }> => {
    const service = await db.query.services.findFirst({
      where: eq(services.id, data.serviceId),
      columns: {
        id: true,
        rollClosedAt: true,
        closureRequestedBy: true,
        closureRequestedHeadcount: true,
      },
    })
    if (!service) throw new Error('That service no longer exists.')
    if (service.rollClosedAt) throw new Error('This attendance is already closed.')

    return writeClose({
      serviceId: data.serviceId,
      approverUserId: context.user.id,
      doorHeadcount: data.doorHeadcount ?? service.closureRequestedHeadcount,
      requestedBy: service.closureRequestedBy,
      approvedInPerson: false,
    })
  })

const approveInPersonInput = z.object({
  serviceId: z.string().uuid(),
  /** The approver's phone number or email — whatever they sign in with. */
  identifier: z.string().trim().min(1, 'Enter the approver’s phone number.'),
  password: z.string().min(1, 'Enter the approver’s password.'),
})

/**
 * How many wrong passwords this service tolerates before the in-person route
 * shuts, and over what window.
 *
 * Better Auth rate-limits its own sign-in endpoints, but this is our own
 * server function, so nothing was standing between a stolen phone and an
 * offline-speed guessing run against a pastor's password. The counter lives in
 * the audit log rather than in memory because Workers isolates are discarded
 * between requests — an in-process counter would reset constantly and protect
 * nothing — and because a burst of failures is itself worth seeing.
 */
const MAX_APPROVAL_ATTEMPTS = 5
const APPROVAL_ATTEMPT_WINDOW_MS = 15 * 60 * 1000

/**
 * Approve a pending close with the approver's own credentials, typed on the
 * submitter's device.
 *
 * This is the pastor standing next to the person who marked the roll. The
 * signed-in user is the *submitter*, so this is gated on `attendance:record`
 * and the approver's authority is established by the password they type — then
 * the close is attributed to **them**, not to the phone's owner.
 *
 * Re-entering a password is otherwise something this app never asks for. It is
 * justified here for the same reason as in `changeOwnPassword`: the session
 * proves whose phone it is, and that is exactly the wrong question.
 */
export const approveClosureInPerson = createServerFn({ method: 'POST' })
  .middleware([requirePermission('attendance.create')])
  .validator((data: unknown) => approveInPersonInput.parse(data))
  .handler(
    async ({
      data,
      context,
    }): Promise<{ presentCount: number; rosterSize: number; approverName: string }> => {
      const service = await db.query.services.findFirst({
        where: eq(services.id, data.serviceId),
        columns: {
          id: true,
          rollClosedAt: true,
          closureRequestedAt: true,
          closureRequestedBy: true,
          closureRequestedHeadcount: true,
        },
      })
      if (!service) throw new Error('That service no longer exists.')
      if (service.rollClosedAt) throw new Error('This attendance is already closed.')
      if (!service.closureRequestedAt) {
        throw new Error('Submit this attendance for approval first.')
      }

      const [attempts] = await db
        .select({ value: count() })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, 'attendance.closure_approval_failed'),
            eq(auditLog.entityId, data.serviceId),
            gte(auditLog.at, new Date(Date.now() - APPROVAL_ATTEMPT_WINDOW_MS)),
          ),
        )
      if ((attempts?.value ?? 0) >= MAX_APPROVAL_ATTEMPTS) {
        throw new Error(
          'Too many failed attempts. Ask the approver to sign in on their own device and approve it from the dashboard.',
        )
      }

      /*
       * Resolve the approver by whichever identifier they gave. Phone numbers
       * are stored E.164, so a locally-typed 0244… has to be normalised or it
       * would never match.
       */
      const typed = data.identifier
      const e164 = toE164(typed)
      const approver = await db.query.user.findFirst({
        where: e164 ? eq(userTable.phoneNumber, e164) : eq(userTable.email, typed.toLowerCase()),
        columns: { id: true, name: true, role: true, banned: true },
      })

      /*
       * One message for "no such account", "wrong password", "deactivated" and
       * "not an approver". Distinguishing them here would turn this dialog into
       * an oracle for who can approve and whether a number has an account —
       * and it is typed on a phone that is, by assumption, not the approver's.
       */
      const refuse = async (reason: string): Promise<never> => {
        await recordAudit({
          actorUserId: context.user.id,
          action: 'attendance.closure_approval_failed',
          entityType: 'service',
          entityId: data.serviceId,
          after: { identifier: typed, reason },
        })
        throw new Error('That is not an account that can approve this, or the password is wrong.')
      }

      if (!approver || approver.banned) return refuse('no-such-account')
      /*
       * The approver's own permissions, resolved from the database — not the
       * caller's. Roles are data now, so "may this person approve?" cannot be
       * answered from a string on their row; it is a question about the roles
       * they currently hold.
       */
      const approverAccess = await resolveAccess(approver.id)
      if (!can(approverAccess.permissions, 'attendance.approve')) {
        return refuse('not-an-approver')
      }

      /*
       * Approving your own submission is not approval. Blocked even for an
       * approver who marked the roll themselves — they should use the direct
       * close, which is honest about being one person's decision.
       */
      if (approver.id === service.closureRequestedBy) {
        return refuse('self-approval')
      }

      const ctx = await auth.$context
      const account = await ctx.internalAdapter.findCredentialAccount(approver.id)
      if (!account?.password) return refuse('no-password-set')

      const valid = await ctx.password.verify({
        hash: account.password,
        password: data.password,
      })
      if (!valid) return refuse('wrong-password')

      const result = await writeClose({
        serviceId: data.serviceId,
        approverUserId: approver.id,
        doorHeadcount: service.closureRequestedHeadcount,
        requestedBy: service.closureRequestedBy,
        approvedInPerson: true,
      })

      return { ...result, approverName: approver.name }
    },
  )

/**
 * Reopen a closed roll. Gated on `attendance:amend`, not `attendance:record`,
 * because absences for this service are already public by now.
 */
export const reopenService = createServerFn({ method: 'POST' })
  .middleware([requirePermission('attendance.update')])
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
      .set({
        rollClosedAt: null,
        rollClosedBy: null,
        /*
         * A reopened roll is open, not pending: the approval it already got
         * applied to numbers that are about to change. Closing it again means
         * submitting again.
         */
        closureRequestedAt: null,
        closureRequestedBy: null,
        closureRequestedHeadcount: null,
        updatedAt: new Date(),
      })
      .where(eq(services.id, data.serviceId))

    await recordAudit({
      actorUserId: context.user.id,
      action: 'attendance.reopened',
      entityType: 'service',
      entityId: data.serviceId,
      before: { rollClosedAt: service.rollClosedAt.toISOString() },
    })

    return { ok: true }
  })

/** One row of the dashboard's approval queue. */
export type PendingApprovalRow = {
  id: string
  date: string
  typeName: string
  requestedAt: string
  /** Null when the submitter's login has since been deleted. */
  requestedByName: string | null
  requestedByMe: boolean
  presentCount: number
  doorHeadcount: number | null
}

/**
 * Rolls submitted and waiting, for the dashboard queue.
 *
 * Returned to approvers so they can act, and to the submitter so they can see
 * their own request is still sitting there — the two reasons anybody needs
 * this list. Everyone else gets an empty array rather than a 403: this feeds a
 * dashboard card that every role loads.
 */
export const fetchPendingApprovals = createServerFn({ method: 'GET' })
  .middleware([authedMiddleware])
  .handler(async ({ context }): Promise<PendingApprovalRow[]> => {
    const isApprover = can(context.permissions, 'attendance.approve')

    const rows = await db
      .select({
        id: services.id,
        date: services.serviceDate,
        typeName: serviceTypes.name,
        requestedAt: services.closureRequestedAt,
        requestedBy: services.closureRequestedBy,
        requestedByName: submitter.name,
        doorHeadcount: services.closureRequestedHeadcount,
        presentCount: presentCountSql(sql`${services.id}`),
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .leftJoin(submitter, eq(submitter.id, services.closureRequestedBy))
      .where(and(isNotNull(services.closureRequestedAt), isNull(services.rollClosedAt)))
      .orderBy(asc(services.closureRequestedAt))
      .limit(20)

    return rows
      .filter((r) => isApprover || r.requestedBy === context.user.id)
      .map((r) => ({
        id: r.id,
        date: r.date,
        typeName: r.typeName,
        /* Non-null by the WHERE clause; drizzle cannot know that. */
        requestedAt: (r.requestedAt ?? new Date()).toISOString(),
        requestedByName: r.requestedByName,
        requestedByMe: r.requestedBy === context.user.id,
        presentCount: Number(r.presentCount),
        doorHeadcount: r.doorHeadcount,
      }))
  })

/**
 * What the dashboard needs to nag about: gatherings left open. An unclosed
 * roll is invisible in every report, so it has to be visible somewhere.
 *
 * Rolls already submitted for approval are excluded — they are waiting on
 * somebody else, and `fetchPendingApprovals` is the card that says so. Listing
 * them here too would read as "you still have work to do" to the person who
 * has just finished theirs.
 */
export const fetchOpenServices = createServerFn({ method: 'GET' })
  .middleware([authedMiddleware])
  .handler(async (): Promise<{ id: string; date: string; typeName: string }[]> => {
    const rows = await db
      .select({ id: services.id, date: services.serviceDate, typeName: serviceTypes.name })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .where(and(isNull(services.rollClosedAt), isNull(services.closureRequestedAt)))
      .orderBy(desc(services.serviceDate))
      .limit(10)
    return rows
  })
