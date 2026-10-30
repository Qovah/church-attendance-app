/**
 * Client-safe React Query options for service types.
 *
 * Kept apart from `src/lib/server/service-types.ts` so that module stays
 * all-`createServerFn` and Start can stub it out of the client bundle
 * (CLAUDE.md §1).
 */
import { fetchServiceTypes } from '@/lib/server/service-types'

export const serviceTypesQueryOptions = {
  queryKey: ['service-types'] as const,
  queryFn: () => fetchServiceTypes(),
}
