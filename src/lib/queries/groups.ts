/**
 * Client-safe React Query options for cells and ministries.
 *
 * Separate from `src/lib/server/groups.ts` because a plain export beside the
 * server functions stops Start stubbing that module and ships the schema to
 * the browser (CLAUDE.md §1). The group-type labels a component also needs are
 * in `src/lib/groups.ts` for the same reason.
 */
import { fetchGroups } from '@/lib/server/groups'

export const groupsQueryOptions = {
  queryKey: ['groups'] as const,
  queryFn: () => fetchGroups(),
}
