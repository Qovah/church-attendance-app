/**
 * Client-safe React Query options for the import history.
 *
 * Separate from `src/lib/server/imports.ts` so that module exports server
 * functions and nothing else, and is therefore stubbed for the browser
 * (CLAUDE.md §1).
 */
import { fetchImportBatches } from '@/lib/server/imports'

export const importBatchesQueryOptions = {
  queryKey: ['import-batches'] as const,
  queryFn: () => fetchImportBatches(),
}
