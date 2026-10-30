/**
 * Shared SQL predicates for roster queries. Server-only.
 *
 * These are drizzle expressions over `@/db/schema`, so they can never be
 * imported by a component. They live in their own module rather than beside
 * `fetchRosterHealth` because `src/lib/server/roster.ts` has to export nothing
 * but server functions to stay out of the client bundle (CLAUDE.md §1).
 */
import { and, eq, isNull } from 'drizzle-orm'
import { members } from '@/db/schema'

/**
 * Every roster query must exclude merged tombstones, or duplicates reappear in
 * counts the moment someone merges them. Defined once and reused so it can't
 * be forgotten per-query.
 */
export const notMerged = isNull(members.mergedIntoId)
export const liveMember = and(eq(members.status, 'active'), notMerged)
