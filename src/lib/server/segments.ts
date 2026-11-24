/**
 * Segments: who a campaign goes to (ARCHITECTURE.md §8).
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
 * This module holds only the server functions. The compiler and resolver live
 * in segment-engine.ts — see the note there on why a plain export here would
 * break hydration across the whole app.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { groups, members, savedSegments } from '@/db/schema'
import { can } from '@/lib/permission-catalog'
import { formatPhoneForDisplay } from '@/lib/phone'
import { normalizeText, rankBySearch, tokenize } from '@/lib/search'
import { recordAudit } from '@/lib/server/audit'
import { requirePermission } from '@/lib/server/middleware'
import { listCellOptions } from '@/lib/server/group-tree'
import {
  describeSegment,
  resolveSegment,
  segmentDefinitionSchema,
} from '@/lib/server/segment-engine'
import type {
  NamedExclusion,
  SegmentDefinition,
  SegmentRecipient,
  SegmentResolution,
} from '@/lib/server/segment-engine'
import { byName, notMerged } from '@/lib/server/roster-filters'

/*
 * Re-exported as *types* so components can keep importing them from here.
 * `export type` is erased at compile time, so it creates no runtime edge to
 * the engine and cannot pull the database into the browser.
 */
export type { NamedExclusion, SegmentDefinition, SegmentRecipient, SegmentResolution }

/* ------------------------------------------------------------------ */
/* Server functions                                                   */
/* ------------------------------------------------------------------ */

export type SegmentOption = { id: string; name: string }

export type SegmentBuilderOptions = {
  cells: SegmentOption[]
  ministries: SegmentOption[]
  /** The exact bracket strings present on the roster, commonest first. */
  ageGroups: { value: string; count: number }[]
}

/**
 * The vocabulary the builder UI may offer.
 *
 * Age brackets are read from the data rather than hard-coded, because they are
 * whatever past versions of the Google Form happened to ask. Offering a
 * bracket nobody is filed under would produce a segment that always resolves
 * to zero and looks like a bug.
 */
export const fetchSegmentOptions = createServerFn({ method: 'GET' })
  .middleware([requirePermission('segments.read')])
  .handler(async (): Promise<SegmentBuilderOptions> => {
    const [groupRows, ageRows] = await Promise.all([
      db
        .select({ id: groups.id, name: groups.name, type: groups.type })
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(asc(groups.name)),

      db
        .select({ value: members.ageGroupReported, count: sql<number>`count(*)::int` })
        .from(members)
        .where(and(notMerged, isNotNull(members.ageGroupReported)))
        .groupBy(members.ageGroupReported)
        .orderBy(sql`count(*) desc`),
    ])

    return {
      /* Region-qualified: every region has an "Unassigned" cell. */
      cells: await listCellOptions({ activeOnly: true }),
      ministries: groupRows
        .filter((g) => g.type === 'ministry')
        .map((g) => ({ id: g.id, name: g.name })),
      ageGroups: ageRows.flatMap((r) => (r.value ? [{ value: r.value, count: r.count }] : [])),
    }
  })

export type MemberSearchResult = {
  id: string
  displayName: string
  cellName: string | null
  status: string
  /** Whether a text can reach them at all, regardless of who may see it. */
  hasPhone: boolean
  /**
   * The number this campaign would actually text, formatted for reading.
   *
   * Shown because the sender is about to spend money reaching this handset and
   * "Ama Mensah" is not enough to catch picking the wrong Ama — the roster has
   * genuine duplicates and families sharing a name. The number is the only
   * field that disambiguates them.
   *
   * Null when the viewer lacks `members.read.phone` — redacted here, in the
   * handler, not hidden in the component, so the number never reaches a
   * browser that is not entitled to it. `hasPhone` still says whether one
   * exists, so an unreachable person is visible either way.
   *
   * Not sourced from `fetchMembers`: that is gated on `members.read` (which
   * someone composing a campaign need not hold), returns the entire roll of
   * ~1,000 rows including home addresses, and has no name search. This query
   * returns at most 20 rows and no addresses.
   */
  phoneDisplay: string | null
}

