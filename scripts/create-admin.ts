/**
 * Bootstrap the first administrator.
 *
 *   pnpm tsx scripts/create-admin.ts --name "Nana Gaisie" --phone 0244123456 [--password "..."] [--email "..."]
 *
 * Needed because self-signup is deliberately disabled: accounts are created by
 * an administrator, and phone OTP only ever signs in a user who already
 * exists. That leaves a chicken-and-egg problem for the very first account,
 * which this script solves — and only this script, run by someone with
 * database access.
 *
 * After this, further users are created in the app's own user-management UI.
 */
import 'dotenv/config'
import { eq } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { user as userTable } from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'
import { parsePhone } from '../src/lib/phone'

function arg(flag: string): string | undefined {
  const argv = process.argv.slice(2)
  const i = argv.indexOf(flag)
  return i >= 0 ? argv[i + 1] : undefined
}

async function main() {
  const name = arg('--name')
  const rawPhone = arg('--phone')
  const password = arg('--password')
  const emailArg = arg('--email')

  if (!name || !rawPhone || !password) {
    throw new Error(
      'Usage: pnpm tsx scripts/create-admin.ts --name "Full Name" --phone 0244123456 --password "..." [--email "..."]',
    )
  }
  /*
   * Required, not optional, since sign-in became password-only. An admin
   * created without one looks fine in the user list and cannot log in — and
   * this is the *first* admin, so there is nobody to fix it for them.
   */
  if (password.length < 10) throw new Error('Password must be at least 10 characters.')

  const phone = parsePhone(rawPhone)
  if (!phone.ok) {
    throw new Error(
      `Could not parse "${rawPhone}" as a phone number (include the country code for foreign numbers) (${phone.reason}).`,
    )
  }

  const email = emailArg ?? syntheticEmailForPhone(phone.e164)

  const existing = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (existing) {
    // Idempotent: promote rather than fail, so re-running is safe.
    await db
      .update(userTable)
      .set({ role: 'admin', banned: false })
      .where(eq(userTable.id, existing.id))
    console.info(`User ${email} already existed — promoted to admin.`)
    return
  }

  const ctx = await auth.$context

  const created = await ctx.internalAdapter.createUser(
    {
      name,
      email,
      emailVerified: false,
      role: 'admin',
      phoneNumber: phone.e164,
      phoneNumberVerified: true,
      banned: false,
    },
    { method: 'admin' },
  )

  await ctx.internalAdapter.createAccount({
    userId: created.id,
    providerId: 'credential',
    accountId: created.id,
    password: await ctx.password.hash(password),
  })

  console.info(`\nAdmin created.`)
  console.info(`  name:  ${name}`)
  console.info(`  phone: ${phone.e164}`)
  console.info(`  email: ${email}${emailArg ? '' : '  (synthetic, non-routable)'}`)
  console.info('\nSign in with that phone number (or email) and the password you just set.')
}

main()
  .catch((error: unknown) => {
    console.error('\nFailed:', error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => pool.end())
