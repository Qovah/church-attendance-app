/**
 * Client-safe React Query options for the member roster.
 *
 * Kept out of `src/lib/server/members.ts` so every export there remains a
 * `createServerFn` and the module is replaced by a client stub rather than
 * bundled for the browser (CLAUDE.md §1).
 */
import {
  fetchMember,
  fetchMembers,
  fetchRegistrationServices,
  findSimilarMembers,
} from '@/lib/server/members'

export const membersQueryOptions = {
  queryKey: ['members'] as const,
  queryFn: () => fetchMembers(),
}

export const memberQueryOptions = (id: string) => ({
  queryKey: ['member', id] as const,
  queryFn: () => fetchMember({ data: { id } }),
})

/**
 * Probable duplicates for what is currently typed into the member form.
 *
 * Keyed on the values themselves so React Query caches per distinct name, and
 * `enabled` is the caller's business — the form only asks once there is enough
 * of a name to be worth asking about.
 */
export const similarMembersQueryOptions = (input: {
  name: string
  phone: string | null
  gender: 'male' | 'female' | null
  excludeId: string | null
}) => ({
  queryKey: ['similar-members', input] as const,
  queryFn: () => findSimilarMembers({ data: input }),
  /* A roster scan per keystroke is already debounced upstream; don't refetch. */
  staleTime: 60_000,
})

export const registrationServicesQueryOptions = {
  queryKey: ['registration-services'] as const,
  queryFn: () => fetchRegistrationServices(),
}
