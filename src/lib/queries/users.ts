/**
 * Client-safe React Query options for user administration.
 *
 * Outside `src/lib/server/users.ts` so that module exports only server
 * functions and is stubbed for the browser (CLAUDE.md §1). The password-length
 * constant the forms validate against is in `src/lib/passwords.ts`.
 */
import { fetchDeliverySetting, fetchGrantableMembers, fetchUsers } from '@/lib/server/users'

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

/**
 * Members who could be given a login: on the roll, not merged away, and not
 * already linked to an account.
 *
 * Fetched only when the "Add a person" dialog is open — it is ~900 rows, and
 * nobody browsing the user list has asked for them.
 */
export const grantableMembersQueryOptions = {
  queryKey: ['grantable-members'] as const,
  queryFn: () => fetchGrantableMembers(),
}
