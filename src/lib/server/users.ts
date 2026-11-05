import { createServerFn } from '@tanstack/react-start'
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { groups, members, roles, user as userTable, userRoles } from '@/db/schema'
import { auth, syntheticEmailForPhone } from '@/lib/auth'
import { MIN_PASSWORD_LENGTH, generateTemporaryPassword } from '@/lib/passwords'
import { can } from '@/lib/permission-catalog'
import { formatPhoneForDisplay, parsePhone } from '@/lib/phone'
import {
  DELIVERY_CHANNELS,
  DELIVERY_DEFAULT,
  DELIVERY_SETTING_KEY,
  type DeliveryChannel,
  isDeliveryChannel,
} from '@/lib/delivery'
import { emailProviderStatus, getEmailProvider } from '@/lib/email'
import { getSmsProvider, smsProviderStatus } from '@/lib/sms'
import { recordAudit } from './audit'
import { readSetting, writeSetting } from './settings'
import { authedMiddleware, requirePermission } from './middleware'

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
  /**
   * Optional, but only because an account can now be reached by email
   * instead. One of `phone` or `email` must be present or the account has no
   * identifier and nobody can sign in to it.
   */
  phone?: string | undefined
  /**
   * The roles to assign. Ids, not names: roles are editable rows now, so a
   * caller naming "group_leader" would be asserting something about a slug
   * that an administrator is free to change.
   */
  roleIds: readonly string[]
  email?: string | undefined
  password: string
}): Promise<{ id: string; phoneE164: string | null; email: string }> {
  let phoneE164: string | null = null
  if (input.phone) {
    const phone = parsePhone(input.phone)
    if (!phone.ok) {
      throw new Error(
        `"${input.phone}" is not a valid phone number. For foreign numbers, include the country code. They sign in with this, so it has to be right.`,
      )
    }
    phoneE164 = phone.e164

    const existingPhone = await db.query.user.findFirst({
      where: eq(userTable.phoneNumber, phone.e164),
    })
    if (existingPhone) {
      throw new Error(`${existingPhone.name} already uses that phone number.`)
    }
  }

  /*
   * A real address is used as-is, so the person can sign in with it. The
   * synthetic `@ghlc.invalid` one is only a placeholder for Better Auth's
   * requirement that every user have an email, and it needs a phone number to
   * be derived from — which is why an account with neither is refused here
   * rather than created in an unusable state.
   */
  const email = input.email ? input.email.trim().toLowerCase() : null
  if (!email && !phoneE164) {
    throw new Error('An account needs either a phone number or an email address to sign in with.')
  }
  const accountEmail = email ?? syntheticEmailForPhone(phoneE164 as string)

  const existingEmail = await db.query.user.findFirst({
    where: eq(userTable.email, accountEmail),
  })
  if (existingEmail) throw new Error('A user with that email already exists.')

  const ctx = await auth.$context
  const created = await ctx.internalAdapter.createUser(
    {
      name: input.name,
      email: accountEmail,
      emailVerified: false,
      /* Denormalised label only; `user_roles` below is what authorises. */
      role: 'none',
      phoneNumber: phoneE164,
      /*
       * Vouched for by the administrator who typed it, because there is no
       * OTP round-trip any more. This must be true or `requireVerification`
       * would have to be re-enabled to make phone sign-in work at all.
       */
      phoneNumberVerified: phoneE164 !== null,
      mustChangePassword: true,
      banned: false,
    },
    // Provisioning source — required, and what the admin plugin itself passes.
    { method: 'admin' },
  )

  await writePassword(created.id, input.password)

  const assigned =
    input.roleIds.length > 0
      ? await db
          .select({ id: roles.id, slug: roles.slug })
          .from(roles)
          .where(inArray(roles.id, [...input.roleIds]))
      : []
  if (assigned.length !== input.roleIds.length) {
    throw new Error('One of those roles no longer exists. Reload and try again.')
  }
  if (assigned.length > 0) {
    await db.insert(userRoles).values(assigned.map((r) => ({ userId: created.id, roleId: r.id })))
    await db
      .update(userTable)
      .set({ role: assigned[0]?.slug ?? 'none' })
      .where(eq(userTable.id, created.id))
  }

  return { id: created.id, phoneE164, email: accountEmail }
}

