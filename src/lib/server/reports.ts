/**
 * Reports (ARCHITECTURE.md §7).
 *
 * Everything here hangs off one rule, and getting it wrong is how an
 * attendance system starts lying:
 *
 *   A member is absent from a service if they were on the roll on that date,
 *   the service's roll was CLOSED, and no attendance row exists for them.
 *
 * Three consequences that are easy to miss and expensive to get wrong:
 *
 * **1. Unclosed services are not "everyone absent" — they are no data.** Every
 * query here filters on `services.rollClosedAt IS NOT NULL`. A service nobody
 * marked must never contribute a single absence, or one forgotten Sunday
 * flags the whole congregation for follow-up.
 *
 * **2. A member cannot be absent from a service that predates them.** Someone
 * registered this month did not skip last year's services. `eligibleOn()`
 * guards this with `COALESCE(joined_at, created_at::date) <= service_date`.
 * Without it, every new member is born onto the watchlist.
 *
 * **3. Rates are computed against the roll as it was, not as it is.** Closing
 * a roll snapshots `roster_size_at_close` precisely so that a historical
 * percentage does not drift every time somebody is added or merged away.
 *
 * One honest limitation, stated rather than hidden: `members.status` has no
 * history, so a member who is *now* marked relocated is treated as never
 * having been on the roll. That understates past absences slightly and never
 * overstates them, which is the safe direction — it cannot manufacture a
 * follow-up for someone who has left.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { attendance, groups, members, serviceTypes, services, user as userTable } from '@/db/schema'
import { formatServiceDate } from '@/lib/dates'
import { type PermissionSet, can } from '@/lib/permission-catalog'
import { formatPhoneForDisplay } from '@/lib/phone'
import { watchlistData } from '@/lib/server/absence'
import type { WatchlistPayload, WatchlistRow } from '@/lib/server/absence'
import { capturedServiceRoster } from './service-report-data'
import { memberRegistrations } from '@/db/schema'
import { recordAudit } from '@/lib/server/audit'
import { requirePermission } from '@/lib/server/middleware'
import { readSetting } from '@/lib/server/settings'
import { notMerged, byName } from './roster-filters'

/**
 * Was this person on the roll on this date?
 *
 * `joined_at` is the truth when we have it; `created_at` is the fallback for
 * the imported records, which mostly have no join date. Note this is
 * deliberately generous at the boundary (`<=`): someone registered on the
 * morning of a service counts for that service.
 */
function eligibleOn(serviceDateSql: ReturnType<typeof sql>) {
  return sql`coalesce(${members.joinedAt}, ${members.createdAt}::date) <= ${serviceDateSql}`
}

/** Services that may contribute absences: closed, and of a counting type. */
const closedServices = isNotNull(services.rollClosedAt)

/* ------------------------------------------------------------------ */
/* 1. Service summary                                                  */
/* ------------------------------------------------------------------ */

export type ServiceSummary = {
  service: {
    id: string
    date: string
    typeName: string
    title: string | null
    closedAt: string | null
    closedByName: string | null
    doorHeadcount: number | null
    rosterSizeAtClose: number | null
  }
  newRegistrations: number
  historicalLimited: boolean
  present: number
  /** Null when the roll is still open — absence is not knowable yet. */
  absent: number | null
  eligible: number
  firstTimers: number
  attendanceRate: number | null
  byGender: { label: string; present: number }[]
  byStage: { label: string; present: number }[]
  byCell: { cellId: string | null; cellName: string; present: number; eligible: number }[]
}

const serviceIdInput = z.object({ serviceId: z.string().uuid() })

