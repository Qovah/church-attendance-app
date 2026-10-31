/**
 * Managing roles.
 *
 * Every export is a `createServerFn`, so a route may import this (CLAUDE.md
 * §1). The resolution used for authorisation lives in
 * `src/lib/server/role-resolution.ts`, which has plain exports and must not be
 * route-imported; the vocabulary is in `src/lib/permission-catalog.ts`.
 *
 * One thing to be clear-eyed about: `roles.update` is the most powerful
 * permission in the app. Anybody holding it can grant themselves anything,
 * including `roles.update` on a role they already hold. That is inherent to
 * letting administrators define roles, not an oversight — it is why the roles
 * screen says so next to the checkbox.
 */
import { createServerFn } from '@tanstack/react-start'
import { asc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { rolePermissions, roles, userRoles } from '@/db/schema'
import { PERMISSIONS, type Permission, withPrerequisites } from '@/lib/permission-catalog'
import { recordAudit } from '@/lib/server/audit'
import { requirePermission } from '@/lib/server/middleware'

export type RoleSummary = {
  id: string
  slug: string
  name: string
  description: string | null
  isSeeded: boolean
  /** Locked: cannot be edited, deleted, or left with nobody holding it. */
  isProtected: boolean
  permissions: Permission[]
  /** How many logins hold it — what makes deleting one a decision. */
  holders: number
}

export const fetchRoles = createServerFn({ method: 'GET' })
  .middleware([requirePermission('roles.read')])
  .handler(async (): Promise<RoleSummary[]> => {
    const rows = await db
      .select({
        id: roles.id,
        slug: roles.slug,
        name: roles.name,
        description: roles.description,
        isSeeded: roles.isSeeded,
        isProtected: roles.isProtected,
        holders: db.$count(userRoles, eq(userRoles.roleId, roles.id)),
      })
      .from(roles)
      .orderBy(asc(roles.name))

    const granted = await db
      .select({ roleId: rolePermissions.roleId, permission: rolePermissions.permission })
      .from(rolePermissions)

    const byRole = new Map<string, Permission[]>()
    for (const row of granted) {
      /* Rows naming a permission the catalogue no longer has are dropped. */
      if (!(PERMISSIONS as readonly string[]).includes(row.permission)) continue
      const list = byRole.get(row.roleId) ?? []
      list.push(row.permission as Permission)
      byRole.set(row.roleId, list)
    }

    return rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      description: r.description,
      isSeeded: r.isSeeded,
      isProtected: r.isProtected,
      /* A protected role is every permission by definition, not by its rows. */
      permissions: r.isProtected ? [...PERMISSIONS] : (byRole.get(r.id) ?? []),
      holders: Number(r.holders),
    }))
  })

/**
 * A slug from a name: lowercase, words joined by underscores.
 *
 * Generated once at creation and never regenerated on rename, because the
 * slug is what scripts and harnesses look roles up by — a rename must not
 * break them.
 */
function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return base || 'role'
}

const roleInput = z.object({
  name: z.string().trim().min(2, 'Give the role a name.').max(60),
  description: z.string().trim().max(300).nullable().default(null),
  permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length),
})

export const createRole = createServerFn({ method: 'POST' })
  .middleware([requirePermission('roles.create')])
  .validator((data: unknown) => roleInput.parse(data))
  .handler(async ({ data, context }) => {
    /* Make the slug unique by suffixing, rather than refusing a duplicate
       name: two roles called "Media" is the user's business, not an error. */
    const base = slugify(data.name)
    const taken = new Set((await db.select({ slug: roles.slug }).from(roles)).map((r) => r.slug))
    let slug = base
    for (let n = 2; taken.has(slug); n += 1) slug = `${base}_${n}`

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(roles)
        .values({
          slug,
          name: data.name,
          description: data.description,
          createdBy: context.user.id,
        })
        .returning({ id: roles.id })
      if (!row) throw new Error('Could not create that role.')

      /*
       * Closed over prerequisites here, not only in the editor. A role saved
       * by any other caller would otherwise grant a permission that cannot
       * function — which does not fail as "not allowed", it fails as an error
       * page on a screen the person was told they could use.
       */
      const granted = withPrerequisites(data.permissions)
      if (granted.length > 0) {
        await tx
          .insert(rolePermissions)
          .values(granted.map((permission) => ({ roleId: row.id, permission })))
      }
      return row
    })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'role.created',
      entityType: 'role',
      entityId: created.id,
      after: { name: data.name, permissions: withPrerequisites(data.permissions) },
    })

    return { ok: true as const, id: created.id }
  })

