/**
 * Client-safe React Query options for the member roster.
 *
 * Kept out of `src/lib/server/members.ts` so every export there remains a
 * `createServerFn` and the module is replaced by a client stub rather than
 * bundled for the browser (CLAUDE.md §1).
 */
import { fetchMember, fetchMembers } from '@/lib/server/members'

export const membersQueryOptions = {
  queryKey: ['members'] as const,
  queryFn: () => fetchMembers(),
}

export const memberQueryOptions = (id: string) => ({
  queryKey: ['member', id] as const,
  queryFn: () => fetchMember({ data: { id } }),
})
