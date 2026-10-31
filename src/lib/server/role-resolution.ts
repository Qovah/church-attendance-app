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
import type { Permission } from '@/lib/permission-catalog'
import { NO_PERMISSIONS, PERMISSIONS, isPermission } from '@/lib/permission-catalog'

export type ResolvedAccess = {
  permissions: ReadonlySet<Permission>
  /** For display, and for answering "why can this person do that?". */
  roles: { id: string; slug: string; name: string }[]
  /** True when one of those roles is the protected superuser. */
  isSuperuser: boolean
}

export const NO_ACCESS: ResolvedAccess = {
  permissions: NO_PERMISSIONS,
  roles: [],
  isSuperuser: false,
}

/**
 * Resolve one login's permissions.
 *
 * The **union** across roles held: adding a role must never take access away.
 * A row naming a permission the catalogue no longer contains is dropped here
 * rather than passed along, so removing a feature cannot leave a dangling grant that some
 * future string comparison accidentally matches.
 */
export async function resolveAccess(userId: string): Promise<ResolvedAccess> {
  const held = await db
    .select({
      id: roles.id,
      slug: roles.slug,
      name: roles.name,
      isProtected: roles.isProtected,
    })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, userId))

  if (held.length === 0) return NO_ACCESS

  /*
   * The protected role carries every permission in the catalogue, resolved
   * here rather than read from `role_permissions`. That way a permission
   * added in a later release is included the moment it exists — a superuser
   * who silently lacks the newest permission is exactly the lockout this role
   * is here to prevent.
   */
  if (held.some((r) => r.isProtected)) {
    return {
      permissions: new Set<Permission>(PERMISSIONS),
      roles: held.map((r) => ({ id: r.id, slug: r.slug, name: r.name })),
      isSuperuser: true,
    }
  }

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
    roles: held.map((r) => ({ id: r.id, slug: r.slug, name: r.name })),
    isSuperuser: false,
  }
}