export const fetchServiceSummary = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => serviceIdInput.parse(data))
  .handler(async ({ data }): Promise<ServiceSummary> => {
    const [service] = await db
      .select({
        id: services.id,
        date: services.serviceDate,
        typeName: serviceTypes.name,
        title: services.title,
        closedAt: services.rollClosedAt,
        closedByName: userTable.name,
        doorHeadcount: services.doorHeadcount,
        rosterSizeAtClose: services.rosterSizeAtClose,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .leftJoin(userTable, eq(userTable.id, services.rollClosedBy))
      .where(eq(services.id, data.serviceId))
      .limit(1)

    if (!service) throw new Error('That service no longer exists.')

    const registrationRows = await db
      .select({ value: count() })
      .from(memberRegistrations)
      .where(eq(memberRegistrations.serviceId, data.serviceId))
    const newRegistrations = registrationRows[0]?.value ?? 0
    const captured = service.closedAt ? await capturedServiceRoster(data.serviceId) : null
    if (captured) {
      const presentRows = captured.rows.filter((r) => r.present)
      const eligibleRows = captured.rows.filter((r) => r.eligible)
      const tally = (values: (string | null)[]) => {
        const counts = new Map<string, number>()
        for (const value of values) {
          const label = value?.replaceAll('_', ' ') ?? 'Not recorded'
          counts.set(label, (counts.get(label) ?? 0) + 1)
        }
        return [...counts].map(([label, present]) => ({ label, present }))
      }
      const cellIds = [...new Set(captured.rows.map((r) => r.cellId))]
      return {
        service: { ...service, closedAt: service.closedAt?.toISOString() ?? null },
        newRegistrations,
        historicalLimited: !captured.historyComplete,
        present: presentRows.length,
        eligible: eligibleRows.length,
        absent: eligibleRows.filter((r) => !r.present).length,
        firstTimers: presentRows.filter((r) => r.membershipStage === 'first_timer').length,
        attendanceRate: eligibleRows.length
          ? eligibleRows.filter((r) => r.present).length / eligibleRows.length
          : null,
        byGender: tally(presentRows.map((r) => r.gender)),
        byStage: tally(presentRows.map((r) => r.membershipStage)),
        byCell: cellIds.map((cellId) => ({
          cellId,
          cellName: captured.rows.find((r) => r.cellId === cellId)?.cellName ?? 'No cell',
          present: presentRows.filter((r) => r.cellId === cellId).length,
          eligible: eligibleRows.filter((r) => r.cellId === cellId).length,
        })),
      }
    }
    const dateSql = sql`${service.date}::date`
    const onRoll = and(notMerged, eq(members.status, 'active'), eligibleOn(dateSql))

    const [presentRows, eligibleRows, cellRows] = await Promise.all([
      db
        .select({
          gender: members.gender,
          stage: members.membershipStage,
          cellId: members.primaryCellId,
        })
        .from(attendance)
        .innerJoin(members, eq(members.id, attendance.memberId))
        .where(and(eq(attendance.serviceId, data.serviceId), notMerged)),

      db.select({ value: count() }).from(members).where(onRoll),

      db
        .select({
          cellId: members.primaryCellId,
          cellName: groups.name,
          eligible: count(),
        })
        .from(members)
        .leftJoin(groups, eq(groups.id, members.primaryCellId))
        .where(onRoll)
        .groupBy(members.primaryCellId, groups.name),
    ])

    const present = presentRows.length
    const eligible = eligibleRows[0]?.value ?? 0
    const closed = service.closedAt !== null

    const tally = <T extends string | null>(
      rows: { k: T }[],
      labels: Record<string, string>,
      fallback: string,
    ) => {
      const counts = new Map<string, number>()
      for (const r of rows) {
        const key = r.k === null ? fallback : (labels[r.k] ?? r.k)
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      return [...counts]
        .map(([label, n]) => ({ label, present: n }))
        .toSorted((a, b) => b.present - a.present)
    }

    const presentByCell = new Map<string, number>()
    for (const r of presentRows) {
      const key = r.cellId ?? '__none__'
      presentByCell.set(key, (presentByCell.get(key) ?? 0) + 1)
    }

    /*
     * The denominator is the snapshot taken at close when we have one, so a
     * published percentage does not move as the roster changes afterwards.
     * Falling back to today's count is only for rolls closed before this
     * column existed.
     */
    const denominator = service.rosterSizeAtClose ?? eligible

    return {
      service: {
        id: service.id,
        date: service.date,
        typeName: service.typeName,
        title: service.title,
        closedAt: service.closedAt?.toISOString() ?? null,
        closedByName: service.closedByName,
        doorHeadcount: service.doorHeadcount,
        rosterSizeAtClose: service.rosterSizeAtClose,
      },
      newRegistrations,
      historicalLimited: true,
      present,
      absent: closed ? Math.max(eligible - present, 0) : null,
      eligible,
      firstTimers: presentRows.filter((r) => r.stage === 'first_timer').length,
      attendanceRate: closed && denominator > 0 ? present / denominator : null,
      byGender: tally(
        presentRows.map((r) => ({ k: r.gender })),
        { male: 'Male', female: 'Female' },
        'Not recorded',
      ),
      byStage: tally(
        presentRows.map((r) => ({ k: r.stage })),
        {
          first_timer: 'First timer',
          visitor: 'Visitor',
          regular: 'Regular',
          member: 'Member',
        },
        'Unknown',
      ),
      byCell: cellRows
        .map((c) => ({
          cellId: c.cellId,
          cellName: c.cellName ?? 'No cell',
          present: presentByCell.get(c.cellId ?? '__none__') ?? 0,
          eligible: c.eligible,
        }))
        .toSorted((a, b) => b.eligible - a.eligible),
    }
  })

/* ------------------------------------------------------------------ */
/* 2. Absentee list                                                    */
/* ------------------------------------------------------------------ */

export type AbsenteeRow = {
  id: string
  displayName: string
  cellName: string | null
  leaderName: string | null
  phoneE164: string | null
  membershipStage: string
}

/**
 * Who to follow up, and whose job it is.
 *
 * Refuses on an open roll rather than returning the whole roster: an open roll
 * means "not marked yet", and handing someone a 900-name follow-up list would
 * be actively harmful.
 *
 * ## Absence belongs to the DAY, not to one service
 *
 * This list used to be per service, and that made it actively misleading. A
 * man who comes to first service every week and goes home is not an absentee
 * from second service — he was in church that morning. Calling him one puts
 * him on a follow-up list and eventually gets him a message asking where he
 * was, which is worse than sending nothing: it tells a faithful member that
 * nobody noticed he was there.
 *
 * The watchlist already took this view — `absence.anySundayServiceCounts`
 * collapses both Sunday services into one occasion precisely "so switching
 * services never flags anyone". The two features now agree, which is the
 * point: one rule, so the follow-up list and the streak cannot disagree about
 * who went missing.
 *
 * So: present stays a property of a service (you need it for the door
 * headcount and to see which service is growing), and absent is a property of
 * the day. Someone is absent only if they were marked at NO qualifying
 * gathering that date.
 *
 * Gatherings that do not count toward the absence streak — midweek, prayer
 * meeting — are excluded for the same reason the watchlist excludes them:
 * somebody who simply never attends prayer meeting has not gone missing. If
 * the service being asked about is itself one of those, it is treated alone,
 * because there is no "day" of such gatherings to speak of.
 */
export type AbsenteePayload = {
  serviceLabel: string
  absentees: AbsenteeRow[]
  canSeeContacts: boolean
  /** The date this covers, and every gathering counted toward it. */
  date: string
  countedServices: { id: string; typeName: string }[]
  /** True when the day holds more than one counting gathering. */
  combinesServices: boolean
}

/*
 * The query, separated from the server function so the PDF export runs the
 * EXACT same code path. A printed attendance record that disagrees with the
 * screen is worse than no printout at all — these get disputed.
 */
async function absenteeData(
  permissions: PermissionSet,
  data: { serviceId: string },
): Promise<AbsenteePayload> {
  const [service] = await db
    .select({
      date: services.serviceDate,
      typeName: serviceTypes.name,
      closedAt: services.rollClosedAt,
      counts: serviceTypes.countsTowardAbsenceStreak,
    })
    .from(services)
    .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
    .where(eq(services.id, data.serviceId))
    .limit(1)

  if (!service) throw new Error('That service no longer exists.')

  /*
   * Every counting gathering on the same date, not just the one asked for.
   * A non-counting gathering (midweek, prayer) has no "day" to belong to and
   * is answered on its own, so asking about it still gives a usable list.
   */
  /*
   * One policy, read from one setting.
   *
   * `absence.anySundayServiceCounts` is what the watchlist already consults
   * to decide whether both Sunday services are one occasion. If an
   * administrator turns it off — because the two services are genuinely
   * different congregations rather than the same people choosing a time —
   * then the absentee list must not keep collapsing them, or the follow-up
   * list and the streak would disagree about the same Sunday. That
   * disagreement is the whole reason this change exists.
   */
  const collapseByDate = await readSetting<boolean>('absence.anySundayServiceCounts', true)
  const sameDay =
    service.counts && collapseByDate
      ? await db
          .select({
            id: services.id,
            typeName: serviceTypes.name,
            closedAt: services.rollClosedAt,
          })
          .from(services)
          .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
          .where(
            and(
              eq(services.serviceDate, service.date),
              eq(serviceTypes.countsTowardAbsenceStreak, true),
            ),
          )
          .orderBy(asc(serviceTypes.sortOrder))
      : [{ id: data.serviceId, typeName: service.typeName, closedAt: service.closedAt }]

  /*
   * One open roll on the day means the day is not marked yet. Naming it is
   * the difference between a dead end and a next step.
   */
  const open = sameDay.filter((s) => !s.closedAt)
  if (open.length > 0)
    throw new Error(
      sameDay.length === 1
        ? 'This attendance has not been closed yet, so nobody counts as absent. Close it first.'
        : `Absence is counted for the whole day, and ${open
            .map((s) => s.typeName)
            .join(' and ')} ${open.length === 1 ? 'is' : 'are'} not closed yet. Close ${
            open.length === 1 ? 'it' : 'them'
          } first.`,
    )

  const canSeeContacts = can(permissions, 'members.read.phone')
  const serviceIds = sameDay.map((s) => s.id)
  const shared = {
    date: service.date,
    countedServices: sameDay.map((s) => ({ id: s.id, typeName: s.typeName })),
    combinesServices: sameDay.length > 1,
    serviceLabel:
      sameDay.length > 1
        ? `${sameDay.map((s) => s.typeName).join(' and ')} · ${service.date}`
        : `${service.typeName} · ${service.date}`,
    canSeeContacts,
  }

  /*
   * Eligibility is frozen where a capture exists, and presence is the UNION
   * across the day: somebody eligible at either service and present at either
   * is not absent.
   *
   * A day can be MIXED — one gathering closed before reporting capture
   * existed and its same-date neighbour after. Falling back to the legacy
   * query for the whole day in that case would throw away the capture we do
   * have and reconstruct that service's roll from today's profiles, which is
   * exactly the "never manufacture an absent list from current profiles" rule
   * this file is built around. So captures are used wherever they exist, and
   * the legacy reconstruction covers only the gatherings that have none.
   */
  const captures = await Promise.all(serviceIds.map((id) => capturedServiceRoster(id)))
  const captured = captures.filter((capture) => capture !== null)
  if (captured.length > 0) {
    const present = new Set<string>()
    const eligible = new Map<string, AbsenteeRow>()
    for (const capture of captured)
      for (const row of capture.rows) {
        if (row.present) present.add(row.memberId)
        if (row.eligible && !eligible.has(row.memberId))
          eligible.set(row.memberId, {
            id: row.memberId,
            displayName: row.displayName,
            cellName: row.cellName,
            leaderName: null,
            phoneE164: canSeeContacts ? row.phoneE164 : null,
            membershipStage: row.membershipStage,
          })
      }
    if (captured.length < serviceIds.length) {
      /*
       * The uncaptured gatherings on this day, reconstructed the legacy way:
       * who is on the roll today and was on it then, plus whoever is marked
       * present at them. Presence always wins over a reconstructed roll —
       * being marked present is a fact, eligibility here is an inference.
       */
      const [legacyRoll, markedPresent] = await Promise.all([
        db
          .select({
            id: members.id,
            displayName: members.displayName,
            cellName: groups.name,
            leaderName: sql<string | null>`leader.display_name`,
            phoneE164: members.phoneE164,
            membershipStage: members.membershipStage,
          })
          .from(members)
          .leftJoin(groups, eq(groups.id, members.primaryCellId))
          .leftJoin(sql`${members} as leader`, sql`leader.id = ${groups.leaderMemberId}`)
          .where(
            and(notMerged, eq(members.status, 'active'), eligibleOn(sql`${service.date}::date`)),
          ),
        db
          .select({ memberId: attendance.memberId, mergedIntoId: members.mergedIntoId })
          .from(attendance)
          .innerJoin(members, eq(members.id, attendance.memberId))
          .where(inArray(attendance.serviceId, serviceIds)),
      ])
      /*
       * Follow merges before combining with the captures.
       *
       * A capture stores presence against the SURVIVING member id
       * (capturedServiceRoster canonicalises), while a raw attendance row
       * still carries the tombstoned one. Adding the tombstone id to the same
       * set would leave the survivor looking absent from a day they attended
       * — a merged duplicate turning a present member into a follow-up call.
       *
       * The chain is walked rather than followed one hop, because a record
       * merged twice points at a record that was itself merged. The seen-set
       * stops a cycle that should not exist but must not hang if it does.
       */
      const mergedInto = new Map(
        (
          await db
            .select({ id: members.id, mergedIntoId: members.mergedIntoId })
            .from(members)
            .where(isNotNull(members.mergedIntoId))
        ).map((row) => [row.id, row.mergedIntoId]),
      )
      const canonical = (id: string) => {
        const seen = new Set<string>()
        let current = id
        while (mergedInto.get(current) && !seen.has(current)) {
          seen.add(current)
          current = mergedInto.get(current) ?? current
        }
        return current
      }
      for (const row of markedPresent) present.add(canonical(row.memberId))
      for (const row of legacyRoll)
        if (!eligible.has(row.id))
          eligible.set(row.id, {
            ...row,
            leaderName: row.leaderName,
            phoneE164: canSeeContacts ? row.phoneE164 : null,
          })
    }
    return {
      ...shared,
      absentees: [...eligible.values()]
        .filter((row) => !present.has(row.id))
        .sort((a, b) =>
          a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }),
        ),
    }
  }

  const rows = await db
    .select({
      id: members.id,
      displayName: members.displayName,
      cellName: groups.name,
      leaderName: sql<string | null>`leader.display_name`,
      phoneE164: members.phoneE164,
      membershipStage: members.membershipStage,
    })
    .from(members)
    .leftJoin(groups, eq(groups.id, members.primaryCellId))
    .leftJoin(sql`${members} as leader`, sql`leader.id = ${groups.leaderMemberId}`)
    .where(
      and(
        notMerged,
        eq(members.status, 'active'),
        eligibleOn(sql`${service.date}::date`),
        /*
         * Absent from the whole day: no attendance row at ANY of the day's
         * counting gatherings, AND none belonging to a record since merged
         * into this one.
         *
         * The merge arm is not decoration. A merge is soft, so the duplicate
         * keeps its attendance rows; without following them, a person whose
         * duplicate was marked present appears on the follow-up list for a
         * day they attended. The recursion walks the chain, because a record
         * merged twice points at one that was itself merged.
         *
         * `sql.join` rather than interpolating the array, which would bind it
         * as one value and silently match nothing.
         */
        sql`not exists (
              with recursive merged_in(id) as (
                select ${members.id}
                union
                select m.id from ${members} m
                  join merged_in on m.merged_into_id = merged_in.id
              )
              select 1 from ${attendance}
              where ${attendance.memberId} in (select id from merged_in)
                and ${attendance.serviceId} in (${sql.join(
                  serviceIds.map((id) => sql`${id}::uuid`),
                  sql`, `,
                )})
            )`,
      ),
    )
    .orderBy(asc(groups.name), asc(byName))

  return {
    ...shared,
    absentees: rows.map((r) => ({
      ...r,
      /* Redacted server-side, as everywhere else. */
      phoneE164: canSeeContacts ? r.phoneE164 : null,
    })),
  }
}

export const fetchAbsentees = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => serviceIdInput.parse(data))
  .handler(({ data, context }) => absenteeData(context.permissions, data))

