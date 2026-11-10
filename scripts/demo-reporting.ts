/** Synthetic preview only. Never run against a church database. */
import assert from 'node:assert/strict'
import { eq } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { auth } from '../src/lib/auth'
import { assignRoleBySlug } from './harness-roles'
import {
  attendance,
  churchEvents,
  eventRegistrations,
  followUpTasks,
  groups,
  memberRegistrations,
  memberReportingHistory,
  members,
  services,
  serviceTypes,
  user,
} from '../src/db/schema'
import { shiftDay } from '../src/lib/reporting'
if (
  !['/church_reporting_capture_test', '/church_reporting_seed_test'].includes(
    new URL(process.env.DATABASE_URL ?? 'postgres://missing').pathname,
  )
)
  throw new Error('Only the disposable reporting preview database is supported.')
const email = 'reports@example.invalid'
const password = 'Reporting-preview-2026'
const ctx = await auth.$context
let account = await db.query.user.findFirst({ where: eq(user.email, email) })
if (!account) {
  await ctx.internalAdapter.createUser(
    {
      name: 'Reporting Preview',
      email,
      emailVerified: true,
      phoneNumber: '+233240000099',
      phoneNumberVerified: true,
      role: 'admin',
      banned: false,
    },
    { method: 'admin' },
  )
  account = await db.query.user.findFirst({ where: eq(user.email, email) })
}
if (!account) throw new Error('Preview account missing')
const hashed = await ctx.password.hash(password)
if (await ctx.internalAdapter.findCredentialAccount(account.id))
  await ctx.internalAdapter.updatePassword(account.id, hashed)
else
  await ctx.internalAdapter.createAccount({
    userId: account.id,
    providerId: 'credential',
    accountId: account.id,
    password: hashed,
  })
await db.update(user).set({ mustChangePassword: false }).where(eq(user.id, account.id))
await assignRoleBySlug(account.id, 'admin')
const existing = await db.query.serviceTypes.findFirst({
  where: eq(serviceTypes.name, 'Preview Sunday Service'),
})
if (!existing) {
  const today = new Date().toISOString().slice(0, 10)
  const [type] = await db
    .insert(serviceTypes)
    .values({ name: 'Preview Sunday Service' })
    .returning()
  assert(type)
  const cells = await db
    .insert(groups)
    .values([
      { name: 'Preview Grace Cell', type: 'cell' },
      { name: 'Preview Hope Cell', type: 'cell' },
    ])
    .returning()
  const names = [
    'Ama',
    'Kofi',
    'Akosua',
    'Kwame',
    'Abena',
    'Kojo',
    'Esi',
    'Yaw',
    'Afia',
    'Kwesi',
    'Adwoa',
    'Kweku',
    'Akua',
    'Fiifi',
    'Araba',
    'Nana',
    'Efua',
    'Kobina',
    'Adjoa',
    'Ato',
    'Maame',
    'Ekow',
    'Aba',
    'Kobby',
  ]
  const roster = await db
    .insert(members)
    .values(
      names.map((name, i) => ({
        displayName: `${name} Demo`,
        membershipStage:
          i < 4 ? ('first_timer' as const) : i < 8 ? ('visitor' as const) : ('member' as const),
        primaryCellId: i % 5 === 0 ? null : (cells[i % 2]?.id ?? null),
        gender: i % 2 === 0 ? ('female' as const) : ('male' as const),
        birthYear: i % 4 === 0 ? null : 1985 + i,
        joinedAt: shiftDay(today, -90),
        createdAt: new Date(`${shiftDay(today, i < 4 ? -5 : -90)}T09:00:00Z`),
      })),
    )
    .returning()
  // These are synthetic observed-history fixtures, not a backfill for real people.
  for (const m of roster)
    await db
      .update(memberReportingHistory)
      .set({ effectiveAt: new Date(`${shiftDay(today, -90)}T09:00:00Z`) })
      .where(eq(memberReportingHistory.memberId, m.id))
  for (let week = 5; week >= 0; week--) {
    const date = shiftDay(today, -week * 7)
    const createdServices: (typeof services.$inferSelect)[] = await db
      .insert(services)
      .values({
        serviceTypeId: type.id,
        serviceDate: date,
        doorHeadcount: 20 + 5 - week,
        createdBy: account.id,
      })
      .returning()
    const service = createdServices[0]
    assert(service)
    for (let i = 0; i < roster.length; i++)
      if (i < 20 || week === 0)
        await db.insert(attendance).values({
          serviceId: service.id,
          memberId: roster[i]?.id ?? roster[0]?.id ?? '',
          recordedBy: account.id,
        })
    await db
      .update(services)
      .set({ rollClosedAt: new Date(), rosterSizeAtClose: roster.length })
      .where(eq(services.id, service.id))
    if (week === 0)
      for (const m of roster.slice(0, 4))
        await db
          .update(memberRegistrations)
          .set({ serviceId: service.id })
          .where(eq(memberRegistrations.memberId, m.id))
  }
  await db
    .insert(services)
    .values({ serviceTypeId: type.id, serviceDate: shiftDay(today, 7), createdBy: account.id })
  const first = roster[0]
  const fourth = roster[3]
  assert(first && fourth)
  await db.insert(followUpTasks).values([
    {
      title: 'Welcome a new family',
      memberId: first.id,
      assigneeUserId: account.id,
      createdBy: account.id,
      dueAt: new Date(`${shiftDay(today, -1)}T12:00:00Z`),
    },
    {
      title: 'Check in after return visit',
      memberId: fourth.id,
      assigneeUserId: account.id,
      createdBy: account.id,
      completedAt: new Date(),
      status: 'completed',
    },
  ])
  const [event] = await db
    .insert(churchEvents)
    .values({
      title: 'Preview Community Gathering',
      eventDate: shiftDay(today, -2),
      status: 'completed',
      createdBy: account.id,
    })
    .returning()
  assert(event)
  await db.insert(eventRegistrations).values(
    roster.slice(0, 12).map((m, i) => ({
      eventId: event.id,
      memberId: m.id,
      status:
        i < 8 ? ('attended' as const) : i < 10 ? ('registered' as const) : ('cancelled' as const),
      attendedAt: i < 8 ? new Date() : null,
      cancelledAt: i >= 10 ? new Date() : null,
    })),
  )
}
console.info(
  'Synthetic reporting preview ready. Login: reports@example.invalid / Reporting-preview-2026',
)
await pool.end()
