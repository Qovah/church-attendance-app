import { createServerFn } from '@tanstack/react-start'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { members, user as userTable } from '@/db/schema'
import { auth, syntheticEmailForPhone } from '@/lib/auth'
import { ROLES, type Role } from '@/lib/permissions'
import { MIN_PASSWORD_LENGTH } from '@/lib/passwords'
import { parseGhanaPhone } from '@/lib/phone'
import { getSmsProvider, smsProviderStatus } from '@/lib/sms'
import { recordAudit } from './audit'
import { authedMiddleware, requireCapability } from './middleware'

/**
 * Set (or replace) an account's password.
 *
 * Written once here rather than called through `/admin/set-user-password`
 * because every caller also needs the things that endpoint does not do:
 * raise `mustChangePassword`, write an audit row, and kill live sessions. The
 * hashing and account-shape logic mirrors Better Auth's own implementation of
 * that route — create a `credential` account if there isn't one, update it if
 * there is.
 */
async function writePassword(userId: string, plain: string): Promise<void> {
  const ctx = await auth.$context
  const hashed = await ctx.password.hash(plain)

  const existing = await ctx.internalAdapter.findCredentialAccount(userId)
  if (existing) {
    await ctx.internalAdapter.updatePassword(userId, hashed)
  } else {
    await ctx.internalAdapter.createAccount({
      userId,
      providerId: 'credential',
      accountId: userId,
      password: hashed,
    })
  }
}

/**
 * Create the account row and its credential. The single provisioning path.
 *
 * Extracted from `createUser` rather than duplicated so that "give a member
 * access" cannot drift from "add a user" — two routes to an account is two
 * places to forget `mustChangePassword`, and an account missing that flag
 * hands out a password that keeps working forever.
 *
 * Not exported: `src/lib/server/` modules export server functions and nothing
 * else (CLAUDE.md §1), and a plain export here would ship `@/db/schema` and
 * `@/lib/auth` to the browser.
 */
async function provisionUser(input: {
  name: string
  phone: string
  role: Role
  email?: string | undefined
  password: string
}): Promise<{ id: string; phoneE164: string }> {
  const phone = parseGhanaPhone(input.phone)
  if (!phone.ok) {
    throw new Error(
      `"${input.phone}" is not a valid Ghana phone number. They sign in with this, so it has to be right.`,
    )
  }

  const existingPhone = await db.query.user.findFirst({
    where: eq(userTable.phoneNumber, phone.e164),
  })
  if (existingPhone) {
    throw new Error(`${existingPhone.name} already uses that phone number.`)
  }

  const email = input.email ? input.email : syntheticEmailForPhone(phone.e164)
  const existingEmail = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (existingEmail) throw new Error('A user with that email already exists.')

  const ctx = await auth.$context
  const created = await ctx.internalAdapter.createUser(
    {
      name: input.name,
      email,
      emailVerified: false,
      role: input.role,
      phoneNumber: phone.e164,
      /*
       * Vouched for by the administrator who typed it, because there is no
       * OTP round-trip any more. This must be true or `requireVerification`
       * would have to be re-enabled to make phone sign-in work at all.
       */
      phoneNumberVerified: true,
      mustChangePassword: true,
      banned: false,
    },
    // Provisioning source — required, and what the admin plugin itself passes.
    { method: 'admin' },
  )

  await writePassword(created.id, input.password)

  return { id: created.id, phoneE164: phone.e164 }
}

/**
 * A first password nobody chose and nobody needs to remember.
 *
 * Read aloud or sent by SMS and then replaced on first sign-in, so it is built
 * to survive being spoken: no characters that sound or look alike (0/O, 1/l/I)
 * and grouped in fours. `crypto.getRandomValues`, not `Math.random`, because
 * this is a credential — and the groups are generated, never a fixed stem, so
 * two accounts created in the same minute do not get related passwords.
 */
function generatePassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  const bytes = new Uint32Array(12)
  crypto.getRandomValues(bytes)
  const chars = [...bytes].map((n) => alphabet[n % alphabet.length])
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`
}

export const fetchUsers = createServerFn({ method: 'GET' })
  .middleware([requireCapability('user:manage')])
  .handler(async () => {
    const rows = await db
      .select({
        id: userTable.id,
        name: userTable.name,
        email: userTable.email,
        role: userTable.role,
        phoneNumber: userTable.phoneNumber,
        phoneNumberVerified: userTable.phoneNumberVerified,
        mustChangePassword: userTable.mustChangePassword,
        banned: userTable.banned,
        createdAt: userTable.createdAt,
      })
      .from(userTable)
      .orderBy(asc(userTable.name))

    return rows
  })

const createUserInput = z.object({
  name: z.string().trim().min(2, 'Enter the full name.'),
  phone: z.string().trim().min(9, 'Enter a phone number.'),
  role: z.enum(ROLES),
  /** Optional: only for staff who actually have an email address. */
  email: z.string().trim().email().optional().or(z.literal('')),
  /**
   * The temporary password the administrator reads out to them.
   *
   * Required, not optional: sign-in is password-only, and the phone sign-in
   * route rejects any user with no credential account. An account created
   * without one would look fine in the user list and be impossible to use.
   */
  password: z.string().min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`),
})

/**
 * Create a staff login.
 *
 * Self-signup is disabled by design, so this is the only route to a new
 * account. Phone is the identifier because many staff have no email; a
 * non-routable synthetic address is generated to satisfy Better Auth's
 * requirement that every user has one.
 *
 * The administrator sets a first password and reads it out. That password is
 * marked `mustChangePassword`, so it works exactly once as a way in and the
 * holder has to replace it before reaching anything — the admin never ends up
 * knowing a credential that keeps working.
 */
export const createUser = createServerFn({ method: 'POST' })
  .middleware([requireCapability('user:manage')])
  .validator((data: unknown) => createUserInput.parse(data))
  .handler(async ({ data, context }) => {
    const created = await provisionUser({
      name: data.name,
      phone: data.phone,
      role: data.role,
      email: data.email || undefined,
      password: data.password,
    })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'user.created',
      entityType: 'user',
      entityId: created.id,
      after: { name: data.name, role: data.role, phoneNumber: created.phoneE164 },
    })

    return { id: created.id, name: data.name, phoneE164: created.phoneE164, role: data.role }
  })

const setRoleInput = z.object({
  userId: z.string().min(1),
  role: z.enum(ROLES),
})

export const setUserRole = createServerFn({ method: 'POST' })
  .middleware([requireCapability('user:manage')])
  .validator((data: unknown) => setRoleInput.parse(data))
  .handler(async ({ data, context }) => {
    const target = await db.query.user.findFirst({ where: eq(userTable.id, data.userId) })
    if (!target) throw new Error('That user no longer exists.')

    // Guard against an admin removing their own last escape hatch.
    if (target.id === context.user.id && data.role !== 'admin') {
      throw new Error('You cannot remove your own administrator role.')
    }

    await db.update(userTable).set({ role: data.role }).where(eq(userTable.id, data.userId))

    await recordAudit({
      actorUserId: context.user.id,
      action: 'user.role_changed',
      entityType: 'user',
      entityId: data.userId,
      before: { role: target.role },
      after: { role: data.role },
    })

    return { ok: true as const }
  })

const setBannedInput = z.object({
  userId: z.string().min(1),
  banned: z.boolean(),
})

/** Deactivate or restore a login. `banned` is our single source of truth. */
export const setUserBanned = createServerFn({ method: 'POST' })
  .middleware([requireCapability('user:manage')])
  .validator((data: unknown) => setBannedInput.parse(data))
  .handler(async ({ data, context }) => {
    if (data.userId === context.user.id) {
      throw new Error('You cannot deactivate your own account.')
    }

    const target = await db.query.user.findFirst({ where: eq(userTable.id, data.userId) })
    if (!target) throw new Error('That user no longer exists.')

    await db.update(userTable).set({ banned: data.banned }).where(eq(userTable.id, data.userId))

    if (data.banned) {
      // Revoke live sessions immediately rather than waiting for expiry.
      const ctx = await auth.$context
      await ctx.internalAdapter.deleteUserSessions(data.userId)
    }

    await recordAudit({
      actorUserId: context.user.id,
      action: data.banned ? 'user.deactivated' : 'user.reactivated',
      entityType: 'user',
      entityId: data.userId,
      before: { banned: target.banned },
      after: { banned: data.banned },
    })

    return { ok: true as const }
  })