/* ------------------------------------------------------------------ */
/* 3. Consecutive-absence watchlist — the flagging feature             */
/*                                                                     */
/* The rule itself lives in absence.ts, which explains why. Re-exported */
/* as types only so existing importers keep working.                   */
/* ------------------------------------------------------------------ */

export type { WatchlistPayload, WatchlistRow }

const watchlistInput = z
  .object({ threshold: z.number().int().min(1).max(20).nullable().default(null) })
  .default({ threshold: null })

export const fetchWatchlist = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => watchlistInput.parse(data ?? {}))
  .handler(({ data, context }) => watchlistData(context.permissions, data))

/* ------------------------------------------------------------------ */
/* 4. Attendance trend                                                 */
/* ------------------------------------------------------------------ */

export type TrendPoint = {
  serviceId: string
  date: string
  typeName: string
  present: number
  doorHeadcount: number | null
  rosterSize: number | null
  rate: number | null
}

const trendInput = z
  .object({
    serviceTypeId: z.string().uuid().nullable().default(null),
    limit: z.number().int().min(4).max(104).default(26),
  })
  .default({ serviceTypeId: null, limit: 26 })

export const fetchAttendanceTrend = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => trendInput.parse(data ?? {}))
  .handler(
    async ({ data }): Promise<{ points: TrendPoint[]; types: { id: string; name: string }[] }> => {
      const [rows, types] = await Promise.all([
        db
          .select({
            serviceId: services.id,
            date: services.serviceDate,
            typeName: serviceTypes.name,
            doorHeadcount: services.doorHeadcount,
            rosterSize: services.rosterSizeAtClose,
            present: sql<number>`(
              select count(*) from ${attendance} where ${attendance.serviceId} = ${services.id}
            )`.mapWith(Number),
          })
          .from(services)
          .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
          .where(
            data.serviceTypeId
              ? and(closedServices, eq(services.serviceTypeId, data.serviceTypeId))
              : closedServices,
          )
          .orderBy(desc(services.serviceDate))
          .limit(data.limit),

        db
          .select({ id: serviceTypes.id, name: serviceTypes.name })
          .from(serviceTypes)
          .orderBy(asc(serviceTypes.sortOrder)),
      ])

      /* Oldest first, because a trend reads left to right. */
      const points = rows.toReversed().map((r) => ({
        ...r,
        rate: r.rosterSize && r.rosterSize > 0 ? r.present / r.rosterSize : null,
      }))

      return { points, types }
    },
  )

