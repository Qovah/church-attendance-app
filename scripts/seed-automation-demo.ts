/** Local visual-preview fixtures. Never runs against a non-test database. */
import 'dotenv/config'
import { eq } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { user, roles, userRoles, members, groups, serviceTypes } from '../src/db/schema'
import { auth } from '../src/lib/auth'
async function main() {
  if (
    !['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL ?? '').hostname) ||
    new URL(process.env.DATABASE_URL ?? '').pathname !== '/ghlc_automation_test'
  )
    throw new Error('Use only ghlc_automation_test.')
  let account = await db.query.user.findFirst({
    where: eq(user.email, 'automation-demo@example.invalid'),
  })
  if (!account) {
    const ctx = await auth.$context
    const created = await ctx.internalAdapter.createUser(
      {
        name: 'Demo Administrator',
        email: 'automation-demo@example.invalid',
        emailVerified: true,
        phoneNumber: '+233240000099',
        phoneNumberVerified: true,
        banned: false,
        role: 'admin',
      },
      { method: 'admin' },
    )
    await ctx.internalAdapter.createAccount({
      userId: created.id,
      providerId: 'credential',
      accountId: created.id,
      password: await ctx.password.hash('automation-demo-local'),
    })
    account = await db.query.user.findFirst({ where: eq(user.id, created.id) })
  }
  if (!account) throw new Error('Demo account missing.')
  const [role] = await db
    .insert(roles)
    .values({ slug: 'automation-demo-admin', name: 'Demo Administrator', isProtected: true })
    .onConflictDoUpdate({ target: roles.slug, set: { isProtected: true } })
    .returning()
  if (role)
    await db.insert(userRoles).values({ userId: account.id, roleId: role.id }).onConflictDoNothing()
  if (!(await db.query.members.findFirst({ where: eq(members.displayName, 'Demo First Timer') }))) {
    const [leader] = await db
      .insert(members)
      .values({
        displayName: 'Demo Ministry Leader',
        membershipStage: 'member',
        phoneE164: '+233240000099',
        userId: account.id,
      })
      .returning()
    await db.insert(members).values({
      displayName: 'Demo First Timer',
      givenName: 'Demo',
      membershipStage: 'first_timer',
      phoneE164: '+233240000098',
      joinedAt: new Date().toISOString().slice(0, 10),
    })
    await db
      .insert(groups)
      .values({ name: 'Demo Welcome Ministry', type: 'ministry', leaderMemberId: leader?.id })
    await db
      .insert(serviceTypes)
      .values({ name: 'Demo Sunday Service', cadence: 'weekly', countsTowardAbsenceStreak: true })
      .onConflictDoNothing()
  }
  console.info('Local demo fixtures ready.')
}
main().finally(() => pool.end())
