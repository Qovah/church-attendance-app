/**
 * Client-safe React Query options for per-cell roll completion.
 *
 * Separate from `src/lib/server/cell-rolls.ts` for the usual reason: that
 * module is only replaced by a client stub while every export is a
 * `createServerFn`, so one plain object beside them would ship the database
 * schema to the browser (CLAUDE.md §1).
 */
import { fetchAccountability, fetchCellRolls, fetchMyLeadership } from '@/lib/server/cell-rolls'

export const cellRollsQueryOptions = (serviceId: string) => ({
  queryKey: ['cell-rolls', serviceId] as const,
  queryFn: () => fetchCellRolls({ data: { serviceId } }),
})

export const accountabilityQueryOptions = (limit = 6) => ({
  queryKey: ['accountability', limit] as const,
  queryFn: () => fetchAccountability({ data: { limit } }),
})

/**
 * What the signed-in person leads.
 *
 * Loaded by the dashboard for everybody: the server returns empty lists to
 * anyone who leads nothing, so "do I lead a cell" is answered server-side
 * rather than guessed in the browser.
 */
export const myLeadershipQueryOptions = {
  queryKey: ['my-leadership'] as const,
  queryFn: () => fetchMyLeadership(),
}
