/**
 * Client-safe React Query options for roles.
 *
 * Outside `src/lib/server/roles.ts` so that module keeps exporting only
 * server functions and is stubbed for the browser (CLAUDE.md §1). The
 * permission vocabulary the roles screen renders lives in
 * `src/lib/permission-catalog.ts`, which is pure and safe on both sides.
 */
import { fetchRoleHolders, fetchRoles } from '@/lib/server/roles'

export const rolesQueryOptions = {
  queryKey: ['roles'] as const,
  queryFn: () => fetchRoles(),
}

export const roleHoldersQueryOptions = (roleId: string) => ({
  queryKey: ['roles', roleId, 'holders'] as const,
  queryFn: () => fetchRoleHolders({ data: { roleId } }),
})