/* ------------------------------------------------------------------ */
/* 5. Member history                                                   */
/* ------------------------------------------------------------------ */

export type MemberHistoryEntry = {
  serviceId: string
  date: string
  typeName: string
  present: boolean
  counts: boolean
}

export const fetchMemberHistory = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => z.object({ memberId: z.string().uuid() }).parse(data))
  .handler(
    async ({
      data,
    }): Promise<{
      displayName: string
      entries: MemberHistoryEntry[]
      attendedCount: number
      eligibleCount: number
      rate: number | null
      currentStreakMissed: number
    }> => {
      const member = await db.query.members.findFirst({
        where: eq(members.id, data.memberId),
        columns: { displayName: true, joinedAt: true, createdAt: true },
      })
      if (!member) throw new Error('That member no longer exists.')

      const onRollFrom = member.joinedAt ?? member.createdAt.toISOString().slice(0, 10)

      const rows = await db
        .select({
          serviceId: services.id,
          date: services.serviceDate,
          typeName: serviceTypes.name,
          counts: serviceTypes.countsTowardAbsenceStreak,
          presentId: attendance.id,
          closedAt: services.rollClosedAt,
          /* Orders the gatherings WITHIN a date: first service, then second. */
          sortOrder: serviceTypes.sortOrder,
        })
        .from(services)
        .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
        .leftJoin(
          attendance,
          and(eq(attendance.serviceId, services.id), eq(attendance.memberId, data.memberId)),
        )
        /*
         * Open rolls come back too, and are partitioned below rather than
         * fetched separately: a second query is a second snapshot, and a roll
         * closing between the two would be missing from both the open list
         * and the closed one, so its date would quietly count as a complete
         * occasion nobody attended.
         */
        .where(gte(services.serviceDate, onRollFrom))
        /*
         * Date, then the gathering's place within that date. Without the
         * second key two same-date services tie, and Postgres may return them
         * in either order — which decides, arbitrarily, where a streak stops
         * when gatherings are counted separately.
         */
        .orderBy(desc(services.serviceDate), desc(serviceTypes.sortOrder))
        /*
         * Wide enough that open rolls cannot shorten the closed history.
         * Both kinds of row share this budget, so a church carrying a backlog
         * of unclosed gatherings would otherwise return fewer than the 60
         * closed entries the profile shows — and compute its attendance rate
         * from the shorter list. A few hundred rows of (id, date, flag) is
         * cheap; a silently shorter history is not.
         */
        .limit(300)

      /*
       * A date is only readable once every qualifying gathering on it is
       * closed. With first service closed and second still being marked,
       * somebody who came to second service looks absent for the whole day —
       * and would be charged a miss for a morning the roll has not finished
       * recording. An unmarked roll is "not recorded yet", never "absent", so
       * an incomplete date is skipped: it neither counts as a miss nor ends
       * the streak behind it.
       */
      const collapseByDate = await readSetting<boolean>('absence.anySundayServiceCounts', true)
      const incomplete = new Set(
        collapseByDate
          ? rows.filter((r) => r.closedAt === null && r.counts).map((r) => r.date)
          : [],
      )
      const closed = rows.filter((r) => r.closedAt !== null)
      /* The displayed history: closed gatherings, newest first. */
      const entries = closed.slice(0, 60).map((r) => ({
        serviceId: r.serviceId,
        date: r.date,
        typeName: r.typeName,
        present: r.presentId !== null,
        counts: r.counts,
      }))

      const attendedCount = entries.filter((e) => e.present).length
      /*
       * The streak is counted in DAYS, not services — the same rule the
       * watchlist and the absentee list use.
       *
       * Counting services would charge somebody who comes to first service
       * and goes home with a miss for second service, every single week: his
       * profile would read "missed 4 in a row" for a month in which he was in
       * church every Sunday. Two services on one date are one occasion, and a
       * person who was at either of them was in church.
       *
       * It is built from every closed gathering fetched, NOT from the 60 the
       * screen shows. The display window is a display decision; measuring the
       * streak through it would cut a long absence short the moment somebody
       * had enough recent services to fill the list.
       *
       * ...unless `absence.anySundayServiceCounts` is off, in which case each
       * gathering is its own occasion and the profile must say so too. The
       * key below is the service rather than the date, so the profile, the
       * watchlist and the absentee list all answer the same question the same
       * way — which is the entire point of this change.
       */
      /*
       * `closed` already arrives newest-first, by date and then by the
       * gathering's place within that date, so insertion order IS the order
       * the streak walks. A Map preserves it.
       *
       * Deliberately not re-sorted here: sorting by the key would order uuids
       * at random in per-gathering mode, and sorting by date alone leaves two
       * same-date gatherings tied — either way the streak stops at whichever
       * "attended" the comparator happened to reach first, which is a silent
       * undercount and the failure this area keeps producing.
       */
      const occasions = new Map<string, { date: string; present: boolean }>()
      for (const r of closed) {
        if (!r.counts) continue
        const key = collapseByDate ? r.date : r.serviceId
        const before = occasions.get(key)
        occasions.set(key, {
          date: r.date,
          present: (before?.present ?? false) || r.presentId !== null,
        })
      }
      let streak = 0
      for (const occasion of occasions.values()) {
        if (incomplete.has(occasion.date)) continue
        if (occasion.present) break
        streak += 1
      }

      return {
        displayName: member.displayName,
        entries,
        attendedCount,
        eligibleCount: entries.length,
        rate: entries.length > 0 ? attendedCount / entries.length : null,
        currentStreakMissed: streak,
      }
    },
  )

