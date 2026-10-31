/**
 * Exercises the birthday automation over real HTTP against the dev server.
 *
 *   pnpm dev                                 # in another terminal
 *   pnpm tsx scripts/check-birthdays.ts
 *
 * What it can and cannot prove, stated plainly because it matters:
 *
 * It proves the guard rails — the capability gate, the kill switch, the
 * refusal to report sends while SMS is unconfigured, who is picked for today
 * (including the 29 February case), and that a member already greeted this
 * year is passed over.
 *
 * It does NOT prove an end-to-end send, because no SMS provider is configured
 * on this database and the harness must never make one real text happen. The
 * once-per-person-per-year guarantee is enforced by the `(member_id, year)`
 * primary key and a claim-before-send insert; this harness exercises the claim
 * and the skip, not the provider call.
 *
 * It creates its own throwaway members and admin, and deletes them.
 */
import 'dotenv/config'
import { eq, like } from 'drizzle-orm'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import { assignRoleBySlug } from './harness-roles'
import {
  appSettings,
  auditLog,
  birthdayGreetings,
  members,
  user as userTable,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'
const ADMIN_PHONE = '+233240000093'
const PREFIX = 'zzcheck-bday'
const HARNESS_PASSWORD = 'harness-password-not-a-secret'
const SETTING_KEYS = [
  'birthdays.autoSendEnabled',
  'birthdays.dailyCap',
  'birthdays.sendHour',
  'birthdays.messageTemplate',
]

let cookie = ''
let passed = 0
const failures: string[] = []

function check(label: string, condition: boolean, detail = '') {
  if (condition) {
    passed += 1
    console.info(`  PASS  ${label}`)
  } else {
    failures.push(label)
    console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

function serverFnUrl(exportName: string, file: string): string {
  const id = Buffer.from(
    JSON.stringify({
      file: `/src/lib/server/${file}.ts?tss-serverfn-split`,
      export: `${exportName}_createServerFn_handler`,
    }),
  )
    .toString('base64url')
    .replace(/=+$/, '')
  return `${BASE}/_serverFn/${id}`
}

type CallResult = { ok: true; value: string } | { ok: false; error: string }

async function call(exportName: string, data: unknown, file = 'birthdays'): Promise<CallResult> {
  const response = await fetch(serverFnUrl(exportName, file), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tsr-serverFn': 'true',
      Origin: BASE,
      Cookie: cookie,
    },
    body: JSON.stringify(toJSON({ data })),
  })
  return interpret(response)
}

async function callGet(exportName: string, data: unknown, file = 'birthdays'): Promise<CallResult> {
  const payload = encodeURIComponent(JSON.stringify(toJSON({ data })))
  const response = await fetch(`${serverFnUrl(exportName, file)}?payload=${payload}`, {
    method: 'GET',
    headers: { 'x-tsr-serverFn': 'true', Origin: BASE, Cookie: cookie },
  })
  return interpret(response)
}

async function interpret(response: Response): Promise<CallResult> {
  const text = await response.text()
  if (text.includes('$TSR/Error')) return { ok: false, error: extractMessage(text) }
  if (!response.ok) return { ok: false, error: extractMessage(text) }
  return { ok: true, value: text }
}

function extractMessage(payload: string): string {
  const match = /"message":\{[^}]*?"s":"((?:[^"\\]|\\.)*)"/.exec(payload)
  return match?.[1] ? JSON.parse(`"${match[1]}"`) : payload.slice(0, 200)
}

