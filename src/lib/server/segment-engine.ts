/**
 * The segment engine: compiling a definition and resolving it to people.
 *
 * A segment is a **predicate, never a frozen list**. "Married", "youth",
 * "absent three weeks" and "birthdays in March" must be re-evaluated on every
 * send, or the first campaign silently becomes the permanent definition and
 * the system starts texting people who left and skipping people who joined.
 * That is also what retires the twelve hand-maintained birthday tabs: March is
 * `birthMonths: [3]`, not a list somebody re-types each year.
 *
 * Three rules this module enforces that are easy to get wrong:
 *
 * **1. A segment is an AND of clauses, and each clause is an OR of values.**
 * Deliberately not a nested boolean tree. Every segment the church actually
 * asked for — absentees, married, single, youth, one ministry, a birthday
 * month — is expressible this way, and a nested query builder is a feature
 * nobody on a church laptop will ever drive correctly. Flat means the UI can
 * render it as chips and a human can read it back aloud.
 *
 * **2. Nothing is ever silently dropped.** 69 of the 910 live members have no
 * phone number at all. A resolver that just filtered them out would report
 * "841 recipients" and leave nobody wondering about the other 69. So every
 * exclusion is counted and returned, and the compose screen shows it.
 *
 * **3. One message per handset.** 27 phone numbers are shared by 57 people —
 * families on one phone. Dedupe keys on the **phone number**, not on
 * `households`, which §9 only populates after duplicate adjudication and which
 * is currently empty. Keying on the number works with zero households, and is
 * the more reliable signal regardless: the handset is what receives the text.
 *
 * Kept separate from segments.ts, which holds the server functions, for the
 * reason documented at length in absence.ts: a plain exported function on a
 * module a route component imports forces the browser to evaluate that module
 * and drags `pg` into the client bundle, which kills hydration everywhere.
 * `resolveSegment` is a plain function with two callers (the preview and the
 * send), so it lives here, where no component can reach it.
 */
