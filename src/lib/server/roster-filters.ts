/**
 * Shared SQL predicates for roster queries. Server-only.
 *
 * These are drizzle expressions over `@/db/schema`, so they can never be
 * imported by a component. They live in their own module rather than beside
 * `fetchRosterHealth` because `src/lib/server/roster.ts` has to export nothing
 * but server functions to stay out of the client bundle (CLAUDE.md §1).
 */
import { and, eq, isNull, sql } from 'drizzle-orm'
import { members } from '@/db/schema'

/**
 * Order names the way a person reading a list expects.
 *
 * Postgres sorts by byte value under the C collation, so every SHOUTED name
 * sorts above every ordinary one — the roster opened on "ABIGAIL OWUSUA",
 * "AARON MENSAH", … and only reached "Aaron Asante" after the capitals ran
 * out. That is not a cosmetic complaint: somebody scanning a thousand names
 * for one person looks where the alphabet says it should be, and gives up when
 * it is not there.
 *
 * The roster is imported from a spreadsheet that mixes conventions freely, so
 * casing carries no meaning and should carry no weight in the ordering.
 *
 * `lower()` rather than a collation change because it is local to the query
 * and needs no migration. It does cost the index on display_name; if the list
 * ever slows down, the fix is `CREATE INDEX ... ON members (lower(display_name))`,
 * not reverting this.
 */
export const byName = sql`lower(${members.displayName})`

/**
 * Every roster query must exclude merged tombstones, or duplicates reappear in
 * counts the moment someone merges them. Defined once and reused so it can't
 * be forgotten per-query.
 */
export const notMerged = isNull(members.mergedIntoId)
export const liveMember = and(eq(members.status, 'active'), notMerged)
