/**
 * Client-safe React Query options for user administration.
 *
 * Outside `src/lib/server/users.ts` so that module exports only server
 * functions and is stubbed for the browser (CLAUDE.md §1). The password-length
 * constant the forms validate against is in `src/lib/passwords.ts`.
 */
import { fetchDeliverySetting, fetchUsers } from '@/lib/server/users'

export const usersQueryOptions = {
  queryKey: ['users'] as const,
  queryFn: () => fetchUsers(),
}

/**
 * The default channel for a new account's first password, plus whether each
 * channel is actually configured. Read by the Users screen (to set it) and the
 * member page (to default the grant dialog), so it lives here rather than
 * being fetched twice.
 */
export const deliverySettingQueryOptions = {
  queryKey: ['delivery-setting'],
  queryFn: () => fetchDeliverySetting(),
}