/** Minimum characters before searching, so this cannot be used to page the roll. */
const MEMBER_SEARCH_MIN = 2
const MEMBER_SEARCH_LIMIT = 20

/**
 * How many rows the recall query may hand to the ranker.
 *
 * Wide enough that the best 20 are reliably inside it, small enough that it is
 * never a way to walk the roster: the handler still returns 20.
 */
const MEMBER_SEARCH_CANDIDATES = 100

/** Escaped so a name containing % or _ searches literally. */
const escapeLike = (s: string) => s.replaceAll(/[\\%_]/g, (c) => `\\${c}`)

/**
 * Find people by name, number or cell, to add to a segment individually.
 *
 * The attribute filters cannot express "text this one person", which is the
 * request the office actually makes most often — a reminder to one leader, a
 * note to a family. Before this they did it from their own phone, outside the
 * app, so it was never recorded or audited.
 *
 * Returns at most 20 and requires two characters: enough to find a person you
 * can already name, not enough to walk the roster. Merged tombstones are
 * excluded like every other roster query, or a duplicate would be selectable
 * and then resolve to nobody.
 *
 * **This query does recall; `src/lib/search.ts` does ranking.** It casts a
 * wide net — every token present, or a trigram near-match, or a phone fragment
 * — and then the shared scorer orders the candidates and cuts to 20, so a name
 * ranks the same here as it does in the attendance screen or the roster table.
 * See ARCHITECTURE.md §13.11.
 *
 * It used to be one `ILIKE '%query%'` ordered alphabetically and cut at 20,
 * which meant "ama" returned the first twenty Amas in the alphabet rather than
 * the twenty best matches, and `%ama mensah%` could not find `Ama Kwesi
 * Mensah` at all.
 */
