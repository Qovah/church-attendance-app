/**
 * Client-safe React Query options for duplicate adjudication.
 *
 * Lives outside `src/lib/server/duplicates.ts` so that module stays
 * all-`createServerFn` and keeps being stubbed out of the browser bundle
 * (CLAUDE.md §1).
 */
import { fetchDuplicates } from '@/lib/server/duplicates'

export const duplicatesQueryOptions = {
  queryKey: ['duplicates'] as const,
  queryFn: () => fetchDuplicates(),
}
