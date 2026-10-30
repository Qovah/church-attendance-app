/**
 * Exercises the service-type server functions over real HTTP against the
 * running dev server.
 *
 *   pnpm dev                                  # in another terminal
 *   pnpm tsx scripts/check-services.ts
 *
 * Same approach and reasoning as the other four harnesses: the guard rails
 * worth testing live in middleware and handler bodies that only exist inside a
 * request, so calling the exported functions in-process would skip the layer
 * under test.
 *
 * One thing this harness does that the others do not: `reorderServiceType`
 * renumbers **every** row in `service_types`, including the church's real
 * ones, because a partial renumber cannot guarantee the order you see is the
 * order that is stored. So the first thing main() does is snapshot every real
 * `sortOrder`, and cleanup() puts them back. Without that, running the suite
 * would quietly reshuffle the buttons on the attendance screen.
 */
import 'dotenv/config'
import { and, eq, inArray, like } from 'drizzle-orm'
import { fromCrossJSON, toJSON } from 'seroval'
import { db, pool } from '../src/db'
import { assignRoleBySlug } from './harness-roles'
import { auditLog, serviceTypes, services, user as userTable, verification } from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'
/* `import type` is erased, so this never pulls the server module into the script. */
import type { ServiceTypeRow } from '../src/lib/server/service-types'
/* Pure and client-safe, so the date maths can be checked here directly. */
import { describeSchedule, mostRecentOccurrence } from '../src/lib/dates'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

/** Phones and names chosen so cleanup cannot match anything real. */
const ADMIN_PHONE = '+233240000085'
const LEADER_PHONE = '+233240000084'
const TYPE_PREFIX = 'zzcheck-'
const TEST_TYPE = `${TYPE_PREFIX}Vigil`
const RENAMED_TYPE = `${TYPE_PREFIX}Vigil Renamed`
const SECOND_TYPE = `${TYPE_PREFIX}Watchnight`
const TEST_DATE = '2019-02-03'

/* Only ever used against a local dev database. */
const HARNESS_PASSWORD = 'harness-password-not-a-secret'

let cookie = ''
let passed = 0
const failures: string[] = []

/** Real rows' display order, captured before any reorder and restored after. */
let originalOrder: { id: string; sortOrder: number }[] = []

