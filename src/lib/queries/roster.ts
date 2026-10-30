/**
 * Client-safe React Query options for roster health.
 *
 * Outside `src/lib/server/roster.ts` so that module exports nothing but server
 * functions and is stubbed for the browser (CLAUDE.md §1). The shared SQL
 * predicates that used to sit beside it are server-only and moved to
 * `src/lib/server/roster-filters.ts`.
 */
import { fetchRosterHealth } from '@/lib/server/roster'

export const rosterHealthQueryOptions = {
  queryKey: ['roster-health'] as const,
  queryFn: () => fetchRosterHealth(),
}