/* ------------------------------------------------------------------ */
/* 6. Group comparison                                                 */
/* ------------------------------------------------------------------ */

export type GroupComparisonRow = {
  cellId: string | null
  cellName: string
  leaderName: string | null
  rosterSize: number
  /** Average present per closed service considered. */
  averagePresent: number
  rate: number | null
}

const groupComparisonInput = z
  .object({ lastNServices: z.number().int().min(1).max(26).default(8) })
  .default({ lastNServices: 8 })

export const fetchGroupComparison = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => groupComparisonInput.parse(data ?? {}))
  .handler(
    async ({ data }): Promise<{ rows: GroupComparisonRow[]; servicesConsidered: number }> => {
      const recent = await db
        .select({ id: services.id })
        .from(services)
        .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
        .where(and(closedServices, eq(serviceTypes.countsTowardAbsenceStreak, true)))
        .orderBy(desc(services.serviceDate))
        .limit(data.lastNServices)

      const serviceIds = recent.map((r) => r.id)

      const rosterRows = await db
        .select({
          cellId: members.primaryCellId,
          cellName: groups.name,
          leaderName: sql<string | null>`leader.display_name`,
          rosterSize: count(),
        })
        .from(members)
        .leftJoin(groups, eq(groups.id, members.primaryCellId))
        .leftJoin(sql`${members} as leader`, sql`leader.id = ${groups.leaderMemberId}`)
        .where(and(notMerged, eq(members.status, 'active')))
        .groupBy(members.primaryCellId, groups.name, sql`leader.display_name`)

      if (serviceIds.length === 0) {
        return {
          servicesConsidered: 0,
          rows: rosterRows.map((r) => ({
            cellId: r.cellId,
            cellName: r.cellName ?? 'No cell',
            leaderName: r.leaderName,
            rosterSize: r.rosterSize,
            averagePresent: 0,
            rate: null,
          })),
        }
      }

      const presenceRows = await db
        .select({ cellId: members.primaryCellId, total: count() })
        .from(attendance)
        .innerJoin(members, eq(members.id, attendance.memberId))
        .where(and(inArray(attendance.serviceId, serviceIds), notMerged))
        .groupBy(members.primaryCellId)

      const totalByCell = new Map(presenceRows.map((p) => [p.cellId ?? '__none__', p.total]))

      const rows = rosterRows
        .map((r) => {
          const total = totalByCell.get(r.cellId ?? '__none__') ?? 0
          const averagePresent = total / serviceIds.length
          return {
            cellId: r.cellId,
            cellName: r.cellName ?? 'No cell',
            leaderName: r.leaderName,
            rosterSize: r.rosterSize,
            averagePresent,
            rate: r.rosterSize > 0 ? averagePresent / r.rosterSize : null,
          }
        })
        .toSorted((a, b) => (a.rate ?? -1) - (b.rate ?? -1))

      return { rows, servicesConsidered: serviceIds.length }
    },
  )