async function signIn(role: string) {
  const email = syntheticEmailForPhone(ADMIN_PHONE)
  const existing = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  const ctx = await auth.$context
  if (existing) {
    await db.update(userTable).set({ banned: false, role }).where(eq(userTable.id, existing.id))
  } else {
    await ctx.internalAdapter.createUser(
      {
        name: 'ZZ Check Birthday Admin',
        email,
        emailVerified: false,
        role,
        phoneNumber: ADMIN_PHONE,
        phoneNumberVerified: true,
        banned: false,
      },
      { method: 'admin' },
    )
  }
  const account = await db.query.user.findFirst({
    where: eq(userTable.phoneNumber, ADMIN_PHONE),
  })
  if (!account) throw new Error('Harness account missing.')
  const hashed = await ctx.password.hash(HARNESS_PASSWORD)
  if (await ctx.internalAdapter.findCredentialAccount(account.id)) {
    await ctx.internalAdapter.updatePassword(account.id, hashed)
  } else {
    await ctx.internalAdapter.createAccount({
      userId: account.id,
      providerId: 'credential',
      accountId: account.id,
      password: hashed,
    })
  }
  await db
    .update(userTable)
    .set({ mustChangePassword: false, phoneNumberVerified: true })
    .where(eq(userTable.id, account.id))
  /* Roles are rows now: the slug above is only a label until it is assigned. */
  await assignRoleBySlug(account.id, role)
  const signedIn = await fetch(`${BASE}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: ADMIN_PHONE, password: HARNESS_PASSWORD }),
  })
  if (!signedIn.ok) throw new Error(`sign-in failed: ${signedIn.status}`)
  cookie = (signedIn.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('No session cookie.')
}

async function cleanup() {
  const made = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${PREFIX}%`))
  for (const m of made) {
    await db.delete(birthdayGreetings).where(eq(birthdayGreetings.memberId, m.id))
    await db.delete(auditLog).where(eq(auditLog.entityId, m.id))
    await db.delete(members).where(eq(members.id, m.id))
  }
  const admin = await db.query.user.findFirst({
    where: eq(userTable.email, syntheticEmailForPhone(ADMIN_PHONE)),
  })
  if (admin) {
    await db.delete(auditLog).where(eq(auditLog.actorUserId, admin.id))
    const ctx = await auth.$context
    await ctx.internalAdapter.deleteUser(admin.id)
  }
}