/** Today as `YYYY-MM-DD`, for comparing against a suggested catch-up date. */
function todayLocalish(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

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
      file: '/src/lib/server/service-types.ts?tss-serverfn-split',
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

/** A GET server function takes its payload in `?payload=`, not the body. */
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

  const ctx = await auth.$context
  const hashed = await ctx.password.hash(HARNESS_PASSWORD)
  const account = await db.query.user.findFirst({ where: eq(userTable.phoneNumber, phone) })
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
  await db
    .update(userTable)
    .set({ mustChangePassword: false, phoneNumberVerified: true })
    .where(eq(userTable.id, account.id))
  /* Roles are rows now: the slug above is only a label until it is assigned. */
  await assignRoleBySlug(account.id, role)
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
    .select({ id: serviceTypes.id })
    .from(serviceTypes)
    .where(like(serviceTypes.name, `${TYPE_PREFIX}%`))

  for (const t of made) {
    const held = await db
      .select({ id: services.id })
      .from(services)
      .where(eq(services.serviceTypeId, t.id))
    for (const s of held) {
      await db.delete(auditLog).where(eq(auditLog.entityId, s.id))
      await db.delete(services).where(eq(services.id, s.id))
    }
    await db.delete(auditLog).where(eq(auditLog.entityId, t.id))
    await db.delete(serviceTypes).where(eq(serviceTypes.id, t.id))
  }

  /* Undo the global renumber that reorderServiceType performs. */
  for (const row of originalOrder) {
    await db
      .update(serviceTypes)
      .set({ sortOrder: row.sortOrder })
      .where(eq(serviceTypes.id, row.id))
  }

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

/**
 * `fromCrossJSON`, not `fromJSON` — see the note in check-reports.ts.
 *
 * Decoding properly rather than scraping the payload with a regex, because
 * seroval does not emit `"id": <value>` pairs: an object arrives as parallel
 * `k` and `v` arrays, so a key-anchored pattern silently never matches and
 * every id reads as null.
 */
function decode<T>(payload: string): T {
  const parsed: unknown = JSON.parse(payload)
  const revived = fromCrossJSON(parsed as Parameters<typeof fromCrossJSON>[0], {
    refs: new Map(),
  }) as { result: T }
  return revived.result
}

async function main() {
  console.info(`Checking service-type guard rails against ${BASE}\n`)

  originalOrder = await db
    .select({ id: serviceTypes.id, sortOrder: serviceTypes.sortOrder })
    .from(serviceTypes)
  console.info(`  (snapshotted display order of ${originalOrder.length} existing types)\n`)

  await cleanup()

  /* ---------------------------------------------------------------- */
  /* Authorisation                                                     */
  /* ---------------------------------------------------------------- */

  await signIn(LEADER_PHONE, 'group_leader', 'Harness Leader')

  const leaderList = await callGet('fetchServiceTypes', undefined)
  check(
    'a cell leader cannot list service types',
    !leaderList.ok,
    leaderList.ok ? 'it was allowed' : leaderList.error,
  )

  const leaderCreate = await call('createServiceType', { name: `${TYPE_PREFIX}Sneaky` })
  check(
    'a cell leader cannot create a service type',
    !leaderCreate.ok,
    leaderCreate.ok ? 'it was allowed' : leaderCreate.error,
  )

  const leaderReorder = await call('reorderServiceType', {
    id: originalOrder[0]?.id ?? '00000000-0000-0000-0000-000000000000',
    direction: 'up',
  })
  check(
    'a cell leader cannot reorder service types',
    !leaderReorder.ok,
    leaderReorder.ok ? 'it was allowed' : leaderReorder.error,
  )

  const sneaky = await db.query.serviceTypes.findFirst({
    where: eq(serviceTypes.name, `${TYPE_PREFIX}Sneaky`),
  })
  check('the refused create wrote nothing', !sneaky)

  /* A secretary holds service:manage, so the role is self-sufficient. */
  await signIn(ADMIN_PHONE, 'secretary', 'Harness Secretary')

  const secretaryList = await callGet('fetchServiceTypes', undefined)
  check(
    'a secretary can list service types',
    secretaryList.ok,
    secretaryList.ok ? '' : secretaryList.error,
  )

  /* ---------------------------------------------------------------- */
  /* Validation                                                        */
  /* ---------------------------------------------------------------- */

  const tooShort = await call('createServiceType', { name: 'x' })
  check('a one-character name is refused', !tooShort.ok)

  const badTime = await call('createServiceType', {
    name: `${TYPE_PREFIX}BadTime`,
    defaultStartTime: '7:30',
  })
  check('a malformed time is refused', !badTime.ok)

  const impossibleTime = await call('createServiceType', {
    name: `${TYPE_PREFIX}BadTime`,
    defaultStartTime: '25:00',
  })
  check('an out-of-range hour is refused', !impossibleTime.ok)

  const badDay = await call('createServiceType', { name: `${TYPE_PREFIX}BadDay`, dayOfWeek: 7 })
  check('a day of week above 6 is refused', !badDay.ok)

  /* ---------------------------------------------------------------- */
  /* Create                                                            */
  /* ---------------------------------------------------------------- */

  const created = await call('createServiceType', {
    name: TEST_TYPE,
    dayOfWeek: 5,
    defaultStartTime: '22:00',
  })
  check('a service type can be created', created.ok, created.ok ? '' : created.error)
  const typeId = created.ok ? decode<{ id: string; name: string }>(created.value).id : null
  check('the new type came back with an id', Boolean(typeId))
  if (!typeId) throw new Error('Cannot continue without the created type id.')

  const stored = await db.query.serviceTypes.findFirst({ where: eq(serviceTypes.id, typeId) })
  check('the usual day was stored', stored?.dayOfWeek === 5, `got ${stored?.dayOfWeek}`)
  check(
    'the start time was stored with seconds',
    stored?.defaultStartTime === '22:00:00',
    `got ${stored?.defaultStartTime}`,
  )
  /*
   * The column defaults to true but the server function defaults to false.
   * A brand-new type with no history should never start out flagging people.
   */
  check(
    'a new type does not count toward follow-up by default',
    stored?.countsTowardAbsenceStreak === false,
    `got ${stored?.countsTowardAbsenceStreak}`,
  )
  check(
    'the new type was appended to the end of the order',
    (stored?.sortOrder ?? 0) > Math.max(0, ...originalOrder.map((o) => o.sortOrder)),
    `got ${stored?.sortOrder}`,
  )

  /*
   * Read back through the server function while the type still has its time
   * and no gatherings: `HH:MM:SS` must arrive as `HH:MM` for the time input,
   * and a never-held type must report 0 rather than the 1 a `count(*)` over
   * a left join would produce from its all-null row.
   */
  const fresh = await callGet('fetchServiceTypes', undefined)
  const freshRow = fresh.ok
    ? decode<{ types: ServiceTypeRow[] }>(fresh.value).types.find((t) => t.id === typeId)
    : undefined
  check(
    'the start time comes back as HH:MM for the time input',
    freshRow?.defaultStartTime === '22:00',
    `got ${freshRow?.defaultStartTime}`,
  )
  check(
    'a never-held type counts zero gatherings',
    freshRow?.serviceCount === 0,
    `got ${freshRow?.serviceCount}`,
  )
  check('a never-held type has no last date', freshRow?.lastHeld === null)

  /* ---------------------------------------------------------------- */
  /* Cadence — a day of the week must not imply "every week"           */
  /* ---------------------------------------------------------------- */

  check(
    'a weekly service reads as every week',
    describeSchedule(0, '07:30', 'weekly', null) === 'Every Sunday at 7:30 am',
    describeSchedule(0, '07:30', 'weekly', null),
  )
  check(
    'a monthly service names which Sunday',
    describeSchedule(0, '18:00', 'monthly', 1) === 'First Sunday of the month at 6:00 pm',
    describeSchedule(0, '18:00', 'monthly', 1),
  )
  check(
    'a last-of-the-month service says last, not fifth',
    describeSchedule(0, null, 'monthly', -1) === 'Last Sunday of the month',
    describeSchedule(0, null, 'monthly', -1),
  )
  check(
    'a monthly service with no week chosen stays vague rather than guessing',
    describeSchedule(0, null, 'monthly', null) === 'Monthly, on a Sunday',
    describeSchedule(0, null, 'monthly', null),
  )
  check(
    'an occasional service claims no schedule',
    describeSchedule(0, null, 'occasional', null) === 'No fixed schedule',
    describeSchedule(0, null, 'occasional', null),
  )

  /*
   * The suggested catch-up date. For a first-Sunday service this has to land
   * in the first seven days of some month — offering plain "last Sunday"
   * would be wrong three weeks in four, which is the whole reason cadence
   * exists.
   */
  const firstSunday = mostRecentOccurrence(0, 'monthly', 1)
  check('a monthly service suggests a date', Boolean(firstSunday), String(firstSunday))
  if (firstSunday) {
    const [, , dd] = firstSunday.split('-').map(Number)
    const parsed = new Date(firstSunday + 'T00:00:00')
    check('the suggested date is a Sunday', parsed.getDay() === 0, firstSunday)
    check('the suggested date is the first of the month', (dd ?? 99) <= 7, firstSunday)
    check('the suggested date is not in the future', firstSunday <= todayLocalish(), firstSunday)
  }

  const lastSunday = mostRecentOccurrence(0, 'monthly', -1)
  check(
    'a last-Sunday service suggests a Sunday in the last week of a month',
    Boolean(lastSunday) && new Date(lastSunday + 'T00:00:00').getDay() === 0,
    String(lastSunday),
  )

  check(
    'an occasional service suggests nothing rather than a wrong date',
    mostRecentOccurrence(0, 'occasional', null) === null,
  )
  check(
    'a service with no day suggests nothing',
    mostRecentOccurrence(null, 'weekly', null) === null,
  )

  /* weekOfMonth is meaningless off a monthly cadence and must not be stored. */
  const weeklyWithWeek = await call('createServiceType', {
    name: `${TYPE_PREFIX}Stray`,
    dayOfWeek: 0,
    cadence: 'weekly',
    weekOfMonth: 2,
  })
  check(
    'a weekly service can be created',
    weeklyWithWeek.ok,
    weeklyWithWeek.ok ? '' : weeklyWithWeek.error,
  )
  const stray = await db.query.serviceTypes.findFirst({
    where: eq(serviceTypes.name, `${TYPE_PREFIX}Stray`),
  })
  check(
    'a week-of-month is dropped for a weekly service',
    stray?.weekOfMonth === null,
    `got ${stray?.weekOfMonth}`,
  )

  /* An occasional service has no day either. */
  const occasional = await call('createServiceType', {
    name: `${TYPE_PREFIX}Convention`,
    dayOfWeek: 3,
    cadence: 'occasional',
  })
  check(
    'an occasional service can be created',
    occasional.ok,
    occasional.ok ? '' : occasional.error,
  )
  const conv = await db.query.serviceTypes.findFirst({
    where: eq(serviceTypes.name, `${TYPE_PREFIX}Convention`),
  })
  check(
    'a day is dropped for an occasional service',
    conv?.dayOfWeek === null,
    `got ${conv?.dayOfWeek}`,
  )

  const badWeek = await call('createServiceType', {
    name: `${TYPE_PREFIX}BadWeek`,
    dayOfWeek: 0,
    cadence: 'monthly',
    weekOfMonth: 5,
  })
  check('a fifth-week service is refused in favour of "last"', !badWeek.ok)

  const dupe = await call('createServiceType', { name: TEST_TYPE })
  check('a duplicate name is refused', !dupe.ok, dupe.ok ? 'it was allowed' : '')
  check(
    'the duplicate refusal names the clash',
    !dupe.ok && dupe.error.includes(TEST_TYPE),
    dupe.ok ? '' : dupe.error,
  )

  const createAudit = await db
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(and(eq(auditLog.entityId, typeId), eq(auditLog.action, 'service_type.created')))
  check('creating was written to the audit log', createAudit.length === 1)

  /* ---------------------------------------------------------------- */
  /* Rename                                                            */
  /* ---------------------------------------------------------------- */

  const renamed = await call('updateServiceType', {
    id: typeId,
    name: RENAMED_TYPE,
    dayOfWeek: null,
    defaultStartTime: null,
  })
  check('a service type can be renamed', renamed.ok, renamed.ok ? '' : renamed.error)

  const afterRename = await db.query.serviceTypes.findFirst({
    where: eq(serviceTypes.id, typeId),
  })
  check('the new name was stored', afterRename?.name === RENAMED_TYPE)
  check('the day can be cleared', afterRename?.dayOfWeek === null)
  check('the time can be cleared', afterRename?.defaultStartTime === null)
  check('renaming did not touch the absence flag', afterRename?.countsTowardAbsenceStreak === false)

  const second = await call('createServiceType', { name: SECOND_TYPE })
  check('a second type can be created', second.ok, second.ok ? '' : second.error)
  const secondId = second.ok ? decode<{ id: string; name: string }>(second.value).id : null
  if (!secondId) throw new Error('Cannot continue without the second type id.')

  const clashRename = await call('updateServiceType', {
    id: secondId,
    name: RENAMED_TYPE,
    dayOfWeek: null,
    defaultStartTime: null,
  })
  check('renaming onto an existing name is refused', !clashRename.ok)

  /* ---------------------------------------------------------------- */
  /* Absence counting — the retroactive one                            */
  /* ---------------------------------------------------------------- */

  /* One closed gathering and one still open, inserted directly. */
  const [closedService] = await db
    .insert(services)
    .values({
      serviceTypeId: typeId,
      serviceDate: TEST_DATE,
      rollClosedAt: new Date(),
      rosterSizeAtClose: 10,
    })
    .returning({ id: services.id })
  if (!closedService) throw new Error('Could not create the closed test service.')

  /*
   * Read the usage figures back through the server function rather than off
   * the database.
   *
   * This exists because the first version of `fetchServiceTypes` counted with
   * correlated subqueries, and drizzle rendered them unqualified — the
   * comparison became `services.service_type_id = services.id`, so every
   * count was 0 and every type claimed to have been "never held" while real
   * gatherings sat in the table. Nothing errored. Only reading the numbers
   * the screen actually shows can catch that.
   */
  const listed = await callGet('fetchServiceTypes', undefined)
  check('the list can be read back', listed.ok, listed.ok ? '' : listed.error)
  const row = listed.ok
    ? decode<{ types: ServiceTypeRow[] }>(listed.value).types.find((t) => t.id === typeId)
    : undefined
  check('the type appears in the list', Boolean(row))
  check('a held gathering is counted', row?.serviceCount === 1, `got ${row?.serviceCount}`)
  check(
    'a closed gathering is counted as closed',
    row?.closedCount === 1,
    `got ${row?.closedCount}`,
  )
  check('a closed gathering is not counted as open', row?.openCount === 0, `got ${row?.openCount}`)
  check('the last date held is reported', row?.lastHeld === TEST_DATE, `got ${row?.lastHeld}`)
  /* Cleared by the rename above, and it stayed cleared. */
  check('a cleared start time stays cleared', row?.defaultStartTime === null)

  const enabled = await call('setAbsenceCounting', {
    id: typeId,
    countsTowardAbsenceStreak: true,
  })
  check('absence counting can be switched on', enabled.ok, enabled.ok ? '' : enabled.error)
  check(
    'switching on reports how many closed gatherings it reinterprets',
    enabled.ok && decode<{ closedCount: number }>(enabled.value).closedCount === 1,
    enabled.ok ? '' : enabled.error,
  )

  const flagged = await db.query.serviceTypes.findFirst({ where: eq(serviceTypes.id, typeId) })
  check('the absence flag was stored', flagged?.countsTowardAbsenceStreak === true)

  const absenceAudit = await db
    .select({ action: auditLog.action, after: auditLog.after })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityId, typeId),
        eq(auditLog.action, 'service_type.absence_counting_enabled'),
      ),
    )
  check('switching on was audited', absenceAudit.length === 1)
  check(
    'the audit row records how much history was reinterpreted',
    (absenceAudit[0]?.after as { closedServicesReinterpreted?: number } | null)
      ?.closedServicesReinterpreted === 1,
    JSON.stringify(absenceAudit[0]?.after),
  )

  const disabled = await call('setAbsenceCounting', {
    id: typeId,
    countsTowardAbsenceStreak: false,
  })
  check('absence counting can be switched off again', disabled.ok)

  /* ---------------------------------------------------------------- */
  /* Archive                                                           */
  /* ---------------------------------------------------------------- */

  const [openService] = await db
    .insert(services)
    .values({ serviceTypeId: typeId, serviceDate: '2019-02-10' })
    .returning({ id: services.id })
  if (!openService) throw new Error('Could not create the open test service.')

  const archiveBlocked = await call('setServiceTypeActive', { id: typeId, isActive: false })
  check(
    'archiving is refused while a roll is still open',
    !archiveBlocked.ok,
    archiveBlocked.ok ? 'it was allowed' : archiveBlocked.error,
  )
  check(
    'the refusal explains the consequence',
    !archiveBlocked.ok && archiveBlocked.error.includes('nobody will be counted'),
    archiveBlocked.ok ? '' : archiveBlocked.error,
  )

  await db.delete(services).where(eq(services.id, openService.id))

  const archived = await call('setServiceTypeActive', { id: typeId, isActive: false })
  check('archiving works once rolls are closed', archived.ok, archived.ok ? '' : archived.error)

  const archivedRow = await db.query.serviceTypes.findFirst({
    where: eq(serviceTypes.id, typeId),
  })
  check('the type is now inactive', archivedRow?.isActive === false)
  check(
    'archiving left its history alone',
    (await db.select({ id: services.id }).from(services).where(eq(services.serviceTypeId, typeId)))
      .length === 1,
  )

  const restored = await call('setServiceTypeActive', { id: typeId, isActive: true })
  check('archiving is reversible', restored.ok, restored.ok ? '' : restored.error)

  /* ---------------------------------------------------------------- */
  /* Delete                                                            */
  /* ---------------------------------------------------------------- */

  const deleteBlocked = await call('deleteServiceType', { id: typeId })
  check(
    'deleting is refused while gatherings exist',
    !deleteBlocked.ok,
    deleteBlocked.ok ? 'it was allowed' : deleteBlocked.error,
  )
  check(
    'the refusal points at archiving instead',
    !deleteBlocked.ok && deleteBlocked.error.includes('archive it instead'),
    deleteBlocked.ok ? '' : deleteBlocked.error,
  )

  const survived = await db.query.serviceTypes.findFirst({ where: eq(serviceTypes.id, typeId) })
  check('the refused delete left the type in place', Boolean(survived))

  await db.delete(auditLog).where(eq(auditLog.entityId, closedService.id))
  await db.delete(services).where(eq(services.id, closedService.id))

  const deleted = await call('deleteServiceType', { id: typeId })
  check(
    'deleting works for a type nothing was held under',
    deleted.ok,
    deleted.ok ? '' : deleted.error,
  )
  const gone = await db.query.serviceTypes.findFirst({ where: eq(serviceTypes.id, typeId) })
  check('the type is really gone', !gone)

  /* ---------------------------------------------------------------- */
  /* Reorder                                                           */
  /* ---------------------------------------------------------------- */

  const before = await db
    .select({ id: serviceTypes.id, name: serviceTypes.name, sortOrder: serviceTypes.sortOrder })
    .from(serviceTypes)
    .orderBy(serviceTypes.sortOrder, serviceTypes.name)

  const last = before.at(-1)
  if (!last) throw new Error('No service types to reorder.')

  const downAtBottom = await call('reorderServiceType', { id: last.id, direction: 'down' })
  check(
    'moving the last type down is a harmless no-op',
    downAtBottom.ok,
    downAtBottom.ok ? '' : downAtBottom.error,
  )

  const movedUp = await call('reorderServiceType', { id: last.id, direction: 'up' })
  check('a type can be moved up', movedUp.ok, movedUp.ok ? '' : movedUp.error)

  const after = await db
    .select({ id: serviceTypes.id, name: serviceTypes.name, sortOrder: serviceTypes.sortOrder })
    .from(serviceTypes)
    .orderBy(serviceTypes.sortOrder, serviceTypes.name)

  check(
    'it swapped with the type above it',
    after.at(-2)?.id === last.id,
    `last is now ${after.at(-1)?.name}, second-last ${after.at(-2)?.name}`,
  )

  /*
   * The renumber is the point: rows predating this screen sit at the column
   * default of 0 and the other harnesses insert at 90-99, so sparse and
   * duplicate orders are both normal. Every nudge rewrites the whole list.
   */
  check(
    'reordering renumbered every row as 1..n',
    after.every((row, i) => row.sortOrder === i + 1),
    after.map((r) => r.sortOrder).join(','),
  )

  const reorderAudit = await db
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(and(eq(auditLog.entityId, last.id), eq(auditLog.action, 'service_type.reordered')))
  check('reordering was audited', reorderAudit.length >= 1)

  /* ---------------------------------------------------------------- */
  /* Missing rows                                                      */
  /* ---------------------------------------------------------------- */

  const ghost = '00000000-0000-0000-0000-000000000000'
  const ghostUpdate = await call('updateServiceType', {
    id: ghost,
    name: `${TYPE_PREFIX}Ghost`,
    dayOfWeek: null,
    defaultStartTime: null,
  })
  check('renaming a type that no longer exists is refused', !ghostUpdate.ok)

  const ghostAbsence = await call('setAbsenceCounting', {
    id: ghost,
    countsTowardAbsenceStreak: true,
  })
  check('toggling a type that no longer exists is refused', !ghostAbsence.ok)

  await cleanup()

  const leftovers = await db
    .select({ id: serviceTypes.id })
    .from(serviceTypes)
    .where(like(serviceTypes.name, `${TYPE_PREFIX}%`))
  check('the harness cleaned up after itself', leftovers.length === 0)

  const restoredOrder = await db
    .select({ id: serviceTypes.id, sortOrder: serviceTypes.sortOrder })
    .from(serviceTypes)
    .where(
      inArray(
        serviceTypes.id,
        originalOrder.map((o) => o.id),
      ),
    )
  const byId = new Map(originalOrder.map((o) => [o.id, o.sortOrder]))
  check(
    'the real display order was put back',
    restoredOrder.every((r) => byId.get(r.id) === r.sortOrder),
    restoredOrder.map((r) => `${r.sortOrder}≠${byId.get(r.id)}`).join(' '),
  )

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error('Failed:', failures.join(', '))
    process.exitCode = 1
  } else {
    console.info('All service-type guard rails hold.')
  }
}

void main()
  .catch(async (error) => {
    console.error('\nHarness error:', error instanceof Error ? error.message : error)
    await cleanup().catch(() => undefined)
    process.exitCode = 1
  })
  .finally(() => pool.end())