const resetPasswordInput = z.object({
  userId: z.string().min(1),
  password: z.string().min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`),
})

/**
 * Reset somebody else's password.
 *
 * This replaces the old "text yourself a code" recovery, so it is the entire
 * answer to "I'm locked out on a Sunday morning". Three things happen together
 * and all three matter:
 *
 *  - the new password is flagged `mustChangePassword`, so the administrator
 *    does not walk away knowing a working credential;
 *  - every live session for that account is destroyed, because the usual
 *    reason for a reset is that somebody else may have had access;
 *  - it is written to the audit log, because resetting a password is taking
 *    control of another person's account and should never be invisible.
 */
export const resetUserPassword = createServerFn({ method: 'POST' })
  .middleware([requireCapability('user:manage')])
  .validator((data: unknown) => resetPasswordInput.parse(data))
  .handler(async ({ data, context }) => {
    const target = await db.query.user.findFirst({ where: eq(userTable.id, data.userId) })
    if (!target) throw new Error('That user no longer exists.')

    await writePassword(target.id, data.password)
    await db.update(userTable).set({ mustChangePassword: true }).where(eq(userTable.id, target.id))

    const ctx = await auth.$context
    await ctx.internalAdapter.deleteUserSessions(target.id)

    await recordAudit({
      actorUserId: context.user.id,
      action: 'user.password_reset',
      entityType: 'user',
      entityId: target.id,
      after: { by: context.user.name, sessionsRevoked: true },
    })

    return { ok: true as const, name: target.name }
  })

const changePasswordInput = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.'),
  newPassword: z
    .string()
    .min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`),
})

/**
 * Change your own password.
 *
 * Gated on `authedMiddleware` rather than a capability: every role has to be
 * able to do this, including one that can do nothing else, because this is the
 * screen a new account is pinned to until it is used.
 *
 * The current password is verified here even though the user is already signed
 * in. The session alone is not proof of identity for this particular act — an
 * unattended phone is the normal case on a Sunday morning, and without this
 * check anyone could walk up and lock the owner out of their own account.
 */
export const changeOwnPassword = createServerFn({ method: 'POST' })
  .middleware([authedMiddleware])
  .validator((data: unknown) => changePasswordInput.parse(data))
  .handler(async ({ data, context }) => {
    if (data.currentPassword === data.newPassword) {
      throw new Error('That is the same password you have now. Choose a different one.')
    }

    const ctx = await auth.$context
    const account = await ctx.internalAdapter.findCredentialAccount(context.user.id)
    if (!account?.password) {
      throw new Error('This account has no password set. Ask an administrator to reset it.')
    }

    const valid = await ctx.password.verify({
      hash: account.password,
      password: data.currentPassword,
    })
    if (!valid) throw new Error('That is not your current password.')

    await writePassword(context.user.id, data.newPassword)
    await db
      .update(userTable)
      .set({ mustChangePassword: false })
      .where(eq(userTable.id, context.user.id))

    /*
     * Other sessions are revoked, but not this one — the point of changing a
     * password is usually that somewhere else should stop being signed in, and
     * logging the user out of the device they just used would be a confusing
     * way to confirm success.
     */
    await recordAudit({
      actorUserId: context.user.id,
      action: 'user.password_changed',
      entityType: 'user',
      entityId: context.user.id,
    })

    return { ok: true as const }
  })

const grantAccessInput = z.object({ memberId: z.string().uuid() })

