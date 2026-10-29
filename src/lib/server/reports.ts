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
import {
  appSettings,
  attendance,
  groups,
  members,
  serviceTypes,
  services,
  user as userTable,
} from '@/db/schema'
import { formatServiceDate } from '@/lib/dates'
import { can } from '@/lib/permissions'
import { formatPhoneForDisplay } from '@/lib/phone'
import { requireCapability } from '@/lib/server/middleware'
import { notMerged } from '@/lib/server/roster'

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
  .middleware([requireCapability('report:read:all')])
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
 */
export type AbsenteePayload = {
  serviceLabel: string
  absentees: AbsenteeRow[]
  canSeeContacts: boolean
}

/*
 * The query, separated from the server function so the PDF export runs the
 * EXACT same code path. A printed attendance record that disagrees with the
 * screen is worse than no printout at all — these get disputed.
 */
async function absenteeData(role: string, data: { serviceId: string }): Promise<AbsenteePayload> {
  const context = { user: { role } }
  {
    const [service] = await db
      .select({
        date: services.serviceDate,
        typeName: serviceTypes.name,
        closedAt: services.rollClosedAt,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .where(eq(services.id, data.serviceId))
      .limit(1)

    if (!service) throw new Error('That service no longer exists.')
    if (!service.closedAt) {
      throw new Error(
        'This attendance has not been closed yet, so nobody counts as absent. Close it first.',
      )
    }

    const canSeeContacts = can(context.user.role, 'member:read:phone')

    const rows = await db
      .select({
        id: members.id,
        displayName: members.displayName,
        cellName: groups.name,
        leaderName: sql<string | null>`leader.name`,
        phoneE164: members.phoneE164,
        membershipStage: members.membershipStage,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .leftJoin(sql`${userTable} as leader`, sql`leader.id = ${groups.leaderUserId}`)
      .where(
        and(
          notMerged,
          eq(members.status, 'active'),
          eligibleOn(sql`${service.date}::date`),
          sql`not exists (
              select 1 from ${attendance}
              where ${attendance.memberId} = ${members.id}
                and ${attendance.serviceId} = ${data.serviceId}
            )`,
        ),
      )
      .orderBy(asc(groups.name), asc(members.displayName))

    return {
      serviceLabel: `${service.typeName} · ${service.date}`,
      absentees: rows.map((r) => ({
        ...r,
        /* Redacted server-side, as everywhere else. */
        phoneE164: canSeeContacts ? r.phoneE164 : null,
      })),
      canSeeContacts,
    }
  }
}

export const fetchAbsentees = createServerFn({ method: 'GET' })
  .middleware([requireCapability('report:read:all')])
  .validator((data: unknown) => serviceIdInput.parse(data))
  .handler(({ data, context }) => absenteeData(context.user.role, data))

/* ------------------------------------------------------------------ */
/* 3. Consecutive-absence watchlist — the flagging feature             */
/* ------------------------------------------------------------------ */

export type WatchlistRow = {
  id: string
  displayName: string
  cellName: string | null
  leaderName: string | null
  phoneE164: string | null
  missedCount: number
  /** Null when we have no record of them ever attending. */
  lastSeenDate: string | null
  lastSeenLabel: string | null
}

const watchlistInput = z
  .object({ threshold: z.number().int().min(1).max(20).nullable().default(null) })
  .default({ threshold: null })

async function readSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await db.query.appSettings.findFirst({ where: eq(appSettings.key, key) })
  return (row?.value as T | undefined) ?? fallback
}

/**
 * Who has gone quiet.
 *
 * Computed in TypeScript over two small queries rather than as a SQL window
 * function, deliberately. The rule is not "N rows in a row" — it is "N
 * consecutive *occasions* on which this person was on the roll and the roll
 * was closed", where both Sunday services on the same date collapse into one
 * occasion if `absence.anySundayServiceCounts` is on. Expressing that
 * collapse, plus per-member eligibility windows, in one window function
 * produces SQL nobody can safely modify later. The data is tiny — tens of
 * occasions, ~900 members — so clarity wins over cleverness here.
 */
export type WatchlistPayload = {
  threshold: number
  anySundayCounts: boolean
  occasionsConsidered: number
  rows: WatchlistRow[]
  canSeeContacts: boolean
}

/* Separated from the server function for the same reason as absenteeData. */
async function watchlistData(
  role: string,
  data: { threshold: number | null },
): Promise<WatchlistPayload> {
  const context = { user: { role } }
  {
    const threshold =
      data.threshold ?? (await readSetting<number>('absence.consecutiveThreshold', 3))
    const anySundayCounts = await readSetting<boolean>('absence.anySundayServiceCounts', true)

    /*
     * Only closed services of a counting type. Midweek and prayer are seeded
     * as non-counting so that someone who simply never attends prayer
     * meetings is not mistaken for someone who has stopped coming.
     */
    const counting = await db
      .select({
        id: services.id,
        date: services.serviceDate,
        typeName: serviceTypes.name,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .where(and(closedServices, eq(serviceTypes.countsTowardAbsenceStreak, true)))
      .orderBy(desc(services.serviceDate))
      .limit(40)

    if (counting.length === 0) {
      return {
        threshold,
        anySundayCounts,
        occasionsConsidered: 0,
        rows: [],
        canSeeContacts: can(context.user.role, 'member:read:phone'),
      }
    }

    /* Occasions, newest first. One per date if Sundays are interchangeable. */
    const occasions: { date: string; serviceIds: string[] }[] = []
    for (const s of counting) {
      const last = occasions.at(-1)
      if (anySundayCounts && last?.date === s.date) {
        last.serviceIds.push(s.id)
      } else {
        occasions.push({ date: s.date, serviceIds: [s.id] })
      }
    }

    const allServiceIds = counting.map((s) => s.id)

    const [roster, presentRows] = await Promise.all([
      db
        .select({
          id: members.id,
          displayName: members.displayName,
          cellName: groups.name,
          leaderName: sql<string | null>`leader.name`,
          phoneE164: members.phoneE164,
          onRollFrom: sql<string>`coalesce(${members.joinedAt}, ${members.createdAt}::date)`,
        })
        .from(members)
        .leftJoin(groups, eq(groups.id, members.primaryCellId))
        .leftJoin(sql`${userTable} as leader`, sql`leader.id = ${groups.leaderUserId}`)
        .where(and(notMerged, eq(members.status, 'active'))),

      db
        .select({ memberId: attendance.memberId, serviceId: attendance.serviceId })
        .from(attendance)
        .where(inArray(attendance.serviceId, allServiceIds)),
    ])

    const presentByMember = new Map<string, Set<string>>()
    for (const r of presentRows) {
      let set = presentByMember.get(r.memberId)
      if (!set) {
        set = new Set()
        presentByMember.set(r.memberId, set)
      }
      set.add(r.serviceId)
    }

    const labelFor = new Map(counting.map((s) => [s.id, s.typeName]))

    const rows: WatchlistRow[] = []
    for (const person of roster) {
      const seen = presentByMember.get(person.id)

      let missed = 0
      let lastSeenDate: string | null = null
      let lastSeenLabel: string | null = null

      for (const occasion of occasions) {
        /* Occasions before they were on the roll end the walk, not the streak. */
        if (occasion.date < person.onRollFrom) break

        const attendedId = occasion.serviceIds.find((id) => seen?.has(id))
        if (attendedId) {
          lastSeenDate = occasion.date
          lastSeenLabel = labelFor.get(attendedId) ?? null
          break
        }
        missed += 1
      }

      if (missed >= threshold) {
        rows.push({
          id: person.id,
          displayName: person.displayName,
          cellName: person.cellName,
          leaderName: person.leaderName,
          phoneE164: person.phoneE164,
          missedCount: missed,
          lastSeenDate,
          lastSeenLabel,
        })
      }
    }

    const canSeeContacts = can(context.user.role, 'member:read:phone')

    const ordered = rows.toSorted(
      (a, b) => b.missedCount - a.missedCount || a.displayName.localeCompare(b.displayName),
    )

    return {
      threshold,
      anySundayCounts,
      occasionsConsidered: occasions.length,
      rows: ordered.map((r) => ({ ...r, phoneE164: canSeeContacts ? r.phoneE164 : null })),
      canSeeContacts,
    }
  }
}

export const fetchWatchlist = createServerFn({ method: 'GET' })
  .middleware([requireCapability('report:read:all')])
  .validator((data: unknown) => watchlistInput.parse(data ?? {}))
  .handler(({ data, context }) => watchlistData(context.user.role, data))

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
  .middleware([requireCapability('report:read:all')])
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
  .middleware([requireCapability('report:read:group')])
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
        })
        .from(services)
        .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
        .leftJoin(
          attendance,
          and(eq(attendance.serviceId, services.id), eq(attendance.memberId, data.memberId)),
        )
        .where(and(closedServices, gte(services.serviceDate, onRollFrom)))
        .orderBy(desc(services.serviceDate))
        .limit(60)

      const entries = rows.map((r) => ({
        serviceId: r.serviceId,
        date: r.date,
        typeName: r.typeName,
        present: r.presentId !== null,
        counts: r.counts,
      }))

      const attendedCount = entries.filter((e) => e.present).length
      let streak = 0
      for (const e of entries) {
        if (e.present) break
        if (e.counts) streak += 1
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
  .middleware([requireCapability('report:read:all')])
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
          leaderName: sql<string | null>`leader.name`,
          rosterSize: count(),
        })
        .from(members)
        .leftJoin(groups, eq(groups.id, members.primaryCellId))
        .leftJoin(sql`${userTable} as leader`, sql`leader.id = ${groups.leaderUserId}`)
        .where(and(notMerged, eq(members.status, 'active')))
        .groupBy(members.primaryCellId, groups.name, sql`leader.name`)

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
  .middleware([requireCapability('report:read:all')])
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
          .orderBy(asc(members.displayName)),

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

      const canSeeContacts = can(context.user.role, 'member:read:phone')

      return {
        month,
        rows: rows.map((r) => ({ ...r, phoneE164: canSeeContacts ? r.phoneE164 : null })),
        countByMonth,
        missingBirthMonth: missing[0]?.value ?? 0,
        canSeeContacts,
      }
    },
  )

