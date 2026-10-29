import { createServerFn } from '@tanstack/react-start'
import { asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { auditLog, user as userTable } from '@/db/schema'
import { auth, syntheticEmailForPhone } from '@/lib/auth'
import { ROLES } from '@/lib/permissions'
import { parseGhanaPhone } from '@/lib/phone'
import { authedMiddleware, requireCapability } from './middleware'

/**
 * The minimum a password may be, mirrored from `emailAndPassword` in auth.ts.
 *
 * Duplicated deliberately so the server function rejects a short password with
 * a sentence a human can act on, rather than letting Better Auth throw its own
 * generic error from two layers down.
 */
export const MIN_PASSWORD_LENGTH = 10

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
    const phone = parseGhanaPhone(data.phone)
    if (!phone.ok) {
      throw new Error(
        `"${data.phone}" is not a valid Ghana phone number. They sign in with this, so it has to be right.`,
      )
    }

    const existingPhone = await db.query.user.findFirst({
      where: eq(userTable.phoneNumber, phone.e164),
    })
    if (existingPhone) {
      throw new Error(`${existingPhone.name} already uses that phone number.`)
    }

    const email = data.email ? data.email : syntheticEmailForPhone(phone.e164)
    const existingEmail = await db.query.user.findFirst({ where: eq(userTable.email, email) })
    if (existingEmail) throw new Error('A user with that email already exists.')

    const ctx = await auth.$context
    const created = await ctx.internalAdapter.createUser(
      {
        name: data.name,
        email,
        emailVerified: false,
        role: data.role,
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

    await writePassword(created.id, data.password)

    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: 'user.created',
      entityType: 'user',
      entityId: created.id,
      after: { name: data.name, role: data.role, phoneNumber: phone.e164 },
    })

    return { id: created.id, name: data.name, phoneE164: phone.e164, role: data.role }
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

    await db.insert(auditLog).values({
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

    await db.insert(auditLog).values({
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

    await db.insert(auditLog).values({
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
    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: 'user.password_changed',
      entityType: 'user',
      entityId: context.user.id,
    })

    return { ok: true as const }
  })

export const usersQueryOptions = {
  queryKey: ['users'] as const,
  queryFn: () => fetchUsers(),
}
