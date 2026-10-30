/**
 * Client-safe React Query options for the session.
 *
 * Query options live here rather than beside the server function because of
 * trap 11 (CLAUDE.md §1): TanStack Start only swaps a server module for a
 * client stub when *every* one of its exports is a `createServerFn`. A single
 * plain `export const fooQueryOptions` is enough to make a route that imports
 * it pull the whole server module — and its top-level `import { db } from
 * '@/db'` — into the browser bundle.
 *
 * Importing the server *function* here is fine: that is precisely the export
 * Start replaces with a stub.
 */
import { fetchSession } from '@/lib/server/session'

export const sessionQueryOptions = {
  queryKey: ['session'] as const,
  queryFn: () => fetchSession(),
  staleTime: 60_000,
}