/* ------------------------------------------------------------------ */
/* Query options                                                       */
/* ------------------------------------------------------------------ */

export const serviceSummaryQueryOptions = (serviceId: string) => ({
  queryKey: ['report', 'service-summary', serviceId] as const,
  queryFn: () => fetchServiceSummary({ data: { serviceId } }),
})

export const absenteesQueryOptions = (serviceId: string) => ({
  queryKey: ['report', 'absentees', serviceId] as const,
  queryFn: () => fetchAbsentees({ data: { serviceId } }),
})

export const watchlistQueryOptions = (threshold: number | null) => ({
  queryKey: ['report', 'watchlist', threshold] as const,
  queryFn: () => fetchWatchlist({ data: { threshold } }),
})

export const trendQueryOptions = (serviceTypeId: string | null, limit = 26) => ({
  queryKey: ['report', 'trend', serviceTypeId, limit] as const,
  queryFn: () => fetchAttendanceTrend({ data: { serviceTypeId, limit } }),
})

export const memberHistoryQueryOptions = (memberId: string) => ({
  queryKey: ['report', 'member-history', memberId] as const,
  queryFn: () => fetchMemberHistory({ data: { memberId } }),
})

export const groupComparisonQueryOptions = (lastNServices = 8) => ({
  queryKey: ['report', 'group-comparison', lastNServices] as const,
  queryFn: () => fetchGroupComparison({ data: { lastNServices } }),
})