export const updateRole = createServerFn({ method: 'POST' })
  .middleware([requirePermission('roles.update')])
  .validator((data: unknown) => roleInput.extend({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.roles.findFirst({ where: eq(roles.id, data.id) })
    if (!existing) throw new Error('That role no longer exists.')
    if (existing.isProtected) {
      throw new Error(
        `${existing.name} cannot be changed. It exists so that there is always one account able to put things right, which only works if nobody can edit it — including you.`,
      )
    }

    const before = (
      await db
        .select({ permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(eq(rolePermissions.roleId, data.id))
    ).map((r) => r.permission)

    await db.transaction(async (tx) => {
      await tx
        .update(roles)
        .set({
          name: data.name,
          description: data.description,
          updatedAt: new Date(),
        })
        .where(eq(roles.id, data.id))

      /*
       * Replace wholesale rather than diffing. The client sends the complete
       * set it was shown, so two administrators editing one role cannot
       * interleave into a combination neither of them chose.
       */
      await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, data.id))
      const granted = withPrerequisites(data.permissions)
      if (granted.length > 0) {
        await tx
          .insert(rolePermissions)
          .values(granted.map((permission) => ({ roleId: data.id, permission })))
      }
    })

    /*
     * Audited as a before/after of the permission lists, not just "edited".
     * This is the row somebody will read when asking how a person came to be
     * able to do something, so the diff has to be in it.
     */
    await recordAudit({
      actorUserId: context.user.id,
      action: 'role.updated',
      entityType: 'role',
      entityId: data.id,
      before: { name: existing.name, permissions: before.toSorted() },
      after: { name: data.name, permissions: withPrerequisites(data.permissions).toSorted() },
    })

    return { ok: true as const }
  })

export const deleteRole = createServerFn({ method: 'POST' })
  .middleware([requirePermission('roles.delete')])
  .validator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.roles.findFirst({ where: eq(roles.id, data.id) })
    if (!existing) throw new Error('That role no longer exists.')
    if (existing.isProtected) {
      throw new Error(`${existing.name} cannot be deleted. It is the app's way back in.`)
    }

    const [holders] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(userRoles)
      .where(eq(userRoles.roleId, data.id))

    const heldBy = holders?.value ?? 0

    /*
     * A role in use is not deleted silently. Deleting it cascades the
     * assignments away, so everybody holding it quietly loses access — which
     * on a Sunday morning looks like the app breaking rather than like
     * somebody having changed a setting. Unassign first, deliberately.
     */
    if (heldBy > 0) {
      throw new Error(
        `${existing.name} is held by ${heldBy} ${heldBy === 1 ? 'person' : 'people'}. Move them to another role first — deleting it would take their access away without telling them.`,
      )
    }

    await db.delete(roles).where(eq(roles.id, data.id))

    await recordAudit({
      actorUserId: context.user.id,
      action: 'role.deleted',
      entityType: 'role',
      entityId: data.id,
      before: { name: existing.name },
    })

    return { ok: true as const }
  })

/**
 * Who holds which role, for the roles screen.
 *
 * Separate from `fetchRoles` because it is only needed when somebody expands
 * a role, and the roles list itself is loaded on every visit to the screen.
 */
export const fetchRoleHolders = createServerFn({ method: 'GET' })
  .middleware([requirePermission('roles.read')])
  .validator((data: unknown) => z.object({ roleId: z.string().uuid() }).parse(data))
  .handler(async ({ data }): Promise<{ id: string; name: string }[]> => {
    const { user } = await import('@/db/schema')
    return db
      .select({ id: user.id, name: user.name })
      .from(userRoles)
      .innerJoin(user, eq(user.id, userRoles.userId))
      .where(inArray(userRoles.roleId, [data.roleId]))
      .orderBy(asc(user.name))
  })