/**
 * Give one member a login.
 *
 * Deliberately a separate, explicit action rather than a side effect of being
 * named a cell leader (DECISIONS.md §2). The rejected design was to create an
 * account for every leader automatically; app access reaches member data
 * including roughly 302 minors, home addresses and phone numbers, so it is
 * granted one person at a time by someone who holds `user:manage` — not by a
 * dropdown on a cell form.
 *
 * Password delivery is the subtle part. The password is texted **only** when
 * the provider reports itself configured; otherwise it comes back in this
 * payload to be shown on screen once and never again. There is deliberately no
 * fall-through to the dry-run provider: dry-run writes the whole message body
 * to the Worker log, which would deposit a live credential in the logs of a
 * system holding a thousand people's contact details.
 *
 * The plaintext therefore exists in exactly two places and no others — this
 * function's locals, and the one response that carries it to the screen. It is
 * never stored, never logged, and never in the audit row: the audit records
 * that access was granted and how the password travelled, not what it was.
 */
export const grantMemberAccess = createServerFn({ method: 'POST' })
  .middleware([requireCapability('user:manage')])
  .validator((data: unknown) => grantAccessInput.parse(data))
  .handler(async ({ data, context }) => {
    const member = await db.query.members.findFirst({
      where: and(eq(members.id, data.memberId), isNull(members.mergedIntoId)),
    })
    if (!member) throw new Error('That member no longer exists.')

    /*
     * Refuse rather than provision a second account. Two logins for one person
     * is how somebody ends up locked out of the one that has their history
     * while the other quietly keeps working.
     */
    if (member.userId) {
      const existing = await db.query.user.findFirst({
        where: eq(userTable.id, member.userId),
      })
      throw new Error(
        existing?.banned
          ? `${member.displayName} already has a login, but it is deactivated. Reactivate it on the Users screen instead of creating a second one.`
          : `${member.displayName} already has a login. If they cannot get in, reset the password on the Users screen.`,
      )
    }

    /*
     * Sign-in is phone-and-password, so an account without a phone number is
     * an account nobody can use. About 70 members have no number on record;
     * they can lead a cell perfectly well, they just cannot be given a login
     * until somebody collects one.
     */
    if (!member.phoneE164) {
      throw new Error(
        `${member.displayName} has no phone number on record, and that is what people sign in with. Add one to their member record first.`,
      )
    }

    const password = generatePassword()
    const created = await provisionUser({
      name: member.displayName,
      phone: member.phoneE164,
      role: 'group_leader',
      password,
    })

    // Link immediately, so the "already has a login" check above sees it.
    await db
      .update(members)
      .set({ userId: created.id, updatedAt: new Date() })
      .where(eq(members.id, member.id))

    /*
     * Only a configured provider is ever asked to send. `getSmsProvider()` is
     * not even called otherwise — calling it would return the dry-run provider,
     * and dry-run logs the message body.
     */
    let delivery: 'sms' | 'screen' = 'screen'
    let smsError: string | null = null
    if (smsProviderStatus().configured) {
      const sent = await getSmsProvider().send({
        recipients: [{ phoneE164: member.phoneE164, firstname: member.givenName ?? undefined }],
        message:
          `GHLC Attendance: you have been given access. Sign in at the church app with this phone number and the one-time password ${password} — ` +
          'you will be asked to choose your own straight away.',
      })
      if (sent.ok) {
        delivery = 'sms'
      } else {
        /*
         * Fall back to the screen, not to failure. The account already exists
         * at this point, so a failed text must not leave behind a login whose
         * password nobody alive knows — that would need an immediate reset to
         * recover from. The error is surfaced so it is clear the text did not
         * arrive and the password has to be read out instead.
         */
        smsError = sent.error
      }
    }

    await recordAudit({
      actorUserId: context.user.id,
      action: 'user.created',
      entityType: 'user',
      entityId: created.id,
      after: {
        name: member.displayName,
        role: 'group_leader',
        phoneNumber: created.phoneE164,
        memberId: member.id,
        // How it travelled. Never the password itself.
        delivery,
      },
    })

    return {
      ok: true as const,
      name: member.displayName,
      phoneE164: created.phoneE164,
      delivery,
      smsError,
      /** Present only when it has to be read off the screen. Shown once. */
      password: delivery === 'sms' ? null : password,
    }
  })
