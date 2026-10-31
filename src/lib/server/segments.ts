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
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { groups, members, savedSegments } from '@/db/schema'
import { recordAudit } from '@/lib/server/audit'
import { requirePermission } from '@/lib/server/middleware'
import {
  describeSegment,
  resolveSegment,
  segmentDefinitionSchema,
} from '@/lib/server/segment-engine'
import type {
  SegmentDefinition,
  SegmentRecipient,
  SegmentResolution,
} from '@/lib/server/segment-engine'
import { notMerged } from '@/lib/server/roster-filters'

/*
 * Re-exported as *types* so components can keep importing them from here.
 * `export type` is erased at compile time, so it creates no runtime edge to
 * the engine and cannot pull the database into the browser.
 */
export type { SegmentDefinition, SegmentRecipient, SegmentResolution }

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
      cells: groupRows.filter((g) => g.type === 'cell').map((g) => ({ id: g.id, name: g.name })),
      ministries: groupRows
        .filter((g) => g.type === 'ministry')
        .map((g) => ({ id: g.id, name: g.name })),
      ageGroups: ageRows.flatMap((r) => (r.value ? [{ value: r.value, count: r.count }] : [])),
    }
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
    const [cells, ministries] = await Promise.all([
      db.select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.type, 'cell')),
      db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .where(eq(groups.type, 'ministry')),
    ])

    return {
      ...resolution,
      description: describeSegment(data, {
        cells: new Map(cells.map((c) => [c.id, c.name])),
        ministries: new Map(ministries.map((m) => [m.id, m.name])),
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
