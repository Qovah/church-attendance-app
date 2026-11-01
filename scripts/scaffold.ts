/**
 * Set an empty database up for its first service.
 *
 * A wiped database has a schema and nothing in it: the seeded roles and the
 * Unassigned cell were inserted by migrations, and a migration already marked
 * as applied never runs again. So this re-creates them, and then creates the
 * one login that can do everything else from inside the app.
 *
 * Deliberately refuses to run against a database that already has logins.
 * Its whole purpose is the first account on an empty instance, and an
 * accidental second run on a live roster would be a new administrator nobody
 * asked for.
 *
 *   pnpm tsx scripts/scaffold.ts --name "Nana Gaisie" --phone 0207678955
 *
 * The password is generated and printed once. It must be changed on first
 * sign-in, which the app enforces.
 */
import 'dotenv/config'
import { eq, sql } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { groups, rolePermissions, roles, user as userTable, userRoles } from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'
import { generateTemporaryPassword } from '../src/lib/passwords'
import { parsePhone } from '../src/lib/phone'
import { PERMISSIONS, SEEDED_ROLES, withPrerequisites } from '../src/lib/permission-catalog'

function arg(flag: string): string | null {
  const i = process.argv.indexOf(flag)
  return i === -1 ? null : (process.argv[i + 1] ?? null)
}

/**
 * The role the app refuses to break: always every permission, never editable,
 * never left with nobody holding it. Recreated here because migration 0016
 * inserted it and will not run again.
 */
const SUPERUSER = {
  slug: 'superuser',
  name: 'System Administrator',
  description:
    'Always has every permission. Cannot be edited, deleted, or left with nobody holding it.',
}

async function main() {
  const name = arg('--name')
  const phoneRaw = arg('--phone')
  const force = process.argv.includes('--force')

  if (!name || !phoneRaw) {
    console.error('Usage: pnpm tsx scripts/scaffold.ts --name "Full Name" --phone 0241234567')
    process.exitCode = 1
    return
  }

  const parsed = parsePhone(phoneRaw)
  if (!parsed.ok) {
    console.error(
      `"${phoneRaw}" is not a valid phone number. For foreign numbers, include the country code (${parsed.reason}).`,
    )
    process.exitCode = 1
    return
  }
  const phone = parsed.e164

  const [tally] = await db.select({ count: sql<number>`count(*)::int` }).from(userTable)
  const existingUsers = tally?.count ?? 0
  if (existingUsers > 0 && !force) {
    console.error(
      `This database already has ${existingUsers} login(s). Scaffolding is for an empty\n` +
        'instance. Add people from the Users screen instead, or pass --force if you are\n' +
        'certain.',
    )
    process.exitCode = 1
    return
  }

  /* --- roles --------------------------------------------------------- */
  const wanted = [
    { ...SUPERUSER, permissions: [...PERMISSIONS], isProtected: true },
    ...SEEDED_ROLES.map((r) => ({ ...r, permissions: [...r.permissions], isProtected: false })),
  ]

  for (const role of wanted) {
    const [row] = await db
      .insert(roles)
      .values({
        slug: role.slug,
        name: role.name,
        description: role.description,
        isSeeded: true,
        isProtected: role.isProtected,
      })
      .onConflictDoNothing({ target: roles.slug })
      .returning({ id: roles.id })

    const id = row?.id ?? (await db.query.roles.findFirst({ where: eq(roles.slug, role.slug) }))?.id
    if (!id) throw new Error(`Could not create the ${role.name} role.`)

    /*
     * Closed over prerequisites, exactly as the Roles screen does, so a
     * scaffolded role cannot be one of the half-working sets this is meant to
     * stop existing.
     */
    const granted = withPrerequisites(role.permissions)
    await db.delete(rolePermissions).where(eq(rolePermissions.roleId, id))
    await db
      .insert(rolePermissions)
      .values(granted.map((permission) => ({ roleId: id, permission })))
    console.info(`  role ${role.name} — ${granted.length} permissions`)
  }

  /* --- the cell that holds everybody who has no cell ------------------ */
  const bucket = await db.query.groups.findFirst({ where: eq(groups.isUnassignedBucket, true) })
  if (!bucket) {
    await db.insert(groups).values({
      name: 'Unassigned',
      type: 'cell',
      isUnassignedBucket: true,
      isActive: true,
    })
    console.info('  cell Unassigned — created')
  } else {
    console.info('  cell Unassigned — already there')
  }

  /* --- the first login ------------------------------------------------ */
  const email = syntheticEmailForPhone(phone)
  const password = generateTemporaryPassword()
  const ctx = await auth.$context

  await ctx.internalAdapter.createUser(
    {
      name,
      email,
      emailVerified: false,
      role: 'superuser',
      phoneNumber: phone,
      phoneNumberVerified: true,
      banned: false,
    },
    { method: 'admin' },
  )

  const account = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (!account) throw new Error('The login was not created.')

  await ctx.internalAdapter.createAccount({
    userId: account.id,
    providerId: 'credential',
    accountId: account.id,
    password: await ctx.password.hash(password),
  })

  /* Forced change on first sign-in: this password has been read by two people. */
  await db.update(userTable).set({ mustChangePassword: true }).where(eq(userTable.id, account.id))

  const superuser = await db.query.roles.findFirst({ where: eq(roles.slug, 'superuser') })
  if (!superuser) throw new Error('The System Administrator role is missing.')
  await db.insert(userRoles).values({ userId: account.id, roleId: superuser.id })

  console.info(`\n  ${name} can now sign in.`)
  console.info(`  Phone:    ${phone}`)
  console.info(`  Password: ${password}`)
  console.info('\n  Not stored anywhere and not shown again. It must be changed on first sign-in.')
}

main()
  .catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => pool.end())