export const birthdaysQueryOptions = (month: number | null) => ({
  queryKey: ['report', 'birthdays', month] as const,
  queryFn: () => fetchBirthdays({ data: { month } }),
})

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
  .middleware([requireCapability('report:read:all')])
  .validator((data: unknown) => watchlistInput.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<PdfPayload> => {
    const { renderTablePdf, pdfFilename } = await import('@/lib/server/pdf')
    const payload = await watchlistData(context.user.role, data)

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

    return {
      filename: pdfFilename(title),
      base64: buffer.toString('base64'),
      byteLength: buffer.byteLength,
    }
  })

export const downloadAbsenteesPdf = createServerFn({ method: 'POST' })
  .middleware([requireCapability('report:read:all')])
  .validator((data: unknown) => serviceIdInput.parse(data))
  .handler(async ({ data, context }): Promise<PdfPayload> => {
    const { renderTablePdf, pdfFilename } = await import('@/lib/server/pdf')
    const payload = await absenteeData(context.user.role, data)

    const title = `Absentees — ${payload.serviceLabel}`
    const buffer = await renderTablePdf({
      title: 'Absentee list',
      subtitle: payload.serviceLabel,
      notes: [
        'Everyone active and on the roll who was not marked present at this gathering.',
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

    return {
      filename: pdfFilename(title),
      base64: buffer.toString('base64'),
      byteLength: buffer.byteLength,
    }
  })
