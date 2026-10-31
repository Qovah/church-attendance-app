/**
 * Give an account a role, from the command line.
 *
 * This exists for one situation: nobody left in the app can manage roles. No
 * role is protected — an administrator may remove their own `roles.update`,
 * and the app will then correctly refuse to let them put it back. The way out
 * has to live outside the app, and it has to need database credentials, which
 * is exactly the bar it should clear.
 *
 *   pnpm tsx scripts/grant-role.ts --list
 *   pnpm tsx scripts/grant-role.ts --phone +233244000001 --role admin
 *   pnpm tsx scripts/grant-role.ts --phone +233244000001 --restore-admin
 *
 * `--restore-admin` recreates an Administrator role holding every permission
 * in the catalogue if one is missing, then grants it. That covers the worst
 * case — the role was deleted, not merely edited.
 *
 * It writes an audit row with no actor, which is honest: nobody did this
 * through the app, and a row claiming a user did it would be a lie in the one
 * log that exists to be trusted.
 */
import 'dotenv/config'
import { eq } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { auditLog, rolePermissions, roles, user as userTable, userRoles } from '../src/db/schema'
import { PERMISSIONS } from '../src/lib/permission-catalog'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i === -1 ? undefined : process.argv[i + 1]
}
const has = (name: string) => process.argv.includes(`--${name}`)

async function listEverything(): Promise<void> {
  const rows = await db.select().from(roles)
  console.info('\nRoles:')
  for (const r of rows) {
    const [{ value: perms } = { value: 0 }] = await db
      .select({ value: db.$count(rolePermissions, eq(rolePermissions.roleId, r.id)) })
      .from(roles)
      .where(eq(roles.id, r.id))
      .limit(1)
    console.info(
      `  ${r.slug.padEnd(16)} ${r.name.padEnd(24)} ${r.isProtected ? 'PROTECTED' : `permissions=${String(perms)}`}`,
    )
  }

  const users = await db
    .select({ id: userTable.id, name: userTable.name, phone: userTable.phoneNumber })
    .from(userTable)
  console.info('\nLogins:')
  for (const u of users) {
    const held = await db
      .select({ slug: roles.slug })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, u.id))
    console.info(
      `  ${(u.phone ?? '(no phone)').padEnd(16)} ${u.name.padEnd(24)} ${held.map((h) => h.slug).join(', ') || '(no roles)'}`,
    )
  }
  console.info()
}

async function main(): Promise<void> {
  if (has('list')) {
    await listEverything()
    await pool.end()
    return
  }

  const phone = arg('phone')
  if (!phone) {
    console.error(
      'Usage: pnpm tsx scripts/grant-role.ts --phone +233… (--role <slug> | --restore-admin)\n' +
        '       pnpm tsx scripts/grant-role.ts --list',
    )
    process.exitCode = 1
    await pool.end()
    return
  }

  const account = await db.query.user.findFirst({ where: eq(userTable.phoneNumber, phone) })
  if (!account) {
    console.error(`No login has the phone number ${phone}. Try --list.`)
    process.exitCode = 1
    await pool.end()
    return
  }

  let slug = arg('role')

  if (has('restore-admin')) {
    /*
     * Restores the PROTECTED role, which is the one that matters: it always
     * carries every permission, cannot be edited or deleted through the app,
     * and cannot be left with nobody holding it. The flag name is kept as
     * --restore-admin because that is what somebody locked out will type.
     */
    slug = 'superuser'
    const existing = await db.query.roles.findFirst({ where: eq(roles.slug, 'superuser') })
    const roleId =
      existing?.id ??
      (
        await db
          .insert(roles)
          .values({
            slug: 'superuser',
            name: 'System Administrator',
            description: 'Restored from the command line.',
            isSeeded: true,
            isProtected: true,
          })
          .returning({ id: roles.id })
      )[0]?.id

    if (!roleId) throw new Error('Could not create the Administrator role.')

    /* Top it back up to the full catalogue, whatever it holds now. */
    await db
      .insert(rolePermissions)
      .values(PERMISSIONS.map((permission) => ({ roleId, permission })))
      .onConflictDoNothing()
    console.info(
      `Administrator role ${existing ? 'topped up to' : 'created with'} ${PERMISSIONS.length} permissions.`,
    )
  }

  if (!slug) {
    console.error('Pass --role <slug> or --restore-admin. Use --list to see the slugs.')
    process.exitCode = 1
    await pool.end()
    return
  }

  const role = await db.query.roles.findFirst({ where: eq(roles.slug, slug) })
  if (!role) {
    console.error(`No role has the slug "${slug}". Try --list.`)
    process.exitCode = 1
    await pool.end()
    return
  }

  await db.insert(userRoles).values({ userId: account.id, roleId: role.id }).onConflictDoNothing()

  /* Keep the denormalised label in step with what the app would have set. */
  await db.update(userTable).set({ role: role.slug }).where(eq(userTable.id, account.id))

  await db.insert(auditLog).values({
    actorUserId: null,
    action: 'user.role_changed',
    entityType: 'user',
    entityId: account.id,
    after: { roles: [role.slug], via: 'scripts/grant-role.ts' },
  })

  console.info(`Granted "${role.name}" to ${account.name} (${phone}).`)
  await pool.end()
}

main().catch(async (error) => {
  console.error(error)
  process.exitCode = 1
  await pool.end()
})
