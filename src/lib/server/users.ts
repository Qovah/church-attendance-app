import { createServerFn } from '@tanstack/react-start'
import { asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { auditLog, user as userTable } from '@/db/schema'
import { auth, syntheticEmailForPhone } from '@/lib/auth'
import { ROLES } from '@/lib/permissions'
import { parseGhanaPhone } from '@/lib/phone'
import { requireCapability } from './middleware'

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
})

/**
 * Create a staff login.
 *
 * Self-signup is disabled by design, so this is the only route to a new
 * account. Phone is the identifier because many staff have no email; a
 * non-routable synthetic address is generated to satisfy Better Auth's
 * requirement that every user has one.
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
        // They prove the number by receiving their first login code.
        phoneNumberVerified: false,
        banned: false,
      },
      // Provisioning source — required, and what the admin plugin itself passes.
      { method: 'admin' },
    )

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

export const usersQueryOptions = {
  queryKey: ['users'] as const,
  queryFn: () => fetchUsers(),
}