/* ------------------------------------------------------------------ */
/* 7. Birthdays by month                                               */
/* ------------------------------------------------------------------ */

export type BirthdayRow = {
  id: string
  displayName: string
  cellName: string | null
  phoneE164: string | null
}

const birthdayInput = z
  .object({ month: z.number().int().min(1).max(12).nullable().default(null) })
  .default({ month: null })

/** Replaces the twelve hand-maintained spreadsheet tabs. */
export const fetchBirthdays = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => birthdayInput.parse(data ?? {}))
  .handler(
    async ({
      data,
      context,
    }): Promise<{
      month: number
      rows: BirthdayRow[]
      countByMonth: number[]
      missingBirthMonth: number
      canSeeContacts: boolean
    }> => {
      const month = data.month ?? new Date().getMonth() + 1
      const onRoll = and(notMerged, eq(members.status, 'active'))

      const [rows, byMonth, missing] = await Promise.all([
        db
          .select({
            id: members.id,
            displayName: members.displayName,
            cellName: groups.name,
            phoneE164: members.phoneE164,
          })
          .from(members)
          .leftJoin(groups, eq(groups.id, members.primaryCellId))
          .where(and(onRoll, eq(members.birthMonth, month)))
          .orderBy(asc(byName)),

        db
          .select({ month: members.birthMonth, value: count() })
          .from(members)
          .where(and(onRoll, isNotNull(members.birthMonth)))
          .groupBy(members.birthMonth),

        db
          .select({ value: count() })
          .from(members)
          .where(and(onRoll, isNull(members.birthMonth))),
      ])

      const countByMonth = Array.from({ length: 12 }, (_, i) => {
        return byMonth.find((b) => b.month === i + 1)?.value ?? 0
      })

      const canSeeContacts = can(context.permissions, 'members.read.phone')

      return {
        month,
        rows: rows.map((r) => ({ ...r, phoneE164: canSeeContacts ? r.phoneE164 : null })),
        countByMonth,
        missingBirthMonth: missing[0]?.value ?? 0,
        canSeeContacts,
      }
    },
  )