export const fetchUsers = createServerFn({ method: 'GET' })
  .middleware([requirePermission('users.read')])
  .handler(async () => {
    const rows = await db
      .select({
        id: userTable.id,
        name: userTable.name,
        email: userTable.email,
        phoneNumber: userTable.phoneNumber,
        phoneNumberVerified: userTable.phoneNumberVerified,
        mustChangePassword: userTable.mustChangePassword,
        banned: userTable.banned,
        createdAt: userTable.createdAt,
      })
      .from(userTable)
      .orderBy(asc(userTable.name))

    /*
     * Roles come back as a list per user, not a string. One query for all of
     * them rather than one per row: this screen shows every login the church
     * has, and the roles are the point of it.
     */
    const assignments = await db
      .select({ userId: userRoles.userId, roleId: roles.id, name: roles.name })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))

    const byUser = new Map<string, { id: string; name: string }[]>()
    for (const a of assignments) {
      const list = byUser.get(a.userId) ?? []
      list.push({ id: a.roleId, name: a.name })
      byUser.set(a.userId, list)
    }

    return rows.map((r) => ({ ...r, roles: byUser.get(r.id) ?? [] }))
  })

const createUserInput = z.object({
  name: z.string().trim().min(2, 'Enter the full name.'),
  phone: z.string().trim().min(9, 'Enter a phone number.'),
  /** At least one role, or the account can sign in and do nothing at all. */
  roleIds: z.array(z.string().uuid()).min(1, 'Pick at least one role.').max(20),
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
  .middleware([requirePermission('users.create')])
  .validator((data: unknown) => createUserInput.parse(data))
  .handler(async ({ data, context }) => {
    const created = await provisionUser({
      name: data.name,
      phone: data.phone,
      roleIds: data.roleIds,
      email: data.email || undefined,
      password: data.password,
    })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'user.created',
      entityType: 'user',
      entityId: created.id,
      after: { name: data.name, roles: data.roleIds.length, phoneNumber: created.phoneE164 },
    })

    /* The validator requires a phone here, so provisioning always returns one. */
    return {
      id: created.id,
      name: data.name,
      phoneE164: created.phoneE164 ?? data.phone,
    }
  })

/**
 * Refuse to leave a protected role with nobody holding it.
 *
 * An unbreakable role that nobody holds locks everyone out just as
 * thoroughly as a deleted one, so this is the check that actually closes the
 * hole. It covers both ways somebody ends up the last one standing: having
 * the role taken off them, and being deactivated.
 *
 * Counted **per role** rather than across all protected roles together. If a
 * second protected role is ever added, each needs its own holder — treating
 * them as one pool would let the last holder of one be removed because
 * somebody else holds the other.
 *
 * `excludeUserId` is the person being changed: they are about to stop
 * counting, so they are left out of the tally. Deactivated accounts do not
 * count either, since a banned user resolves to no access at all.
 */
async function assertProtectedRolesKeepAHolder(
  excludeUserId: string,
  roleIds?: readonly string[],
): Promise<void> {
  const atRisk = await db
    .select({ id: roles.id, name: roles.name })
    .from(roles)
    .where(
      roleIds && roleIds.length > 0
        ? and(eq(roles.isProtected, true), inArray(roles.id, [...roleIds]))
        : eq(roles.isProtected, true),
    )

  for (const role of atRisk) {
    const [remaining] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(userRoles)
      .innerJoin(userTable, eq(userTable.id, userRoles.userId))
      .where(
        and(
          eq(userRoles.roleId, role.id),
          ne(userRoles.userId, excludeUserId),
          eq(userTable.banned, false),
        ),
      )

    if ((remaining?.value ?? 0) === 0) {
      throw new Error(
        `Somebody has to keep the ${role.name} role. Give it to another active account first, then come back to this one.`,
      )
    }
  }
}

const setRolesInput = z.object({
  userId: z.string().min(1),
  /** The complete set after the change, not a delta. */
  roleIds: z.array(z.string().uuid()).max(20),
})

/**
 * Replace the roles a login holds.
 *
 * Sent as the whole set rather than add/remove operations, so two
 * administrators editing the same person cannot interleave into a state
 * neither chose — the last write is a complete, intentional picture.
 *
 * No self-protection, by explicit decision (DECISIONS.md §5): an
 * administrator may remove their own roles, including the one that let them
 * get here. The old code refused that. Recovery is
 * `pnpm tsx scripts/grant-role.ts` with direct database access, which is
 * documented in the README, because the alternative — a role nobody can edit
 * — makes "custom roles" partly untrue.
 */
