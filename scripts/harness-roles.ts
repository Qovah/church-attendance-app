/**
 * Shared harness helper: put a throwaway account on a role.
 *
 * The check suites used to express "sign in as a cell leader" by writing
 * `user.role = 'group_leader'`, because that string WAS the authorisation.
 * Roles are rows now, so the equivalent is an assignment in `user_roles` —
 * and every harness needs the same three lines.
 *
 * Looks the role up by slug, which is why slugs are never regenerated on
 * rename: a harness asking for `group_leader` must keep working after
 * somebody renames the role to "Cell Captain".
 */
import { eq } from 'drizzle-orm'
import { db } from '../src/db'
import { roles, user as userTable, userRoles } from '../src/db/schema'

export async function assignRoleBySlug(userId: string, slug: string): Promise<void> {
  const role = await db.query.roles.findFirst({ where: eq(roles.slug, slug) })
  if (!role) {
    throw new Error(
      `No role with slug "${slug}". The seed migration should have created it — run pnpm db:migrate.`,
    )
  }

  /* Replace rather than add, so a harness switching roles mid-run really does
     drop the permissions it had before. */
  await db.delete(userRoles).where(eq(userRoles.userId, userId))
  await db.insert(userRoles).values({ userId, roleId: role.id })
  await db.update(userTable).set({ role: slug }).where(eq(userTable.id, userId))
}