/*
 * The matching React Query options are in src/lib/queries/reports.ts, not
 * here: this module must export server functions and types only, or a route
 * importing one would evaluate the whole file — schema, pdfkit and all — in
 * the browser (CLAUDE.md §1).
 */

/* ------------------------------------------------------------------ */
/* PDF export                                                          */
/* ------------------------------------------------------------------ */

/**
 * PDFs are built on the server and handed back as base64 for the browser to
 * save.
 *
 * Base64 rather than a streamed file download, deliberately: these reports are
 * a few hundred kilobytes at most, and going through a server *function*
 * rather than a public route means the existing capability middleware
 * authorises the export — including the contact-detail redaction, which is
 * applied by the shared query before the PDF ever sees a phone number. A
 * public download route would have needed its own parallel authorisation, and
 * that is exactly the kind of duplication that eventually diverges.
 */
export type PdfPayload = { filename: string; base64: string; byteLength: number }

export const downloadWatchlistPdf = createServerFn({ method: 'POST' })
  .middleware([requirePermission('reports.export')])
  .validator((data: unknown) => watchlistInput.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<PdfPayload> => {
    const { renderTablePdf, pdfFilename } = await import('@/lib/server/pdf')
    const payload = await watchlistData(context.permissions, data)

    const title = 'Absence watchlist'
    const buffer = await renderTablePdf({
      title,
      subtitle: `People who have missed ${payload.threshold} or more qualifying gatherings in a row.`,
      notes: [
        `Measured over the last ${payload.occasionsConsidered} closed ${
          payload.occasionsConsidered === 1 ? 'occasion' : 'occasions'
        } that count toward the streak.`,
        payload.anySundayCounts
          ? 'Both Sunday services on the same date count as one occasion. Midweek and prayer meetings are excluded.'
          : 'Each service counts separately. Midweek and prayer meetings are excluded.',
        'Nobody is counted absent from a gathering held before they joined.',
      ],
      columns: [
        { header: 'Name', width: '*' },
        { header: 'Cell', width: 'auto' },
        { header: 'Leader', width: 'auto' },
        ...(payload.canSeeContacts ? [{ header: 'Phone', width: 'auto' as const }] : []),
        { header: 'Last seen', width: 'auto' },
        { header: 'Missed', width: 'auto', align: 'right' as const },
      ],
      /* Formatted the way the app shows them on screen — a printed sheet that
         reads +233542720170 is harder to dial from than 054 272 0170. */
      rows: payload.rows.map((r) => [
        r.displayName,
        r.cellName,
        r.leaderName,
        ...(payload.canSeeContacts
          ? [r.phoneE164 ? formatPhoneForDisplay(r.phoneE164) : null]
          : []),
        r.lastSeenDate ? formatServiceDate(r.lastSeenDate) : 'Never',
        r.missedCount,
      ]),
      generatedBy: context.user.name,
      emptyMessage: `Nobody has missed ${payload.threshold} or more in a row.`,
    })

    /*
     * Logged because this leaves the building. The sheet carries hundreds of
     * members' names and, for anyone with `member:read:phone`, their phone
     * numbers — a data export under Ghana's Data Protection Act, and the one
     * action here that cannot be undone once the file exists. Record WHAT went
     * out and HOW MUCH, never the contents.
     */
    await recordAudit({
      actorUserId: context.user.id,
      action: 'report.exported',
      entityType: 'report_export',
      entityId: 'watchlist',
      after: {
        report: 'Absence watchlist',
        rows: payload.rows.length,
        includedPhoneNumbers: payload.canSeeContacts,
        threshold: payload.threshold,
      },
    })

    return {
      filename: pdfFilename(title),
      base64: buffer.toString('base64'),
      byteLength: buffer.byteLength,
    }
  })