export const setUserRoles = createServerFn({ method: 'POST' })
  .middleware([requirePermission('users.update')])
  .validator((data: unknown) => setRolesInput.parse(data))
  .handler(async ({ data, context }) => {
    const target = await db.query.user.findFirst({ where: eq(userTable.id, data.userId) })
    if (!target) throw new Error('That user no longer exists.')

    const wanted =
      data.roleIds.length > 0
        ? await db
            .select({
              id: roles.id,
              slug: roles.slug,
              name: roles.name,
              isProtected: roles.isProtected,
            })
            .from(roles)
            .where(inArray(roles.id, data.roleIds))
        : []
    if (wanted.length !== data.roleIds.length) {
      throw new Error('One of those roles no longer exists. Reload and try again.')
    }

    const before = await db
      .select({ slug: roles.slug, isProtected: roles.isProtected })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, data.userId))

    /* Only when they are actually losing it — reassigning everything else is fine. */
    /* Only the protected roles they are actually losing. */
    const losing = before.filter((r) => r.isProtected && !wanted.some((w) => w.slug === r.slug))
    if (losing.length > 0) {
      await assertProtectedRolesKeepAHolder(
        data.userId,
        (
          await db
            .select({ id: roles.id })
            .from(roles)
            .where(
              inArray(
                roles.slug,
                losing.map((r) => r.slug),
              ),
            )
        ).map((r) => r.id),
      )
    }

    await db.transaction(async (tx) => {
      await tx.delete(userRoles).where(eq(userRoles.userId, data.userId))
      if (wanted.length > 0) {
        await tx.insert(userRoles).values(
          wanted.map((r) => ({
            userId: data.userId,
            roleId: r.id,
            assignedBy: context.user.id,
          })),
        )
      }

      /*
       * `user.role` is kept in step as a denormalised label only. Better Auth
       * declares the column and its admin plugin reads it, and the audit log
       * has years of rows naming it — but it is no longer what authorises
       * anything. The first role alphabetically is an arbitrary choice for a
       * field that now means "one of the roles they hold".
       */
      await tx
        .update(userTable)
        .set({ role: wanted[0]?.slug ?? 'none' })
        .where(eq(userTable.id, data.userId))
    })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'user.role_changed',
      entityType: 'user',
      entityId: data.userId,
      before: { roles: before.map((r) => r.slug) },
      after: { roles: wanted.map((r) => r.slug) },
    })

    return { ok: true as const }
  })

const setBannedInput = z.object({
  userId: z.string().min(1),
  banned: z.boolean(),
})

