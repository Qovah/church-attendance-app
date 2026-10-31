/**
 * Turning the roles a login holds into what it may actually do.
 *
 * This is the one place that reads the roles tables for authorisation. It runs
 * on every request that touches a server function, so it is one query.
 *
 * WARNING — plain exports, so this must never be imported by a route or a
 * component: it reaches `@/db` (CLAUDE.md §1). The client gets the resolved
 * list through `fetchSession`, as a hint for hiding UI only.
 */
import { eq, inArray } from 'drizzle-orm'
import { db } from '@/db'
import { rolePermissions, roles, userRoles } from '@/db/schema'
import type { Permission, RoleScope } from '@/lib/permission-catalog'
import { NO_PERMISSIONS, isPermission, widestScope } from '@/lib/permission-catalog'

export type ResolvedAccess = {
  permissions: ReadonlySet<Permission>
  scope: RoleScope
  /** For display, and for answering "why can this person do that?". */
  roles: { id: string; slug: string; name: string }[]
}

export const NO_ACCESS: ResolvedAccess = {
  permissions: NO_PERMISSIONS,
  /*
   * `own_cell`, not `all`, for somebody with no roles. It should not matter —
   * they hold no permissions, so every check fails first — but if a future
   * code path ever reads the scope without checking a permission, the safe
   * answer is the narrow one.
   */
  scope: 'own_cell',
  roles: [],
}

/**
 * Resolve one login's permissions and scope.
 *
 * Permissions are the **union** across roles held, and scope is the
 * **widest**: adding a role must never take access away. A row naming a
 * permission the catalogue no longer contains is dropped here rather than
 * passed along, so removing a feature cannot leave a dangling grant that some
 * future string comparison accidentally matches.
 */
export async function resolveAccess(userId: string): Promise<ResolvedAccess> {
  const held = await db
    .select({
      id: roles.id,
      slug: roles.slug,
      name: roles.name,
      scope: roles.scope,
    })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, userId))

  if (held.length === 0) return NO_ACCESS

  const granted = await db
    .select({ permission: rolePermissions.permission })
    .from(rolePermissions)
    .where(
      inArray(
        rolePermissions.roleId,
        held.map((r) => r.id),
      ),
    )

  const permissions = new Set<Permission>()
  for (const row of granted) {
    if (isPermission(row.permission)) permissions.add(row.permission)
  }

  return {
    permissions,
    scope: widestScope(held.map((r) => (r.scope === 'own_cell' ? 'own_cell' : 'all'))),
    roles: held.map((r) => ({ id: r.id, slug: r.slug, name: r.name })),
  }
}