export const downloadAbsenteesPdf = createServerFn({ method: 'POST' })
  .middleware([requirePermission('reports.export')])
  .validator((data: unknown) => serviceIdInput.parse(data))
  .handler(async ({ data, context }): Promise<PdfPayload> => {
    const { renderTablePdf, pdfFilename } = await import('@/lib/server/pdf')
    const payload = await absenteeData(context.permissions, data)

    const title = `Absentees — ${payload.serviceLabel}`
    const buffer = await renderTablePdf({
      title: 'Absentee list',
      subtitle: payload.serviceLabel,
      notes: [
        payload.combinesServices
          ? `Everyone active and on the roll who was not marked present at ANY gathering on ${formatServiceDate(payload.date)}: ${payload.countedServices.map((s) => s.typeName).join(', ')}.`
          : 'Everyone active and on the roll who was not marked present at this gathering.',
        ...(payload.combinesServices
          ? [
              'Somebody who attended only one of the day’s services is not an absentee — they were in church. Midweek and prayer meetings are not counted.',
            ]
          : []),
        'Grouped by cell, so follow-up can be handed to whoever leads it.',
      ],
      columns: [
        { header: 'Name', width: '*' },
        { header: 'Cell', width: 'auto' },
        { header: 'Leader', width: 'auto' },
        ...(payload.canSeeContacts ? [{ header: 'Phone', width: 'auto' as const }] : []),
        { header: 'Stage', width: 'auto' },
      ],
      rows: payload.absentees.map((r) => [
        r.displayName,
        r.cellName,
        r.leaderName,
        ...(payload.canSeeContacts
          ? [r.phoneE164 ? formatPhoneForDisplay(r.phoneE164) : null]
          : []),
        r.membershipStage.replaceAll('_', ' '),
      ]),
      generatedBy: context.user.name,
      emptyMessage: 'Everybody on the roll was marked present.',
    })

    // See the note on downloadWatchlistPdf: this is a data export.
    await recordAudit({
      actorUserId: context.user.id,
      action: 'report.exported',
      entityType: 'report_export',
      entityId: data.serviceId,
      after: {
        report: 'Absentee list',
        gathering: payload.serviceLabel,
        rows: payload.absentees.length,
        includedPhoneNumbers: payload.canSeeContacts,
      },
    })

    return {
      filename: pdfFilename(title),
      base64: buffer.toString('base64'),
      byteLength: buffer.byteLength,
    }
  })

/* ------------------------------------------------------------------ */
/* 8. Missing birthdays — a worklist, not a report                     */
/* ------------------------------------------------------------------ */

export type MissingBirthdayRow = {
  id: string
  displayName: string
  cellId: string | null
  cellName: string | null
  /** The month, when that much is known. Shows what is still missing: the day. */
  birthMonth: number | null
  phoneE164: string | null
}

/**
 * One page is 50. Large enough that a cell is usually one page, small enough
 * that the payload — names and phone numbers of real people — stays modest on
 * a phone connection.
 */
export const MISSING_BIRTHDAYS_PAGE_SIZE = 50

const missingBirthdaysInput = z
  .object({
    cellId: z.string().uuid().nullable().default(null),
    page: z.number().int().min(1).default(1),
  })
  .default({ cellId: null, page: 1 })

/**
 * Who we know a birth month for but not the day.
 *
 * A worklist rather than a report: the output is a list of people to go and
 * ask, which is why it is filterable by cell — a leader can be handed their
 * own dozen rather than a page of 910 names (DECISIONS.md §3).
 *
 * Deliberately ordered month-known-first. Somebody who already has a birth
 * month needs one question ("which day in March?"); somebody with nothing
 * needs a conversation. Putting the cheap wins at the top is what makes this
 * list get worked through rather than abandoned.
 */
export const fetchMissingBirthdays = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => missingBirthdaysInput.parse(data ?? {}))
  .handler(
    async ({
      data,
      context,
    }): Promise<{
      rows: MissingBirthdayRow[]
      cells: { id: string; name: string }[]
      /** Active members with a date, out of all active members. */
      withDate: number
      total: number
      /** How many match the current filter — the number being paged through. */
      matching: number
      page: number
      pageSize: number
      canSeeContacts: boolean
    }> => {
      const onRoll = and(notMerged, eq(members.status, 'active'))
      const filtered = and(
        onRoll,
        isNull(members.birthDay),
        ...(data.cellId ? [eq(members.primaryCellId, data.cellId)] : []),
      )

      const [rows, cellRows, [withDate], [total], [matching]] = await Promise.all([
        db
          .select({
            id: members.id,
            displayName: members.displayName,
            cellId: members.primaryCellId,
            cellName: groups.name,
            birthMonth: members.birthMonth,
            phoneE164: members.phoneE164,
          })
          .from(members)
          .leftJoin(groups, eq(groups.id, members.primaryCellId))
          .where(filtered)
          /*
           * `members.id` breaks ties. Without it two people with the same
           * birth month and the same name have no defined order, and Postgres
           * is free to return them differently between pages — which shows up
           * as somebody appearing twice, or not at all, when you page through.
           */
          .orderBy(desc(members.birthMonth), asc(byName), asc(members.id))
          .limit(MISSING_BIRTHDAYS_PAGE_SIZE)
          .offset((data.page - 1) * MISSING_BIRTHDAYS_PAGE_SIZE),

        db
          .select({ id: groups.id, name: groups.name })
          .from(groups)
          .where(and(eq(groups.type, 'cell'), eq(groups.isActive, true)))
          .orderBy(asc(groups.name)),

        db
          .select({ value: count() })
          .from(members)
          .where(and(onRoll, isNotNull(members.birthDay))),

        db.select({ value: count() }).from(members).where(onRoll),

        db.select({ value: count() }).from(members).where(filtered),
      ])

      const canSeeContacts = can(context.permissions, 'members.read.phone')

      return {
        rows: rows.map((r) => ({ ...r, phoneE164: canSeeContacts ? r.phoneE164 : null })),
        cells: cellRows,
        withDate: withDate?.value ?? 0,
        total: total?.value ?? 0,
        matching: matching?.value ?? 0,
        page: data.page,
        pageSize: MISSING_BIRTHDAYS_PAGE_SIZE,
        canSeeContacts,
      }
    },
  )