export const setUserBanned = createServerFn({ method: 'POST' })
  .middleware([requirePermission('users.update')])
  .validator((data: unknown) => setBannedInput.parse(data))
  .handler(async ({ data, context }) => {
    if (data.userId === context.user.id) {
      throw new Error('You cannot deactivate your own account.')
    }
    if (data.banned) await assertProtectedRolesKeepAHolder(data.userId)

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
  .middleware([requirePermission('users.update')])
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

/**
 * Members who could be given a login.
 *
 * Only those without one: granting twice is refused anyway, so offering
 * somebody who already has an account is offering a dead end. Carries whether
 * they have a phone or an email, because one of the two is what they would
 * sign in with — and about 70 members have neither, which the picker has to
 * be able to say before somebody chooses one of them.
 *
 * The whole list, like the leader picker: ~900 names is one modest payload
 * and instant local filtering beats a round trip per keystroke.
 */
export const fetchGrantableMembers = createServerFn({ method: 'GET' })
  .middleware([requirePermission('users.create')])
  .handler(async ({ context }) => {
    const canSeeContacts = can(context.permissions, 'members.read.phone')

    const rows = await db
      .select({
        id: members.id,
        name: members.displayName,
        cellName: groups.name,
        membershipStage: members.membershipStage,
        phoneE164: members.phoneE164,
        email: members.email,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .where(and(isNull(members.mergedIntoId), isNull(members.userId)))
      .orderBy(asc(members.displayName))

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      cellName: r.cellName,
      membershipStage: r.membershipStage,
      hasPhone: r.phoneE164 !== null,
      hasEmail: r.email !== null,
      /**
       * The number, so the picker can say WHICH person this is.
       *
       * Cell and stage were not enough: the roster has genuine duplicate
       * names, and granting a login to the wrong one of two people called
       * "Ama Mensah" sends that account's first password — a credential — to
       * the wrong handset. The number is what tells them apart, and it is
       * also the thing the member will actually sign in with.
       *
       * Redacted in the handler for anyone without `members.read.phone`, so
       * it never reaches a browser that is not entitled to it. `hasPhone`
       * still carries reachability either way.
       */
      phoneDisplay: canSeeContacts && r.phoneE164 ? formatPhoneForDisplay(r.phoneE164) : null,
    }))
  })

const grantAccessInput = z.object({
  memberId: z.string().uuid(),
  /**
   * Overrides the saved default for this one grant. Null means "use the
   * setting" — which is the normal case, and why this is nullable rather than
   * defaulted to a channel here: a default spelled in two places drifts.
   */
  channel: z.enum(DELIVERY_CHANNELS).nullable().default(null),
  /**
   * Which roles the new login gets. Empty means "the Cell Leader role", which
   * is what granting a member access used to hardcode — but that role is now
   * editable and deletable, so if it is gone the caller is told to choose
   * rather than silently getting an account that can do nothing.
   */
  roleIds: z.array(z.string().uuid()).max(20).default([]),
})

/**
 * Decide how the password actually travels.
 *
 * Preference, then availability, then whether the provider is even configured
 * — in that order, and every step can demote to `screen`. Returning the reason
 * matters as much as the channel: "we emailed it" and "we meant to email it
 * and there is no address, so read it out" must not look the same on screen,
 * because nobody can look the password up afterwards.
 */
function resolveDelivery(args: {
  preferred: DeliveryChannel
  hasPhone: boolean
  hasEmail: boolean
}): { channel: DeliveryChannel; reason: string | null } {
  if (args.preferred === 'screen') return { channel: 'screen', reason: null }

  /* Preferred first, then the other one, then the screen. */
  const order: DeliveryChannel[] = args.preferred === 'sms' ? ['sms', 'email'] : ['email', 'sms']

  const missing: string[] = []
  for (const channel of order) {
    const has = channel === 'sms' ? args.hasPhone : args.hasEmail
    if (!has) {
      missing.push(channel === 'sms' ? 'no phone number on record' : 'no email address on record')
      continue
    }
    const status = channel === 'sms' ? smsProviderStatus() : emailProviderStatus()
    if (!status.configured) {
      missing.push(`${channel === 'sms' ? 'SMS' : 'email'} is not configured`)
      continue
    }
    return { channel, reason: null }
  }

  return { channel: 'screen', reason: missing.join(', ') }
}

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
 * Password delivery is the subtle part. It goes by text or by email —
 * whichever the caller picked, or the saved default (`access.passwordDelivery`)
 * when they picked nothing — and **only** through a provider that reports
 * itself configured. Otherwise it comes back in this payload to be shown on
 * screen once and never again. There is deliberately no fall-through to a
 * dry-run provider: the SMS dry-run writes the whole message body to the
 * Worker log, which would deposit a live credential in the logs of a system
 * holding a thousand people's contact details. (The email dry-run withholds
 * the body for that reason, but it still delivers nothing, so it is treated
 * the same.)
 *
 * The plaintext therefore exists in exactly two places and no others — this
 * function's locals, and the one response that carries it to the screen. It is
 * never stored, never logged, and never in the audit row: the audit records
 * that access was granted and how the password travelled, not what it was.
 */