export const searchSegmentMembers = createServerFn({ method: 'GET' })
  .middleware([requirePermission('segments.read')])
  .validator((data: unknown) =>
    z.object({ query: z.string().trim().min(MEMBER_SEARCH_MIN).max(80) }).parse(data),
  )
  .handler(async ({ data, context }): Promise<MemberSearchResult[]> => {
    const canSeeContacts = can(context.permissions, 'members.read.phone')

    const tokens = tokenize(data.query)
    const normalized = normalizeText(data.query)
    /* A query of pure punctuation normalises to nothing and matches nobody. */
    if (tokens.length === 0) return []

    /*
     * Name and cell as one haystack, so "ama dansoman" can be recalled even
     * though "dansoman" appears in neither the name nor any one column.
     */
    const haystack = sql`lower(coalesce(${members.displayName}, '') || ' ' || coalesce(${groups.name}, ''))`

    /* Every token must appear somewhere — the same AND the ranker applies. */
    const everyToken = and(...tokens.map((t) => sql`${haystack} LIKE ${`%${escapeLike(t)}%`}`))

    /*
     * The typo branch, and the only one that uses
     * `members_display_name_trgm_idx`. It leans on pg_trgm's default
     * `similarity_threshold` of 0.3, which TRIGRAM_THRESHOLD mirrors. A looser
     * setting on the database only widens the candidate set, which the ranker
     * then discards; a stricter one would cost recall.
     */
    const nearMatch = sql`lower(${members.displayName}) % ${normalized}`

    /*
     * Phone recall, gated on the capability.
     *
     * Without the gate this would be an oracle: someone who cannot see numbers
     * could type a full number and learn whose row lights up. `phoneDisplay`
     * is redacted for them below, so letting the query match on it would leak
     * exactly the fact the redaction exists to withhold.
     */
    const queryDigits = normalized.replaceAll(/\D/g, '')
    const phoneMatch =
      canSeeContacts && queryDigits.length >= 3
        ? sql`regexp_replace(coalesce(${members.phoneE164}, ''), '\D', '', 'g') LIKE ${`%${queryDigits}%`}`
        : undefined

    const recall = [everyToken, nearMatch, ...(phoneMatch ? [phoneMatch] : [])]

    const rows = await db
      .select({
        id: members.id,
        displayName: members.displayName,
        cellName: groups.name,
        status: members.status,
        phoneE164: members.phoneE164,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .where(and(notMerged, or(...recall)))
      /* Only to make the candidate cut meaningful; the ranker sets real order. */
      .orderBy(desc(sql`similarity(lower(${members.displayName}), ${normalized})`), asc(byName))
      .limit(MEMBER_SEARCH_CANDIDATES)

    const ranked = rankBySearch(
      rows,
      (r) => ({
        name: r.displayName,
        cellName: r.cellName,
        /* The redacted value, so ranking cannot match what the viewer may not see. */
        phoneDisplay: canSeeContacts && r.phoneE164 ? formatPhoneForDisplay(r.phoneE164) : null,
      }),
      data.query,
      MEMBER_SEARCH_LIMIT,
    )

    return ranked.map((r) => ({
      id: r.id,
      displayName: r.displayName,
      cellName: r.cellName,
      status: r.status,
      hasPhone: Boolean(r.phoneE164),
      phoneDisplay: canSeeContacts && r.phoneE164 ? formatPhoneForDisplay(r.phoneE164) : null,
    }))
  })

/**
 * Names for a set of ids, so the builder can label chips it was handed.
 *
 * A saved segment or a reloaded draft carries only uuids; without this the
 * picker would render "3 selected" and the sender could not tell who.
 */
export const fetchSegmentMemberNames = createServerFn({ method: 'GET' })
  .middleware([requirePermission('segments.read')])
  .validator((data: unknown) => z.object({ ids: z.array(z.string().uuid()).max(100) }).parse(data))
  .handler(async ({ data, context }): Promise<MemberSearchResult[]> => {
    if (data.ids.length === 0) return []
    const canSeeContacts = can(context.permissions, 'members.read.phone')

    const rows = await db
      .select({
        id: members.id,
        displayName: members.displayName,
        cellName: groups.name,
        status: members.status,
        phoneE164: members.phoneE164,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .where(and(notMerged, inArray(members.id, data.ids)))
      .orderBy(asc(byName))

    return rows.map((r) => ({
      id: r.id,
      displayName: r.displayName,
      cellName: r.cellName,
      status: r.status,
      hasPhone: Boolean(r.phoneE164),
      phoneDisplay: canSeeContacts && r.phoneE164 ? formatPhoneForDisplay(r.phoneE164) : null,
    }))
  })

export type SegmentPreview = SegmentResolution & {
  description: string[]
  /** Capped sample for the UI; `recipients` is the full list. */
  sample: SegmentRecipient[]
}

const PREVIEW_SAMPLE = 20

/**
 * Count and sample a segment without sending anything.
 *
 * Gated on `sms:draft`, not `sms:send` — composing is a different act from
 * spending money, and a pastor should be able to see "this would reach 198
 * people" before deciding whether to ask for it.
 */
export const previewSegment = createServerFn({ method: 'POST' })
  .middleware([requirePermission('segments.read')])
  .validator((data: unknown) => segmentDefinitionSchema.parse(data ?? {}))
  .handler(async ({ data }): Promise<SegmentPreview> => {
    const resolution = await resolveSegment(data)
    const [cells, ministries, named] = await Promise.all([
      listCellOptions(),
      db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .where(eq(groups.type, 'ministry')),
      /* Only when people were named; otherwise this is an IN () on nothing. */
      data.memberIds && data.memberIds.length > 0
        ? db
            .select({ id: members.id, name: members.displayName })
            .from(members)
            .where(inArray(members.id, data.memberIds))
        : Promise.resolve([]),
    ])

    return {
      ...resolution,
      description: describeSegment(data, {
        cells: new Map(cells.map((c) => [c.id, c.name])),
        ministries: new Map(ministries.map((m) => [m.id, m.name])),
        members: new Map(named.map((m) => [m.id, m.name])),
      }),
      sample: resolution.recipients.slice(0, PREVIEW_SAMPLE),
    }
  })

export type SavedSegmentRow = {
  id: string
  name: string
  description: string | null
  definition: SegmentDefinition
  createdAt: string
}

export const fetchSavedSegments = createServerFn({ method: 'GET' })
  .middleware([requirePermission('segments.read')])
  .handler(async (): Promise<SavedSegmentRow[]> => {
    const rows = await db.select().from(savedSegments).orderBy(asc(savedSegments.name))

    /*
     * Definitions are validated on the way *out*, not trusted. A saved segment
     * is JSON in a column: a schema change, a hand-edited row or an older app
     * version can all leave a shape this build no longer understands, and a
     * malformed predicate must not reach the compiler and quietly resolve to
     * something nobody chose. Unparseable rows surface as empty definitions.
     */
    return rows.map((row) => {
      const parsed = segmentDefinitionSchema.safeParse(row.definition)
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        definition: parsed.success ? parsed.data : {},
        createdAt: row.createdAt.toISOString(),
      }
    })
  })

const saveInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(240).nullable().default(null),
  definition: segmentDefinitionSchema,
})

export const saveSegment = createServerFn({ method: 'POST' })
  .middleware([requirePermission('segments.create')])
  .validator((data: unknown) => saveInput.parse(data))
  .handler(async ({ data, context }): Promise<{ id: string }> => {
    if (data.id) {
      const existing = await db.query.savedSegments.findFirst({
        where: eq(savedSegments.id, data.id),
      })

      const [updated] = await db
        .update(savedSegments)
        .set({
          name: data.name,
          description: data.description,
          definition: data.definition,
          updatedAt: new Date(),
        })
        .where(eq(savedSegments.id, data.id))
        .returning({ id: savedSegments.id })
      if (!updated) throw new Error('That segment no longer exists.')

      /*
       * Audited because a segment is a *predicate*, and editing one silently
       * changes who every future campaign reaches. The definition itself is
       * recorded both sides — it is a handful of enum values, not a payload,
       * and without it "the segment changed" says nothing useful.
       */
      await recordAudit({
        actorUserId: context.user.id,
        action: 'segment.updated',
        entityType: 'saved_segment',
        entityId: updated.id,
        before: existing
          ? {
              name: existing.name,
              description: existing.description,
              definition: describeSegment(data.definition),
            }
          : null,
        after: {
          name: data.name,
          description: data.description,
          definition: describeSegment(data.definition),
        },
      })

      return { id: updated.id }
    }

    const [created] = await db
      .insert(savedSegments)
      .values({
        name: data.name,
        description: data.description,
        definition: data.definition,
        createdBy: context.user.id,
      })
      .returning({ id: savedSegments.id })

    if (!created) throw new Error('Could not save that segment.')

    await recordAudit({
      actorUserId: context.user.id,
      action: 'segment.created',
      entityType: 'saved_segment',
      entityId: created.id,
      after: {
        name: data.name,
        description: data.description,
        definition: describeSegment(data.definition),
      },
    })

    return { id: created.id }
  })

export const deleteSegment = createServerFn({ method: 'POST' })
  .middleware([requirePermission('segments.delete')])
  .validator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }): Promise<{ deleted: boolean }> => {
    /*
     * Campaigns reference the segment with ON DELETE SET NULL, so deleting one
     * loses the "who was this aimed at" link on past campaigns. The campaign's
     * own recipient roster and rendered messages are kept independently in
     * `sms_recipients`, which is what the history screen reads — so history
     * survives this, by design.
     *
     * Read before the delete so the audit row can say what was lost: after the
     * DELETE the name is gone from the database entirely, and `segment.deleted`
     * with nothing but a uuid is unreadable six months later.
     */
    const existing = await db.query.savedSegments.findFirst({
      where: eq(savedSegments.id, data.id),
    })
    /*
     * Validated on the way out like `fetchSavedSegments` does, for the same
     * reason: the column is JSON a schema change may have outgrown, and a
     * malformed definition must not reach the describer.
     */
    const storedDefinition = existing
      ? segmentDefinitionSchema.safeParse(existing.definition)
      : null

    const deleted = await db
      .delete(savedSegments)
      .where(eq(savedSegments.id, data.id))
      .returning({ id: savedSegments.id })

    if (deleted.length > 0) {
      await recordAudit({
        actorUserId: context.user.id,
        action: 'segment.deleted',
        entityType: 'saved_segment',
        entityId: data.id,
        before: existing
          ? {
              name: existing.name,
              definition: storedDefinition?.success
                ? describeSegment(storedDefinition.data)
                : 'unreadable',
            }
          : null,
      })
    }

    return { deleted: true }
  })