import { and, asc, inArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { z } from 'zod'
import { NO_PERMISSIONS } from '@/lib/permission-catalog'
import { db } from '@/db'
import { groupMembers, members } from '@/db/schema'
import { MONTH_NAMES } from '@/lib/dates'
import { watchlistData } from '@/lib/server/absence'
import { notMerged, byName } from './roster-filters'

/* ------------------------------------------------------------------ */
/* Definition                                                          */
/* ------------------------------------------------------------------ */

/**
 * Age brackets are stored **verbatim** as reported at signup, and the brackets
 * overlap across form versions: this roster holds both `13 to 19` (275 people)
 * and `16 to 21` (15), so a 17-year-old may sit in either. That is why there
 * is no `ageMin`/`ageMax` filter here and never should be — computing an age
 * from an overlapping, rotting bracket would invent precision the data has
 * never had. The filter is a multi-select over the exact strings present.
 */
export const segmentDefinitionSchema = z
  .object({
    statuses: z.array(z.enum(['active', 'inactive', 'relocated', 'deceased'])).optional(),
    stages: z.array(z.enum(['first_timer', 'visitor', 'regular', 'member'])).optional(),
    genders: z.array(z.enum(['male', 'female'])).optional(),
    maritalStatuses: z
      .array(z.enum(['single', 'married', 'divorced', 'separated', 'widowed']))
      .optional(),
    birthMonths: z.array(z.number().int().min(1).max(12)).optional(),
    ageGroupsReported: z.array(z.string().min(1).max(60)).optional(),
    cellIds: z.array(z.string().uuid()).optional(),
    ministryIds: z.array(z.string().uuid()).optional(),
    /** Consecutive missed counting occasions, reusing the watchlist rule. */
    absentAtLeast: z.number().int().min(1).max(20).nullable().optional(),
    /**
     * Specific people, named by id.
     *
     * The filters above are all predicates over attributes, which cannot
     * express "text Ama" — the commonest real request there is, and the one
     * the church kept having to do by hand. This clause ANDs with the others
     * like any other, so naming people *narrows*; it does not override.
     *
     * Capped well below the provider's 1,000 because this is for a person or
     * a handful, not a mailing list. A list of 300 ids pasted in here would be
     * a frozen audience, which is the thing a segment exists to avoid.
     */
    memberIds: z.array(z.string().uuid()).max(100).optional(),
  })
  .strict()

export type SegmentDefinition = z.infer<typeof segmentDefinitionSchema>

/**
 * Brackets that can contain someone under 18.
 *
 * `13 to 19` and `16 to 21` straddle the line, so this cannot be exact — which
 * is the point of the name. Ghana's Data Protection Act makes bulk-texting
 * minors a decision somebody should take knowingly, so the compose screen
 * surfaces "may include minors" rather than pretending to a precision the
 * brackets do not support.
 */
const BRACKETS_POSSIBLY_MINOR = new Set(['Below 11', '11 to 12', '13 to 19', '16 to 21'])

/** Empty and absent mean the same thing: no constraint on this field. */
function hasValues<T>(list: T[] | null | undefined): list is T[] {
  return Array.isArray(list) && list.length > 0
}

/**
 * Compile a definition to SQL.
 *
 * `statuses` defaults to `['active']` rather than "no constraint", and that
 * default is load-bearing: the roster holds `deceased` and `relocated`
 * members, and a campaign that reached a deceased member's handset would be a
 * serious, memorable failure. Opting into those statuses has to be explicit.
 */
function compile(definition: SegmentDefinition): SQL[] {
  const clauses: SQL[] = []
  const statuses = hasValues(definition.statuses) ? definition.statuses : ['active' as const]

  clauses.push(inArray(members.status, statuses))

  if (hasValues(definition.stages))
    clauses.push(inArray(members.membershipStage, definition.stages))
  if (hasValues(definition.genders)) clauses.push(inArray(members.gender, definition.genders))
  if (hasValues(definition.maritalStatuses)) {
    clauses.push(inArray(members.maritalStatus, definition.maritalStatuses))
  }
  if (hasValues(definition.birthMonths)) {
    clauses.push(inArray(members.birthMonth, definition.birthMonths))
  }
  if (hasValues(definition.ageGroupsReported)) {
    clauses.push(inArray(members.ageGroupReported, definition.ageGroupsReported))
  }
  if (hasValues(definition.memberIds)) {
    clauses.push(inArray(members.id, definition.memberIds))
  }
  if (hasValues(definition.cellIds)) {
    clauses.push(inArray(members.primaryCellId, definition.cellIds))
  }
  if (hasValues(definition.ministryIds)) {
    /*
     * Ministry membership is overlapping, so this is an EXISTS rather than a
     * join — a join would multiply a member who belongs to three of the
     * selected ministries into three rows and treble their message.
     */
    clauses.push(
      sql`exists (select 1 from ${groupMembers} gm where gm.member_id = ${members.id} and gm.group_id in ${definition.ministryIds})`,
    )
  }

  return clauses
}

/* ------------------------------------------------------------------ */
/* Resolution                                                          */
/* ------------------------------------------------------------------ */

export type SegmentRecipient = {
  memberId: string
  displayName: string
  givenName: string | null
  familyName: string | null
  phoneE164: string
  /** Other people on this same handset, folded into this one message. */
  sharesHandsetWith: string[]
}

/**
 * Somebody named explicitly who the predicate then excluded.
 *
 * Reported by name, not merely counted. Naming a person is an unambiguous
 * statement that they should receive this, so dropping them silently because
 * they are `inactive` or sit outside a cell filter is the exact failure this
 * module's rule 2 exists to prevent — and far more visible here than in an
 * attribute filter, because the sender can see who is missing.
 */
export type NamedExclusion = {
  memberId: string
  displayName: string
  /** Why it is plausible they were dropped: usually a non-active status. */
  status: string
}

export type SegmentResolution = {
  /** People matching the predicate, before any exclusion. */
  matched: number
  recipients: SegmentRecipient[]
  excluded: {
    /** Matched but unreachable: no phone number on record. */
    noPhone: number
    /** Matched, reachable, but folded into somebody else's message. */
    sharedHandset: number
  }
  /** Named in `memberIds` but excluded by the rest of the predicate. */
  namedNotMatched: NamedExclusion[]
  /** Recipients whose reported bracket may put them under 18. */
  possibleMinors: number
  /** Recipients with no family name — `{lastname}` would render empty. */
  missingFamilyName: number
}

/**
 * Resolve a definition to the exact people who would be texted.
 *
 * Used by both the preview and the send, from one code path on purpose: a
 * preview that counts differently from the send is worse than no preview,
 * because it is trusted.
 */
export async function resolveSegment(definition: SegmentDefinition): Promise<SegmentResolution> {
  const clauses = compile(definition)

  const matchedRows = await db
    .select({
      memberId: members.id,
      displayName: members.displayName,
      givenName: members.givenName,
      familyName: members.familyName,
      phoneE164: members.phoneE164,
      ageGroupReported: members.ageGroupReported,
    })
    .from(members)
    .where(and(notMerged, ...clauses))
    .orderBy(asc(byName))

  /*
   * The absence filter is applied here, in TypeScript, against the watchlist's
   * own result — not reimplemented as SQL. "Absent three times" means three
   * consecutive *occasions* on which the roll was closed and the member was
   * already on it, with both Sunday services on one date optionally collapsing
   * into a single occasion. That rule lives in reports.ts and is the thing a
   * pastor reads off the watchlist screen; a second implementation here would
   * eventually disagree with it, and the disagreement would be invisible.
   */
  let rows = matchedRows
  if (typeof definition.absentAtLeast === 'number') {
    /*
     * Deliberately resolved with NO permissions. watchlistData only consults
     * them to decide whether to include phone numbers, and we ignore its
     * phone column entirely — contact details come from `members` above,
     * redacted against the actual caller. Passing an empty set means this
     * path cannot leak a number even if that changes.
     */
    const watchlist = await watchlistData(NO_PERMISSIONS, {
      threshold: definition.absentAtLeast,
    })
    const quiet = new Set(watchlist.rows.map((r) => r.id))
    rows = rows.filter((r) => quiet.has(r.memberId))
  }

  const matched = rows.length
  const reachable = rows.filter(
    (r): r is typeof r & { phoneE164: string } => r.phoneE164 !== null && r.phoneE164 !== '',
  )
  const noPhone = matched - reachable.length

  /*
   * Fold by handset. The representative is the first by display name, which
   * `orderBy` above has already settled — deterministic so that a preview and
   * the send that follows it choose the same person, and so that re-running a
   * campaign does not rotate which family member is addressed.
   */
  const byPhone = new Map<string, SegmentRecipient>()
  let sharedHandset = 0
  for (const row of reachable) {
    const existing = byPhone.get(row.phoneE164)
    if (existing) {
      existing.sharesHandsetWith.push(row.displayName)
      sharedHandset += 1
      continue
    }
    byPhone.set(row.phoneE164, {
      memberId: row.memberId,
      displayName: row.displayName,
      givenName: row.givenName,
      familyName: row.familyName,
      phoneE164: row.phoneE164,
      sharesHandsetWith: [],
    })
  }

  /*
   * Named people the predicate dropped, looked up after every other filter so
   * the diff reflects the real outcome rather than just the id clause. The
   * extra query only runs when somebody was actually named.
   */
  let namedNotMatched: NamedExclusion[] = []
  if (hasValues(definition.memberIds)) {
    const survived = new Set(rows.map((r) => r.memberId))
    const missing = definition.memberIds.filter((id) => !survived.has(id))
    if (missing.length > 0) {
      const missingRows = await db
        .select({
          memberId: members.id,
          displayName: members.displayName,
          status: members.status,
        })
        .from(members)
        .where(inArray(members.id, missing))
        .orderBy(asc(byName))
      namedNotMatched = missingRows
    }
  }

  const recipients = [...byPhone.values()]
  const minorBrackets = new Set(
    rows
      .filter((r) => r.ageGroupReported && BRACKETS_POSSIBLY_MINOR.has(r.ageGroupReported))
      .map((r) => r.memberId),
  )

  return {
    matched,
    recipients,
    excluded: { noPhone, sharedHandset },
    namedNotMatched,
    possibleMinors: recipients.filter((r) => minorBrackets.has(r.memberId)).length,
    missingFamilyName: recipients.filter((r) => !r.familyName).length,
  }
}

/* ------------------------------------------------------------------ */
/* Human-readable summary                                             */
/* ------------------------------------------------------------------ */

/**
 * Describe a definition in words.
 *
 * Exists so a campaign's audit record says "Active · Married · Birthdays in
 * March" long after the UI that built it has changed, and so somebody about to
 * spend money on 200 texts can read back what they selected without decoding
 * JSON.
 */
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replaceAll('_', ' ')

export function describeSegment(
  definition: SegmentDefinition,
  names: {
    cells?: Map<string, string>
    ministries?: Map<string, string>
    members?: Map<string, string>
  } = {},
): string[] {
  const parts: string[] = []
  parts.push(
    hasValues(definition.statuses)
      ? definition.statuses.map(titleCase).join(' or ')
      : 'Active members',
  )

  /*
   * Named people come first after the status, because when a campaign went to
   * three people by name that is the whole story of its audience and should
   * not be read out after five attribute filters. Falls back to a count when
   * no name map was supplied — the send-time audit has no map, and "3 named
   * people" is still truthful where a list of raw uuids would not be useful.
   */
  if (hasValues(definition.memberIds)) {
    const resolved = definition.memberIds.flatMap((id) => {
      const name = names.members?.get(id)
      return name ? [name] : []
    })
    const count = definition.memberIds.length
    const noun = count === 1 ? 'named person' : 'named people'
    parts.push(
      resolved.length === count ? `${count} ${noun}: ${resolved.join(', ')}` : `${count} ${noun}`,
    )
  }

  if (hasValues(definition.stages)) parts.push(definition.stages.map(titleCase).join(' or '))
  if (hasValues(definition.genders)) parts.push(definition.genders.map(titleCase).join(' or '))
  if (hasValues(definition.maritalStatuses)) {
    parts.push(definition.maritalStatuses.map(titleCase).join(' or '))
  }
  if (hasValues(definition.birthMonths)) {
    const months = definition.birthMonths.toSorted((a, b) => a - b).map((m) => MONTH_NAMES[m])
    parts.push(`Birthdays in ${months.join(', ')}`)
  }
  if (hasValues(definition.ageGroupsReported)) {
    parts.push(`Age ${definition.ageGroupsReported.join(', ')} (as reported)`)
  }
  if (hasValues(definition.cellIds)) {
    parts.push(definition.cellIds.map((id) => names.cells?.get(id) ?? 'a cell').join(' or '))
  }
  if (hasValues(definition.ministryIds)) {
    parts.push(
      definition.ministryIds.map((id) => names.ministries?.get(id) ?? 'a ministry').join(' or '),
    )
  }
  if (typeof definition.absentAtLeast === 'number') {
    parts.push(`Missed ${definition.absentAtLeast}+ services in a row`)
  }

  return parts
}