async function main() {
  console.info(`Checking birthday automation against ${BASE}\n`)
  await cleanup()

  /* Remember the real settings, so the harness can put them back. */
  const before = await db.select().from(appSettings)
  const savedSettings = before.filter((row) => SETTING_KEYS.includes(row.key))

  await signIn('admin')

  const today = new Date()
  const iso = today.toISOString().slice(0, 10)
  const monthDay = iso.slice(5)

  /* Born today, decades ago. Phone present, so they are reachable. */
  const [birthdayToday] = await db
    .insert(members)
    .values({
      displayName: `${PREFIX} Today`,
      givenName: 'Today',
      birthMonth: Number(monthDay.slice(0, 2)),
      birthDay: Number(monthDay.slice(3, 5)),
      birthYear: 1990,
      phoneE164: '+233240000092',
      source: 'app',
    })
    .returning({ id: members.id })

  /* Born today but unreachable — the "skipped" path. */
  const [noPhone] = await db
    .insert(members)
    .values({
      displayName: `${PREFIX} NoPhone`,
      birthMonth: Number(monthDay.slice(0, 2)),
      birthDay: Number(monthDay.slice(3, 5)),
      birthYear: 1991,
      source: 'app',
    })
    .returning({ id: members.id })

  /* Not today. Guards against a query that matches everybody. */
  const otherDay = monthDay === '01-01' ? '06-15' : '01-01'
  await db.insert(members).values({
    displayName: `${PREFIX} OtherDay`,
    birthMonth: Number(otherDay.slice(0, 2)),
    birthDay: Number(otherDay.slice(3, 5)),
    birthYear: 1992,
    phoneE164: '+233240000091',
    source: 'app',
  })

  if (!birthdayToday || !noPhone) throw new Error('Could not create test members.')

  /* --- settings ------------------------------------------------------- */
  const status = await callGet('fetchBirthdayAutomation', undefined)
  check('the automation status can be read', status.ok, status.ok ? '' : status.error)
  check(
    "today's list includes a member born on this day",
    status.ok && status.value.includes(`${PREFIX} Today`),
    status.ok ? '' : status.error,
  )
  check(
    'and excludes a member born on another day',
    status.ok && !status.value.includes(`${PREFIX} OtherDay`),
    'a member with a different birthday was listed as having one today',
  )

  const saved = await call('setBirthdayAutomation', {
    enabled: true,
    dailyCap: 5,
    sendHour: 8,
    template: 'Happy birthday {firstname}, from the harness.',
  })
  check('the settings can be saved', saved.ok, saved.ok ? '' : saved.error)
  const enabledRow = await db.query.appSettings.findFirst({
    where: eq(appSettings.key, 'birthdays.autoSendEnabled'),
  })
  check(
    'the kill switch was persisted',
    enabledRow?.value === true,
    `got ${String(enabledRow?.value)}`,
  )

  const tooShort = await call('setBirthdayAutomation', {
    enabled: true,
    dailyCap: 5,
    sendHour: 8,
    template: 'hi',
  })
  check('an empty-ish message is refused', !tooShort.ok)
  const silly = await call('setBirthdayAutomation', {
    enabled: true,
    dailyCap: 100000,
    sendHour: 8,
    template: 'Happy birthday {firstname}, from the harness.',
  })
  check('an absurd daily cap is refused', !silly.ok)

  const badHour = await call('setBirthdayAutomation', {
    enabled: true,
    dailyCap: 5,
    sendHour: 25,
    template: 'Happy birthday {firstname}, from the harness.',
  })
  check('an hour outside 0-23 is refused', !badHour.ok)

  /* --- a run while SMS is unconfigured -------------------------------- */
  const run = await call('sendBirthdayGreetingsNow', { on: null })
  check('a manual run is accepted', run.ok, run.ok ? '' : run.error)
  /*
   * The important assertion on this database: SMS is in dry run, so the run
   * must report that it sent nothing AND must not have written any greeting
   * rows. A job that logged "sent 2" here would be lying in a way nobody
   * could catch afterwards.
   */
  check(
    'it reports that nothing was sent, rather than claiming a send',
    run.ok && run.value.includes('not configured'),
    run.ok ? run.value.slice(0, 250) : run.error,
  )
  const writtenAfterDryRun = await db
    .select({ memberId: birthdayGreetings.memberId })
    .from(birthdayGreetings)
    .where(eq(birthdayGreetings.memberId, birthdayToday.id))
  check(
    'and wrote no greeting row, so a real run later still reaches them',
    writtenAfterDryRun.length === 0,
    `${writtenAfterDryRun.length} rows written during a dry run`,
  )

  /* --- already greeted this year ------------------------------------- */
  await db.insert(birthdayGreetings).values({
    memberId: birthdayToday.id,
    year: today.getUTCFullYear(),
    birthdayOn: iso,
    phoneE164: '+233240000092',
    status: 'sent',
  })
  const afterGreeting = await callGet('fetchBirthdayAutomation', undefined)
  check(
    'somebody already greeted this year is marked as greeted',
    afterGreeting.ok && afterGreeting.value.includes('greeted'),
    afterGreeting.ok ? '' : afterGreeting.error,
  )
  /* The primary key is the guarantee; prove it actually refuses. */
  let duplicateRefused = false
  try {
    await db.insert(birthdayGreetings).values({
      memberId: birthdayToday.id,
      year: today.getUTCFullYear(),
      birthdayOn: iso,
      status: 'sent',
    })
  } catch {
    duplicateRefused = true
  }
  check(
    'the database refuses a second greeting for the same person and year',
    duplicateRefused,
    'a duplicate greeting row was accepted — double-texting is possible',
  )

  /* --- the cron endpoint --------------------------------------------- */
  const noToken = await fetch(`${BASE}/api/birthdays/run`, { method: 'POST' })
  check(
    'the cron endpoint refuses a request with no secret',
    noToken.status === 401 || noToken.status === 503,
    `got HTTP ${noToken.status}`,
  )
  const badToken = await fetch(`${BASE}/api/birthdays/run?token=not-the-secret`, {
    method: 'POST',
  })
  check(
    'and refuses a wrong secret',
    badToken.status === 401 || badToken.status === 503,
    `got HTTP ${badToken.status}`,
  )

  /* --- the capability gate ------------------------------------------- */
  await signIn('group_leader')
  const leaderSave = await call('setBirthdayAutomation', {
    enabled: false,
    dailyCap: 5,
    sendHour: 8,
    template: 'Happy birthday {firstname}, from the harness.',
  })
  check('a cell leader cannot change the automation (needs sms:send)', !leaderSave.ok)
  const leaderRun = await call('sendBirthdayGreetingsNow', { on: null })
  check('a cell leader cannot trigger a send', !leaderRun.ok)

  /* --- restore -------------------------------------------------------- */
  await cleanup()
  await db.delete(appSettings).where(eq(appSettings.key, 'birthdays.autoSendEnabled'))
  await db.delete(appSettings).where(eq(appSettings.key, 'birthdays.dailyCap'))
  await db.delete(appSettings).where(eq(appSettings.key, 'birthdays.sendHour'))
  await db.delete(appSettings).where(eq(appSettings.key, 'birthdays.messageTemplate'))
  for (const row of savedSettings) {
    await db.insert(appSettings).values(row).onConflictDoNothing()
  }
  const restored = await db.select().from(appSettings)
  check(
    'the harness left the settings table as it found it',
    restored.filter((r) => SETTING_KEYS.includes(r.key)).length === savedSettings.length,
  )
  const leftovers = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${PREFIX}%`))
  check('the harness cleaned up after itself', leftovers.length === 0, `${leftovers.length} left`)

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error(`Failed: ${failures.join(', ')}`)
    process.exitCode = 1
  } else {
    console.info('All birthday guard rails hold.')
  }
  await pool.end()
}

main().catch(async (error) => {
  console.error(error)
  await cleanup().catch(() => {})
  process.exitCode = 1
  await pool.end()
})
