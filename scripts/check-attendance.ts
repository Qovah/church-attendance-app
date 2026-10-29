/**
 * Exercises the attendance server functions over real HTTP against the running
 * dev server.
 *
 *   pnpm dev                                   # in another terminal
 *   pnpm tsx scripts/check-attendance.ts
 *
 * Same approach as check-groups.ts and for the same reason: the guard rails
 * worth testing (capability checks, idempotent marking, the refusal to edit a
 * closed roll) live in middleware and handler bodies that only exist inside a
 * request. Calling the exported functions in-process would skip the layer
 * under test.
 *
 * It creates its own throwaway users and its own service on a date far in the
 * past, marks real members present, and deletes everything it made on the way
 * out. It never closes a roll for a real service.
 */
import 'dotenv/config'
import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import {
  attendance,
  auditLog,
  members,
  serviceTypes,
  services,
  user as userTable,
  verification,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

/** Phones and a date chosen so cleanup cannot match anything real. */
const ADMIN_PHONE = '+233240000097'
const LEADER_PHONE = '+233240000096'
const TEST_DATE = '2019-01-06'
const TEST_TYPE = 'zzcheck-Service'

/* Only ever used against a local dev database. */
const HARNESS_PASSWORD = 'harness-password-not-a-secret'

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

function serverFnUrl(exportName: string): string {
  const id = Buffer.from(
    JSON.stringify({
      file: '/src/lib/server/attendance.ts?tss-serverfn-split',
      export: `${exportName}_createServerFn_handler`,
    }),
  )
    .toString('base64url')
    .replace(/=+$/, '')
  return `${BASE}/_serverFn/${id}`
}

type CallResult = { ok: true; value: string } | { ok: false; error: string }

/** Server functions speak seroval, not plain JSON. */
async function call(exportName: string, data: unknown): Promise<CallResult> {
  const response = await fetch(serverFnUrl(exportName), {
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

/**
 * A `createServerFn({ method: 'GET' })` will not accept a POST — it answers
 * "expected GET method. Got POST". The payload rides in a `?payload=` query
 * param instead of the body (see start-client-core/client-rpc/serverFnFetcher).
 */
async function callGet(exportName: string, data: unknown): Promise<CallResult> {
  const payload = encodeURIComponent(JSON.stringify(toJSON({ data })))
  const response = await fetch(`${serverFnUrl(exportName)}?payload=${payload}`, {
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

async function signIn(phone: string, role: string, name: string) {
  const email = syntheticEmailForPhone(phone)
  const existing = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (existing) {
    await db.update(userTable).set({ banned: false, role }).where(eq(userTable.id, existing.id))
  } else {
    const ctx = await auth.$context
    await ctx.internalAdapter.createUser(
      {
        name,
        email,
        emailVerified: false,
        role,
        phoneNumber: phone,
        phoneNumberVerified: true,
        banned: false,
      },
      { method: 'admin' },
    )
  }

  /*
   * Sign in with a password, not a one-time code. OTP sign-in was removed, so
   * the harness provisions a password the same way an administrator would —
   * through Better Auth's own hashing — and then uses the real
   * `/sign-in/phone-number` endpoint, exercising the path staff actually use.
   */
  const ctx = await auth.$context
  const hashed = await ctx.password.hash(HARNESS_PASSWORD)
  const account = await db.query.user.findFirst({
    where: eq(userTable.phoneNumber, phone),
  })
  if (!account) throw new Error('Harness account missing after creation.')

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
  /* Never pinned to the change-password screen; it is not a human. */
  await db
    .update(userTable)
    .set({ mustChangePassword: false, phoneNumberVerified: true })
    .where(eq(userTable.id, account.id))

  const signedIn = await fetch(`${BASE}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: phone, password: HARNESS_PASSWORD }),
  })
  if (!signedIn.ok) throw new Error(`sign-in failed: ${signedIn.status} ${await signedIn.text()}`)

  cookie = (signedIn.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('No session cookie returned.')
}

async function cleanup() {
  const made = await db
    .select({ id: services.id })
    .from(services)
    .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
    .where(eq(serviceTypes.name, TEST_TYPE))

  for (const s of made) {
    await db.delete(auditLog).where(eq(auditLog.entityId, s.id))
    await db.delete(attendance).where(eq(attendance.serviceId, s.id))
    await db.delete(services).where(eq(services.id, s.id))
  }
  await db.delete(serviceTypes).where(eq(serviceTypes.name, TEST_TYPE))

  for (const phone of [ADMIN_PHONE, LEADER_PHONE]) {
    const email = syntheticEmailForPhone(phone)
    const row = await db.query.user.findFirst({ where: eq(userTable.email, email) })
    if (!row) continue
    await db.delete(auditLog).where(eq(auditLog.actorUserId, row.id))
    const ctx = await auth.$context
    await ctx.internalAdapter.deleteUser(row.id)
    await db.delete(verification).where(eq(verification.identifier, phone))
  }
}

async function main() {
  console.info(`Checking attendance guard rails against ${BASE}\n`)
  await cleanup()

  /* A throwaway service type so nothing real is ever closed. */
  const [type] = await db
    .insert(serviceTypes)
    .values({ name: TEST_TYPE, dayOfWeek: 0, countsTowardAbsenceStreak: false, sortOrder: 99 })
    .returning({ id: serviceTypes.id })
  if (!type) throw new Error('Could not create the test service type.')

  /* Three real markable members to mark. */
  const people = await db
    .select({ id: members.id, name: members.displayName })
    .from(members)
    .where(and(isNull(members.mergedIntoId), ne(members.status, 'deceased')))
    .limit(3)
  if (people.length < 3) throw new Error('Need at least 3 members in the database.')
  const ids = people.map((p) => p.id)

  /* ---------------- as a cell leader ---------------- */
  await signIn(LEADER_PHONE, 'group_leader', 'ZZ Check Leader')
  console.info('As a cell leader:')

  const opened = await call('openService', { serviceTypeId: type.id, serviceDate: TEST_DATE })
  check('a cell leader can open a service', opened.ok, opened.ok ? '' : opened.error)

  const serviceRow = await db.query.services.findFirst({
    where: and(eq(services.serviceTypeId, type.id), eq(services.serviceDate, TEST_DATE)),
    columns: { id: true },
  })
  if (!serviceRow) throw new Error('The service was not created.')
  const serviceId = serviceRow.id

  const again = await call('openService', { serviceTypeId: type.id, serviceDate: TEST_DATE })
  check('opening the same date twice does not duplicate it', again.ok)
  const allForType = await db
    .select({ id: services.id })
    .from(services)
    .where(eq(services.serviceTypeId, type.id))
  check(
    'exactly one service row exists for that date',
    allForType.length === 1,
    `got ${allForType.length}`,
  )

  /*
   * The requirement under test: a member in NO cell at all must still appear
   * on the roll and still be markable. Detach one temporarily and put it back
   * afterwards, so this tests the real query rather than a hypothetical.
   */
  const detached = people[0]!
  const originalCell =
    (
      await db.query.members.findFirst({
        where: eq(members.id, detached.id),
        columns: { primaryCellId: true },
      })
    )?.primaryCellId ?? null
  await db.update(members).set({ primaryCellId: null }).where(eq(members.id, detached.id))

  const session = await callGet('fetchAttendanceSession', { serviceId })
  check('a cell leader can load the roll', session.ok, session.ok ? '' : session.error)
  check(
    'a member in no cell still appears on the roll',
    session.ok && session.value.includes(detached.name),
    `"${detached.name}" was missing from the roll`,
  )
  /*
   * The marking roll carries no phone numbers — not because a cell leader may
   * not see them (every role may, via `member:read:phone`), but because the
   * roll is ~900 rows sent to a phone on one bar of signal and contact details
   * are not needed to tick a name. Keep the payload to its job.
   */
  check(
    'the roll payload carries NO phone numbers',
    session.ok && !/\+233\d{9}/.test(session.value.replaceAll(LEADER_PHONE, '')),
    'found a +233 number in a cell leader payload',
  )

  await db.update(members).set({ primaryCellId: originalCell }).where(eq(members.id, detached.id))

  const marked = await call('markAttendance', {
    serviceId,
    memberIds: ids,
    present: true,
    viaGroupId: null,
  })
  check('a cell leader can mark any member present', marked.ok, marked.ok ? '' : marked.error)

  const rows1 = await db
    .select({ id: attendance.id })
    .from(attendance)
    .where(eq(attendance.serviceId, serviceId))
  check('three attendance rows were written', rows1.length === 3, `got ${rows1.length}`)

  /* The idempotency guard rail: marking twice must not duplicate. */
  const twice = await call('markAttendance', {
    serviceId,
    memberIds: ids,
    present: true,
    viaGroupId: null,
  })
  check('marking the same people twice does not error', twice.ok, twice.ok ? '' : twice.error)
  const rows2 = await db
    .select({ id: attendance.id })
    .from(attendance)
    .where(eq(attendance.serviceId, serviceId))
  check('re-marking produced no duplicate rows', rows2.length === 3, `got ${rows2.length}`)

  /* Unmarking is a delete, because absence is derived. */
  const unmarked = await call('markAttendance', {
    serviceId,
    memberIds: [ids[0]!],
    present: false,
    viaGroupId: null,
  })
  check('unmarking works', unmarked.ok, unmarked.ok ? '' : unmarked.error)
  const rows3 = await db
    .select({ id: attendance.id })
    .from(attendance)
    .where(eq(attendance.serviceId, serviceId))
  check(
    'unmarking deleted the row rather than storing absence',
    rows3.length === 2,
    `got ${rows3.length}`,
  )

  const badId = await call('markAttendance', {
    serviceId,
    memberIds: ['00000000-0000-0000-0000-000000000000'],
    present: true,
    viaGroupId: null,
  })
  const rows4 = await db
    .select({ id: attendance.id })
    .from(attendance)
    .where(eq(attendance.serviceId, serviceId))
  check(
    'an unknown member id writes nothing',
    badId.ok && rows4.length === 2,
    `got ${rows4.length}`,
  )

  const leaderReopen = await call('reopenService', { serviceId })
  check(
    'a cell leader cannot reopen (needs attendance:amend)',
    !leaderReopen.ok,
    'a cell leader was allowed to reopen a roll',
  )

  const closed = await call('closeService', { serviceId, doorHeadcount: 7 })
  check('a cell leader can close the roll they took', closed.ok, closed.ok ? '' : closed.error)

  const closedRow = await db.query.services.findFirst({
    where: eq(services.id, serviceId),
    columns: { rollClosedAt: true, rosterSizeAtClose: true, doorHeadcount: true },
  })
  check('roll_closed_at was set', Boolean(closedRow?.rollClosedAt))
  check(
    'the active roster size was snapshotted',
    (closedRow?.rosterSizeAtClose ?? 0) > 0,
    `got ${closedRow?.rosterSizeAtClose}`,
  )
  check('the door headcount was stored', closedRow?.doorHeadcount === 7)

  const closeTwice = await call('closeService', { serviceId, doorHeadcount: null })
  check('closing an already-closed roll is refused', !closeTwice.ok)

  const markAfterClose = await call('markAttendance', {
    serviceId,
    memberIds: [ids[0]!],
    present: true,
    viaGroupId: null,
  })
  check(
    'a cell leader cannot edit a CLOSED roll',
    !markAfterClose.ok,
    'a closed roll was editable without attendance:amend',
  )
  check(
    'and the refusal explains how to proceed',
    !markAfterClose.ok && markAfterClose.error.toLowerCase().includes('reopen'),
    markAfterClose.ok ? '' : markAfterClose.error,
  )

  /*
   * The contact split, asserted over HTTP for the narrowest role: a cell
   * leader may read phone numbers but NOT home addresses. Checked against the
   * rendered directory because that is what actually reaches the browser.
   */
  const leaderDirectory = await (
    await fetch(`${BASE}/members`, { headers: { Cookie: cookie } })
  ).text()
  const sampleAddress =
    (
      await db
        .select({ a: members.residentialAddress })
        .from(members)
        .where(isNotNull(members.residentialAddress))
        .limit(1)
    )[0]?.a ?? null
  check(
    'a cell leader DOES receive phone numbers',
    (leaderDirectory.match(/\+233\d{9}/g) ?? []).length > 10,
    'no phone numbers reached a cell leader',
  )
  check(
    'a cell leader does NOT receive home addresses',
    sampleAddress === null || !leaderDirectory.includes(sampleAddress),
    `the address ${JSON.stringify(sampleAddress)} leaked to a cell leader`,
  )

  /* ---------------- as an administrator ---------------- */
  await signIn(ADMIN_PHONE, 'admin', 'ZZ Check Admin')
  console.info('\nAs an administrator:')

  const adminReopen = await call('reopenService', { serviceId })
  check(
    'an admin can reopen a closed roll',
    adminReopen.ok,
    adminReopen.ok ? '' : adminReopen.error,
  )

  const reopenedRow = await db.query.services.findFirst({
    where: eq(services.id, serviceId),
    columns: { rollClosedAt: true },
  })
  check('roll_closed_at was cleared', reopenedRow?.rollClosedAt === null)

  const amendAudit = await db
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(and(eq(auditLog.entityId, serviceId), inArray(auditLog.action, ['attendance.reopened'])))
  check(
    'reopening was written to the audit log',
    amendAudit.length === 1,
    `got ${amendAudit.length}`,
  )

  const future = await call('openService', {
    serviceTypeId: type.id,
    serviceDate: '2099-01-01',
  })
  check('a far-future date is refused', !future.ok, future.ok ? 'it was accepted' : future.error)

  await cleanup()
  const leftovers = await db
    .select({ id: services.id })
    .from(services)
    .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
    .where(eq(serviceTypes.name, TEST_TYPE))
  check('the harness cleaned up after itself', leftovers.length === 0)

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error('Failed:', failures.join(', '))
    process.exitCode = 1
  } else {
    console.info('All attendance guard rails hold.')
  }
}

void main()
  .catch(async (error) => {
    console.error('\nHarness error:', error instanceof Error ? error.message : error)
    await cleanup().catch(() => undefined)
    process.exitCode = 1
  })
  .finally(() => pool.end())
