/**
 * Client-safe React Query options for user administration.
 *
 * Outside `src/lib/server/users.ts` so that module exports only server
 * functions and is stubbed for the browser (CLAUDE.md §1). The password-length
 * constant the forms validate against is in `src/lib/passwords.ts`.
 */
import { fetchUsers } from '@/lib/server/users'

export const usersQueryOptions = {
  queryKey: ['users'] as const,
  queryFn: () => fetchUsers(),
}
