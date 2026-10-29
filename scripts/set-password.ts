/**
 * Set a user's password from the command line.
 *
 *   pnpm auth:set-password +233207678955
 *   pnpm auth:set-password nana@example.com 'a long passphrase'
 *
 * This exists to solve a chicken-and-egg that has no in-app answer: sign-in is
 * password-only and passwords are set by administrators, so the *first*
 * administrator has no way in. It is also the recovery path if every admin
 * account is somehow locked out at once — a real risk for a church with two
 * technical people and a Sunday deadline.
 *
 * It deliberately requires shell access to the server and the database
 * credentials, which is the only authorisation it can meaningfully check.
 *
 * The password is read from a prompt when not passed as an argument, so it
 * does not have to be typed into shell history. The account is flagged
 * `mustChangePassword` either way: whoever runs this is not necessarily the
 * person who owns the account.
 */
import 'dotenv/config'
import { createInterface } from 'node:readline/promises'
import { eq, or } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { user as userTable } from '../src/db/schema'
import { auth } from '../src/lib/auth'
import { toE164 } from '../src/lib/phone'

const MIN_LENGTH = 10

async function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await rl.question(question)).trim()
  } finally {
    rl.close()
  }
}

async function main() {
  const identifier = process.argv[2]
  if (!identifier) {
    console.error('Usage: pnpm auth:set-password <phone-or-email> [password]')
    process.exit(1)
  }

  /* Accept a phone in any of the shapes a human might type it. */
  const e164 = toE164(identifier)
  const account = await db.query.user.findFirst({
    where: or(
      eq(userTable.email, identifier.toLowerCase()),
      ...(e164 ? [eq(userTable.phoneNumber, e164)] : []),
    ),
  })

  if (!account) {
    console.error(`No account matches "${identifier}".`)
    const all = await db
      .select({ name: userTable.name, phone: userTable.phoneNumber, email: userTable.email })
      .from(userTable)
    console.error('\nKnown accounts:')
    for (const u of all) console.error(`  ${u.name} — ${u.phone ?? '(no phone)'} / ${u.email}`)
    await pool.end()
    process.exit(1)
  }

  const password = process.argv[3] ?? (await prompt(`New password for ${account.name}: `))
  if (password.length < MIN_LENGTH) {
    console.error(`Password must be at least ${MIN_LENGTH} characters.`)
    await pool.end()
    process.exit(1)
  }

  const ctx = await auth.$context
  const hashed = await ctx.password.hash(password)

  const existing = await ctx.internalAdapter.findCredentialAccount(account.id)
  if (existing) {
    await ctx.internalAdapter.updatePassword(account.id, hashed)
  } else {
    await ctx.internalAdapter.createAccount({
      userId: account.id,
      providerId: 'credential',
      accountId: account.id,
      password: hashed,
    })
  }

  /*
   * Phone sign-in needs a verified number, and there is no OTP round-trip any
   * more to set that flag. Running this command is the vouching.
   */
  await db
    .update(userTable)
    .set({ mustChangePassword: true, phoneNumberVerified: Boolean(account.phoneNumber) })
    .where(eq(userTable.id, account.id))

  /* A password reset usually means somebody else may have had access. */
  await ctx.internalAdapter.deleteUserSessions(account.id)

  console.info(
    `\nPassword set for ${account.name} (${account.phoneNumber ?? account.email}).\n` +
      `They will be asked to choose their own password at next sign-in.\n` +
      `Any existing sessions have been signed out.`,
  )
  await pool.end()
}

main().catch(async (error) => {
  console.error(error)
  await pool.end()
  process.exit(1)
})