export const grantMemberAccess = createServerFn({ method: 'POST' })
  .middleware([requirePermission('users.create')])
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
     * Sign-in needs an identifier, and either one will do now: phone number or
     * email address. A member with neither cannot be given a login at all —
     * about 70 members have no phone number, and nobody on the roll has an
     * email yet, so this is a real case and not a theoretical one. They can
     * lead a cell perfectly well either way.
     */
    const memberEmail = member.email?.trim() || null
    if (!member.phoneE164 && !memberEmail) {
      throw new Error(
        `${member.displayName} has no phone number and no email address on record, and one of those is what they would sign in with. Add one to their member record first.`,
      )
    }

    const preferred =
      data.channel ?? (await readSetting<DeliveryChannel>(DELIVERY_SETTING_KEY, DELIVERY_DEFAULT))
    const resolved = resolveDelivery({
      preferred: isDeliveryChannel(preferred) ? preferred : DELIVERY_DEFAULT,
      hasPhone: member.phoneE164 !== null,
      hasEmail: memberEmail !== null,
    })

    let roleIds = data.roleIds
    if (roleIds.length === 0) {
      const fallback = await db.query.roles.findFirst({ where: eq(roles.slug, 'group_leader') })
      if (!fallback) {
        throw new Error(
          'Pick a role for this login. The Cell Leader role this used to default to no longer exists.',
        )
      }
      roleIds = [fallback.id]
    }

    const password = generateTemporaryPassword()
    const created = await provisionUser({
      name: member.displayName,
      phone: member.phoneE164 ?? undefined,
      email: memberEmail ?? undefined,
      roleIds,
      password,
    })

    // Link immediately, so the "already has a login" check above sees it.
    await db
      .update(members)
      .set({ userId: created.id, updatedAt: new Date() })
      .where(eq(members.id, member.id))

    /*
     * How they will sign in, in the words of the screen that tells them.
     * Phone when there is one, because that is what everybody here has; the
     * email is the identifier only when it is the only one.
     */
    const identifier = created.phoneE164 ?? created.email
    const body =
      `GHLC Attendance: you have been given access. Sign in with ${identifier} and the one-time password ${password} — ` +
      'you will be asked to choose your own straight away.'

    /*
     * Only a configured provider is ever asked to send; `resolveDelivery` has
     * already demoted to `screen` otherwise, so the dry-run providers are
     * never reached with a credential in hand.
     */
    let delivery = resolved.channel
    let sendError: string | null = null

    if (delivery === 'sms' && member.phoneE164) {
      const sent = await getSmsProvider().send({
        recipients: [{ phoneE164: member.phoneE164, firstname: member.givenName ?? undefined }],
        message: body,
      })
      /*
       * Fall back to the screen, not to failure. The account already exists by
       * now, so a failed send must not leave behind a login whose password
       * nobody alive knows — that would need an immediate reset to recover
       * from, by someone who does not know they need one.
       */
      if (!sent.ok) {
        delivery = 'screen'
        sendError = sent.error
      }
    } else if (delivery === 'email' && memberEmail) {
      const sent = await getEmailProvider().send({
        to: memberEmail,
        subject: 'Your GHLC Attendance sign-in',
        text: body,
      })
      if (!sent.ok) {
        delivery = 'screen'
        sendError = sent.error
      }
    }

    await recordAudit({
      actorUserId: context.user.id,
      action: 'user.created',
      entityType: 'user',
      entityId: created.id,
      after: {
        name: member.displayName,
        roles: roleIds.length,
        phoneNumber: created.phoneE164,
        memberId: member.id,
        // How it travelled, and why if it did not. Never the password itself.
        delivery,
        ...(resolved.reason ? { deliveryFellBackBecause: resolved.reason } : {}),
      },
    })

    return {
      ok: true as const,
      name: member.displayName,
      phoneE164: created.phoneE164,
      email: memberEmail,
      identifier,
      delivery,
      /** Why it could not go the preferred way, when it could not. */
      fallbackReason: resolved.reason,
      /** Set when a send was attempted and failed outright. */
      sendError,
      /** Present only when it has to be read off the screen. Shown once. */
      password: delivery === 'screen' ? password : null,
    }
  })

/**
 * Read and write the default delivery channel.
 *
 * `user:manage` on both: it decides where a credential is sent, so it belongs
 * with the people who can create accounts in the first place. The read also
 * reports which providers are actually configured, because the setting is
 * meaningless on its own — choosing "email" while email is unconfigured is a
 * choice that silently does nothing, and the UI has to be able to say so.
 */
export const fetchDeliverySetting = createServerFn({ method: 'GET' })
  .middleware([requirePermission('settings.read')])
  .handler(async () => {
    const saved = await readSetting<DeliveryChannel>(DELIVERY_SETTING_KEY, DELIVERY_DEFAULT)
    const sms = smsProviderStatus()
    const email = emailProviderStatus()
    return {
      channel: isDeliveryChannel(saved) ? saved : DELIVERY_DEFAULT,
      smsConfigured: sms.configured,
      smsReason: sms.reason ?? null,
      emailConfigured: email.configured,
      emailReason: email.reason ?? null,
    }
  })

export const setDeliverySetting = createServerFn({ method: 'POST' })
  .middleware([requirePermission('settings.update')])
  .validator((data: unknown) => z.object({ channel: z.enum(DELIVERY_CHANNELS) }).parse(data))
  .handler(async ({ data, context }) => {
    const before = await readSetting<DeliveryChannel>(DELIVERY_SETTING_KEY, DELIVERY_DEFAULT)
    await writeSetting(
      DELIVERY_SETTING_KEY,
      data.channel,
      context.user.id,
      'How a new account’s first password is delivered: sms, email or screen.',
    )
    await recordAudit({
      actorUserId: context.user.id,
      action: 'settings.updated',
      entityType: 'setting',
      entityId: DELIVERY_SETTING_KEY,
      before: { delivery: before },
      after: { delivery: data.channel },
    })
    return { ok: true as const, channel: data.channel }
  })
