/**
 * Client-safe React Query options for segments.
 *
 * `src/lib/server/segments.ts` re-exports its types (erased at compile time,
 * so harmless) but must not export plain values, or a route importing one
 * evaluates the segment engine — and the database — in the browser
 * (CLAUDE.md §1).
 */
import { fetchSavedSegments, fetchSegmentOptions } from '@/lib/server/segments'

export const segmentOptionsQueryOptions = {
  queryKey: ['segment-options'] as const,
  queryFn: () => fetchSegmentOptions(),
}

export const savedSegmentsQueryOptions = {
  queryKey: ['saved-segments'] as const,
  queryFn: () => fetchSavedSegments(),
}
