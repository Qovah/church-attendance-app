/**
 * Client-safe React Query options for segments.
 *
 * `src/lib/server/segments.ts` re-exports its types (erased at compile time,
 * so harmless) but must not export plain values, or a route importing one
 * evaluates the segment engine — and the database — in the browser
 * (CLAUDE.md §1).
 */
import {
  fetchSavedSegments,
  fetchSegmentMemberNames,
  fetchSegmentOptions,
  searchSegmentMembers,
} from '@/lib/server/segments'

export const segmentOptionsQueryOptions = {
  queryKey: ['segment-options'] as const,
  queryFn: () => fetchSegmentOptions(),
}

export const savedSegmentsQueryOptions = {
  queryKey: ['saved-segments'] as const,
  queryFn: () => fetchSavedSegments(),
}

/**
 * Name search for the individual-recipient picker.
 *
 * Disabled below two characters to match the server's own floor, so a single
 * keystroke does not fire a request that will only be rejected.
 */
export const memberSearchQueryOptions = (query: string) => ({
  queryKey: ['segment-member-search', query] as const,
  queryFn: () => searchSegmentMembers({ data: { query } }),
  enabled: query.trim().length >= 2,
})

/** Labels for ids the builder was handed, e.g. from a saved segment. */
export const segmentMemberNamesQueryOptions = (ids: string[]) => ({
  queryKey: ['segment-member-names', [...ids].toSorted().join(',')] as const,
  queryFn: () => fetchSegmentMemberNames({ data: { ids } }),
  enabled: ids.length > 0,
})
