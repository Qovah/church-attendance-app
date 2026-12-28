/**
 * The consecutive-absence rule, in one place.
 *
 * This lives in its own module for a structural reason worth stating, because
 * getting it wrong silently breaks the entire app:
 *
 * TanStack Start replaces a `createServerFn` export with a thin client stub,
 * so a route component may import one freely. A **plain** exported function is
 * not replaced — so exporting one from a module that also imports `@/db`
 * forces the browser to evaluate that module, pulls `pg` into the client
 * bundle, and throws `ReferenceError: Buffer is not defined` while the page is
 * initialising. Hydration then dies app-wide: forms fall back to native
 * submits and buttons stop responding, with nothing on screen to say why.
 *
 * `watchlistData` has two callers — the watchlist report and the SMS "missed
 * N in a row" segment — so it has to be shared. Keeping it here, in a module
 * no component imports, lets both reuse one implementation without exposing a
 * plain export on a client-reachable module. One rule, one query path: a
 * second implementation would eventually disagree with the screen a pastor
 * reads, and the disagreement would be invisible.
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/db'
import { attendance, groups, members, serviceTypes, services } from '@/db/schema'
import { type PermissionSet, can } from '@/lib/permission-catalog'
import { notMerged } from '@/lib/server/roster-filters'
import { readSetting } from '@/lib/server/settings'

/*
 * Closedness is no longer a WHERE clause here. The one query below fetches
 * counting gatherings whether their roll is closed or not, and partitions
 * them in TypeScript, so that "which dates are finished" and "who attended"
 * can never come from two different snapshots of a database being written to
 * on a Sunday morning.
 */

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

type WatchlistReader = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

export async function watchlistData(
  permissions: PermissionSet,
  data: { threshold: number | null; memberId?: string },
  reader: WatchlistReader = db,
): Promise<WatchlistPayload> {
  {
    const threshold =
      data.threshold ?? (await readSetting<number>('absence.consecutiveThreshold', 3))
    const anySundayCounts = await readSetting<boolean>('absence.anySundayServiceCounts', true)

    /*
     * Only closed services of a counting type. Midweek and prayer are seeded
     * as non-counting so that someone who simply never attends prayer
     * meetings is not mistaken for someone who has stopped coming.
     */
    /*
     * Closed AND open gatherings in ONE query, then partitioned here.
     *
     * Two queries would be two snapshots of a database that is being written
     * to on a Sunday morning: a roll closing between them would be absent
     * from the "still open" list and absent from the closed list too, so its
     * date would silently count as a complete occasion that nobody attended.
     * One read, one truth.
     *
     * The window holds both kinds of row, so it is wide enough that open
     * rolls cannot crowd out the 40 closed occasions the streak is measured
     * over. A church carrying a backlog of unclosed gatherings would
     * otherwise get a quietly shorter history, and shorter streaks with it.
     */
    const recent = await reader
      .select({
        id: services.id,
        date: services.serviceDate,
        typeName: serviceTypes.name,
        closedAt: services.rollClosedAt,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .where(eq(serviceTypes.countsTowardAbsenceStreak, true))
      /*
       * The same ordering the member profile uses: date, then the gathering's
       * place within that date. Two same-date services would otherwise tie,
       * and the two screens could walk them in opposite orders and disagree
       * about the same Sunday.
       */
      .orderBy(desc(services.serviceDate), desc(serviceTypes.sortOrder))
      .limit(300)
    /*
     * A date whose roll is not finished is not an occasion yet.
     *
     * With first service closed and second still being marked, somebody who
     * came to second service reads as absent for the whole date — and the
     * watchlist would flag them for follow-up on a morning they attended.
     * The same rule the absentee list and the member profile use: an
     * unmarked roll is "not recorded yet", never "absent".
     *
     * This only applies when same-date gatherings count TOGETHER. With
     * `anySundayServiceCounts` off each gathering is its own occasion, so an
     * open second service says nothing about the first: suppressing the
     * closed one would discard a finished roll because an unrelated one is
     * still being marked.
     */
    const incomplete = anySundayCounts
      ? new Set(recent.filter((s) => s.closedAt === null).map((s) => s.date))
      : new Set<string>()
    /*
     * Incomplete dates are dropped BEFORE the window is taken, or a half-
     * marked Sunday would eat slots and silently shorten the history the
     * streak is measured over — fewer occasions considered, shorter streaks,
     * people quietly falling off the follow-up list.
     */
    const counting = recent
      .filter((s) => s.closedAt !== null && !incomplete.has(s.date))
      .slice(0, 40)

    if (counting.length === 0) {
      return {
        threshold,
        anySundayCounts,
        occasionsConsidered: 0,
        rows: [],
        canSeeContacts: can(permissions, 'members.read.phone'),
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
      reader
        .select({
          id: members.id,
          displayName: members.displayName,
          cellName: groups.name,
          leaderName: sql<string | null>`leader.display_name`,
          phoneE164: members.phoneE164,
          onRollFrom: sql<string>`coalesce(${members.joinedAt}, ${members.createdAt}::date)`,
        })
        .from(members)
        .leftJoin(groups, eq(groups.id, members.primaryCellId))
        .leftJoin(sql`${members} as leader`, sql`leader.id = ${groups.leaderMemberId}`)
        .where(
          and(
            notMerged,
            eq(members.status, 'active'),
            ...(data.memberId ? [eq(members.id, data.memberId)] : []),
          ),
        ),

      reader
        .select({ memberId: attendance.memberId, serviceId: attendance.serviceId })
        .from(attendance)
        .where(
          and(
            inArray(attendance.serviceId, allServiceIds),
            ...(data.memberId ? [eq(attendance.memberId, data.memberId)] : []),
          ),
        ),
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

    const canSeeContacts = can(permissions, 'members.read.phone')

    const ordered = rows.toSorted(
      /*
       * `sensitivity: 'base'` so casing does not decide the tie. The roster
       * comes from a spreadsheet where some names are typed in capitals and
       * some are not, and that says nothing about the person — it must not
       * push them to a different part of the list. Matches the `lower()`
       * ordering the database does (see roster-filters.ts).
       */
      (a, b) =>
        b.missedCount - a.missedCount ||
        a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }),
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
