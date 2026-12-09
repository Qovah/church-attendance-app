/**
 * Exercises the report server functions over real HTTP against the dev server.
 *
 *   pnpm dev                                   # in another terminal
 *   pnpm check:reports
 *
 * This one matters more than the other harnesses. The reports are where an
 * attendance system starts lying: an off-by-one in the absence rule does not
 * crash, it quietly tells a pastor to chase somebody who was never missing,
 * or — worse — stays silent about somebody who was.
 *
 * It builds a small, fully known world (its own service type, four dated
 * services, four members with different join dates and deliberately chosen
 * attendance patterns), then asserts the reports agree with hand-computed
 * answers. Everything it makes is deleted on the way out.
 *
 * Note the test members are mixed in with the ~900 real ones, so every
 * assertion is about *specific* members by name rather than about totals.
 */
import 'dotenv/config'
import fs from 'node:fs'
import { and, eq, inArray, isNotNull, isNull, like, notInArray } from 'drizzle-orm'
import { fromCrossJSON, toJSON } from 'seroval'
import { db, pool } from '../src/db'
import { assignRoleBySlug } from './harness-roles'
import {
  attendance,
  auditLog,
  members,
  serviceReportingCaptures,
  serviceRosterSnapshots,
  serviceTypes,
  services,
  user as userTable,
  verification,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

const ADMIN_PHONE = '+233240000086'
const TYPE_SUNDAY = 'zzrep-Sunday'
const TYPE_MIDWEEK = 'zzrep-Midweek'
/** The church runs two Sunday services, which are two TYPES on one date. */
const TYPE_SECOND = 'zzrep-SecondService'
const NAME_PREFIX = 'ZZReport'

/* Four consecutive Sundays, oldest first. */
const D1 = '2019-03-03'
const D2 = '2019-03-10'
const D3 = '2019-03-17'
const D4 = '2019-03-24'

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

function serverFnUrl(file: string, exportName: string): string {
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

/** GET server functions take a `?payload=` query param, not a body. */
async function callGet(file: string, exportName: string, data: unknown): Promise<CallResult> {
  const payload = encodeURIComponent(JSON.stringify(toJSON({ data })))
  const response = await fetch(`${serverFnUrl(file, exportName)}?payload=${payload}`, {
    method: 'GET',
    headers: { 'x-tsr-serverFn': 'true', Origin: BASE, Cookie: cookie },
  })
  const text = await response.text()
  if (text.includes('$TSR/Error')) return { ok: false, error: extractMessage(text) }
  if (!response.ok) return { ok: false, error: extractMessage(text) }
  return { ok: true, value: text }
}

/** POST server functions take a seroval body. */
async function callPost(file: string, exportName: string, data: unknown): Promise<CallResult> {
  const response = await fetch(serverFnUrl(file, exportName), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tsr-serverFn': 'true',
      Origin: BASE,
      Cookie: cookie,
    },
    body: JSON.stringify(toJSON({ data })),
  })
  const text = await response.text()
  if (text.includes('$TSR/Error')) return { ok: false, error: extractMessage(text) }
  if (!response.ok) return { ok: false, error: extractMessage(text) }
  return { ok: true, value: text }
}

/**
 * Writing a sample PDF to disk is off unless explicitly asked for.
 *
 * These reports contain the real roster — hundreds of names, phone numbers and
 * cell assignments. Dropping that into /tmp on every test run would scatter
 * member PII across the machine for the sake of a layout check nobody asked
 * for. Opt in with WRITE_PDF_SAMPLES=1 when you actually want to look, and
 * delete the file afterwards.
 */
function writeSample(name: string, bytes: Buffer) {
  if (process.env.WRITE_PDF_SAMPLES !== '1') return
  const target = `/tmp/ghlc-${name}-sample.pdf`
  fs.writeFileSync(target, bytes)
  console.warn(`        wrote ${target} — contains real member PII, delete it when done`)
}

function extractMessage(payload: string): string {
  const match = /"message":\{[^}]*?"s":"((?:[^"\\]|\\.)*)"/.exec(payload)
  return match?.[1] ? JSON.parse(`"${match[1]}"`) : payload.slice(0, 200)
}

/**
 * Decode a server-function reply properly rather than regexing it.
 *
 * Seroval stores an object as parallel `k` (keys) and `v` (values) arrays, so
 * a payload containing `present: 2` never contains the text `"present":2`. An
 * earlier version of this harness matched on that and reported `null` for
 * every number, which looked like six broken reports instead of one broken
 * assertion. Decode, don't pattern-match.
 */
function decode<T>(payload: string): T {
  const parsed: unknown = JSON.parse(payload)
  /*
   * `fromCrossJSON`, not `fromJSON`. TanStack serialises replies with seroval's
   * CROSS-reference format — the giveaway is the `"o":0` field on nested nodes
   * — and `fromJSON` rejects it with a bare "Seroval Error (step: 3)" that
   * says nothing about why. Requests go the other way with plain `toJSON`,
   * which is why the asymmetry is easy to miss.
   */
  const revived = fromCrossJSON(parsed as Parameters<typeof fromCrossJSON>[0], {
    refs: new Map(),
  }) as { result: T }
  return revived.result
}

async function signInAdmin() {
  const email = syntheticEmailForPhone(ADMIN_PHONE)
  const existing = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (existing) {
    await db
      .update(userTable)
      .set({ banned: false, role: 'admin' })
      .where(eq(userTable.id, existing.id))
  } else {
    const ctx = await auth.$context
    await ctx.internalAdapter.createUser(
      {
        name: 'ZZ Report Admin',
        email,
        emailVerified: false,
        role: 'admin',
        phoneNumber: ADMIN_PHONE,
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
    where: eq(userTable.phoneNumber, ADMIN_PHONE),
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
  /* Roles are rows now: the slug above is only a label until it is assigned. */
  await assignRoleBySlug(account.id, 'admin')
  const signedIn = await fetch(`${BASE}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: ADMIN_PHONE, password: HARNESS_PASSWORD }),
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
    .where(inArray(serviceTypes.name, [TYPE_SUNDAY, TYPE_MIDWEEK, TYPE_SECOND]))
  for (const s of made) {
    await db.delete(attendance).where(eq(attendance.serviceId, s.id))
    await db.delete(auditLog).where(eq(auditLog.entityId, s.id))
    await db.delete(services).where(eq(services.id, s.id))
  }
  await db
    .delete(serviceTypes)
    .where(inArray(serviceTypes.name, [TYPE_SUNDAY, TYPE_MIDWEEK, TYPE_SECOND]))

  const testMembers = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${NAME_PREFIX}%`))
  for (const m of testMembers) {
    await db.delete(attendance).where(eq(attendance.memberId, m.id))
    await db.delete(members).where(eq(members.id, m.id))
  }

  const row = await db.query.user.findFirst({
    where: eq(userTable.email, syntheticEmailForPhone(ADMIN_PHONE)),
  })
  if (row) {
    await db.delete(auditLog).where(eq(auditLog.actorUserId, row.id))
    const ctx = await auth.$context
    await ctx.internalAdapter.deleteUser(row.id)
    await db.delete(verification).where(eq(verification.identifier, ADMIN_PHONE))
  }
}

async function main() {
  console.info(`Checking report correctness against ${BASE}\n`)
  await cleanup()

  /* ---- Build a world whose answers we know by hand ---- */

  const [sundayType] = await db
    .insert(serviceTypes)
    .values({
      name: TYPE_SUNDAY,
      dayOfWeek: 0,
      countsTowardAbsenceStreak: true,
      sortOrder: 90,
    })
    .returning({ id: serviceTypes.id })
  const [midweekType] = await db
    .insert(serviceTypes)
    .values({
      name: TYPE_MIDWEEK,
      dayOfWeek: 3,
      countsTowardAbsenceStreak: false,
      sortOrder: 91,
    })
    .returning({ id: serviceTypes.id })
  /*
   * Second service is its own TYPE, not a second instance of the first:
   * `services_type_date_unique` allows one service per type per date, and the
   * church's two Sunday gatherings really are two named types (Morning Glory,
   * Hope Secrets). It counts toward absence exactly as the first does.
   */
  const [secondType] = await db
    .insert(serviceTypes)
    .values({
      name: TYPE_SECOND,
      dayOfWeek: 0,
      countsTowardAbsenceStreak: true,
      sortOrder: 92,
    })
    .returning({ id: serviceTypes.id })
  if (!sundayType || !midweekType || !secondType) throw new Error('Could not create service types.')

  const mk = async (date: string, typeId: string, closed: boolean) => {
    const [row] = await db
      .insert(services)
      .values({
        serviceTypeId: typeId,
        serviceDate: date,
        rollClosedAt: closed ? new Date() : null,
        rosterSizeAtClose: closed ? 4 : null,
      })
      .returning({ id: services.id })
    return row!.id
  }

  const s1 = await mk(D1, sundayType.id, true)
  /*
   * A SECOND Sunday service on D1, which is the shape the church actually
   * runs: first service, then second service. Deliberately on an existing
   * date so the watchlist still sees four occasions — both collapse into one.
   */
  const s1b = await mk(D1, secondType.id, true)
  const s2 = await mk(D2, sundayType.id, true)
  const s3 = await mk(D3, sundayType.id, true)
  const s4 = await mk(D4, sundayType.id, true)
  /* A second service on the SAME date as s4, to test the Sunday collapse. */
  await mk(D4, midweekType.id, true)
  /* An OPEN service after everything, which must contribute no absences. */
  const sOpen = await mk('2019-03-31', sundayType.id, false)
  /*
   * D2 now runs two counting services and only the first is closed — the
   * Sunday morning where somebody is still marking second service. The date
   * is not readable yet, so it is neither an occasion nor a miss for anyone
   * until that roll is closed.
   */
  await mk(D2, secondType.id, false)

  const addMember = async (name: string, joinedAt: string, birthMonth: number) => {
    const [row] = await db
      .insert(members)
      .values({
        displayName: `${NAME_PREFIX} ${name}`,
        status: 'active',
        membershipStage: 'member',
        joinedAt,
        birthMonth,
        source: 'app',
      })
      .returning({ id: members.id })
    return row!.id
  }

  /*
   * Faithful     — present at all four Sundays.
   * Quiet        — present at D1 only, then missed D2, D3, D4  → streak 3.
   * Newcomer     — joined AFTER D3, present at D4              → streak 0,
   *                and crucially must NOT be absent from D1–D3.
   * GhostNewbie  — joined after D3, never attended             → streak 1 only
   *                (D4), not 4. This is the eligibility guard.
   */
  /*
   * FirstOnly comes to first service and goes home, every week. The whole
   * point of day-level absence: he must never appear on the follow-up list
   * for second service, because he was in church that morning.
   */
  const faithful = await addMember('Faithful', '2019-01-01', 3)
  const quiet = await addMember('Quiet', '2019-01-01', 3)
  const newcomer = await addMember('Newcomer', '2019-03-20', 7)
  await addMember('GhostNewbie', '2019-03-20', 7)

  const mark = async (serviceId: string, memberId: string) => {
    await db.insert(attendance).values({ serviceId, memberId, method: 'group_leader' })
  }

  const firstOnly = await addMember('FirstOnly', '2019-01-01', 3)
  /*
   * A duplicate record that attended, then was merged into the survivor. The
   * attendance row stays on the tombstone — a merge is soft (merge.ts).
   */
  const survivor = await addMember('Survivor', '2019-01-01', 3)
  const duplicate = await addMember('Duplicate', '2019-01-01', 3)

  for (const s of [s1, s2, s3, s4]) await mark(s, faithful)
  await mark(s1, quiet)
  /* Present at first service on D1, and at nothing else, ever. */
  await mark(s1, firstOnly)
  /* The duplicate attended the UNCAPTURED second service, then was merged. */
  await mark(s1b, duplicate)
  await db.update(members).set({ mergedIntoId: survivor }).where(eq(members.id, duplicate))
  await mark(s4, newcomer)
  /* Nobody marked for sOpen, and GhostNewbie is never marked anywhere. */

  /*
   * This database is live — the church's own closed services sit alongside the
   * ones this harness invents, and they are NEWER than the 2019 dates used
   * here. A real member of this harness's world therefore also "missed" every
   * real occasion, which is correct behaviour and must not be deleted to make
   * the arithmetic tidy.
   *
   * So measure the baseline instead of assuming an empty world: count the
   * pre-existing closed, counting occasions (collapsed by date, as the report
   * does) and fold that into every expectation below.
   */
  const foreign = await db
    .select({ date: services.serviceDate, counts: serviceTypes.countsTowardAbsenceStreak })
    .from(services)
    .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
    .where(
      and(
        isNotNull(services.rollClosedAt),
        notInArray(serviceTypes.name, [TYPE_SUNDAY, TYPE_MIDWEEK, TYPE_SECOND]),
      ),
    )
  /*
   * Real dates that are half-marked are not occasions, so they must not be
   * counted in the baseline either.
   *
   * This database is the developer's own, and somebody may well have a Sunday
   * open right now. Its closed sibling would otherwise inflate every
   * expectation below by one and fail the suite for a reason that has nothing
   * to do with the code under test.
   */
  const foreignIncomplete = new Set(
    (
      await db
        .select({ date: services.serviceDate })
        .from(services)
        .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
        .where(
          and(
            isNull(services.rollClosedAt),
            eq(serviceTypes.countsTowardAbsenceStreak, true),
            notInArray(serviceTypes.name, [TYPE_SUNDAY, TYPE_MIDWEEK, TYPE_SECOND]),
          ),
        )
    ).map((row) => row.date),
  )

  /*
   * THREE different baselines, because the reports count three different
   * things and conflating them is what made this harness wrong once already:
   *
   *  - the watchlist counts OCCASIONS: counting-type services collapsed by
   *    date, so two Sunday services on one morning are one occasion;
   *  - a member's missed streak counts counting-type SERVICES, uncollapsed;
   *  - a member's history counts every closed service of ANY type.
   *
   * They coincide whenever the church has closed exactly one service, which
   * is why a second closed service is what exposed the difference.
   */
  const foreignCounting = foreign.filter((f) => f.counts && !foreignIncomplete.has(f.date))
  const extra = new Set(foreignCounting.map((f) => f.date)).size
  const extraCountingServices = foreignCounting.length
  const extraClosedServices = foreign.length
  console.info(
    `  (baseline in this live database: ${extra} counting occasion(s), ${extraCountingServices} counting service(s), ${extraClosedServices} closed service(s) — folded into the expectations below)\n`,
  )

  await signInAdmin()

  /* ---- 1. Service summary ---- */
  console.info('Service summary:')
  const sum1 = await callGet('reports', 'fetchServiceSummary', { serviceId: s1 })
  check('the service summary loads', sum1.ok, sum1.ok ? '' : sum1.error)
  if (sum1.ok) {
    check(
      'present counts the three who were marked at first service on D1',
      decode<{ present: number }>(sum1.value).present === 3,
      `got ${decode<{ present: number }>(sum1.value).present}`,
    )
    check(
      'D1 does not count members who joined later as absent',
      !sum1.value.includes(`${NAME_PREFIX} Newcomer`),
      'a later joiner leaked into the D1 summary',
    )
  }

  const sumOpen = await callGet('reports', 'fetchServiceSummary', { serviceId: sOpen })
  check(
    'an OPEN service reports absent as null, not as everybody',
    sumOpen.ok && decode<{ absent: number | null }>(sumOpen.value).absent === null,
    sumOpen.ok
      ? `absent was ${decode<{ absent: number | null }>(sumOpen.value).absent}`
      : sumOpen.error,
  )

  /* ---- 2. Absentee list ---- */
  console.info('\nAbsentee list:')
  const absOpen = await callGet('reports', 'fetchAbsentees', { serviceId: sOpen })
  check(
    'an open roll refuses to produce an absentee list',
    !absOpen.ok,
    'it returned a list for an unclosed roll',
  )
  check(
    'and says to close it first',
    !absOpen.ok && absOpen.error.toLowerCase().includes('clos'),
    absOpen.ok ? '' : absOpen.error,
  )

  /*
   * D3, because D2 deliberately has a second service still open. Quiet missed
   * D3, Faithful was there, and Newcomer had not joined yet.
   */
  const abs3 = await callGet('reports', 'fetchAbsentees', { serviceId: s3 })
  check('the absentee list loads for a closed roll', abs3.ok, abs3.ok ? '' : abs3.error)
  if (abs3.ok) {
    check('Quiet is absent from D3', abs3.value.includes(`${NAME_PREFIX} Quiet`))
    check('Faithful is NOT absent from D3', !abs3.value.includes(`${NAME_PREFIX} Faithful`))
    check(
      'Newcomer is NOT absent from D3 (joined after it)',
      !abs3.value.includes(`${NAME_PREFIX} Newcomer`),
      'the eligibility guard failed on the absentee list',
    )
  }

  /*
   * A day whose second service is still being marked has no absentee list at
   * all — not a partial one drawn from the service that happens to be closed.
   */
  const absHalf = await callGet('reports', 'fetchAbsentees', { serviceId: s2 })
  check('a half-marked day refuses to produce an absentee list', !absHalf.ok)
  check(
    'and names the service still to be closed',
    !absHalf.ok && absHalf.error.includes(TYPE_SECOND),
    absHalf.ok ? '' : absHalf.error,
  )

  /*
   * Absence belongs to the DAY, not to one service.
   *
   * D1 runs two Sunday services. Somebody marked at the first one is in
   * church that morning, so he must not appear on the absentee list for the
   * second — the list that produces follow-up messages. This is the check
   * that stops a faithful member being asked where he was.
   */
  type Absentees = {
    absentees: { id: string; displayName: string }[]
    combinesServices: boolean
    countedServices: { typeName: string }[]
    date: string
  }
  const absSecond = await callGet('reports', 'fetchAbsentees', { serviceId: s1b })
  check(
    'the absentee list loads for the second service',
    absSecond.ok,
    absSecond.ok ? '' : absSecond.error,
  )
  if (absSecond.ok) {
    const payload = decode<Absentees>(absSecond.value)
    const named = (name: string) =>
      payload.absentees.some((row) => row.displayName === `${NAME_PREFIX} ${name}`)
    check(
      'somebody who came to FIRST service only is NOT absent from second service',
      !named('FirstOnly'),
      'a member who was in church that morning was put on the follow-up list',
    )
    check('Faithful is not absent either', !named('Faithful'))
    check('nor is Quiet, who was also at first service', !named('Quiet'))
    /*
     * Nobody who joined after D1 may appear: the eligibility guard has to
     * survive the day-level union, not just the single-service path.
     */
    check(
      'and nobody who joined after that date is on the list',
      !named('Newcomer') && !named('GhostNewbie'),
      'a later joiner was charged for a service predating them',
    )
    check('the list says it covers the whole day', payload.combinesServices)
    check(
      'and names both Sunday services it counted',
      payload.countedServices.length === 2,
      `counted ${payload.countedServices.length}`,
    )
    check('and reports the date it covers', payload.date === D1, `got ${payload.date}`)
  }
  /*
   * A MIXED day: one gathering with a reporting capture, one without.
   *
   * The capture stores presence against the surviving member id, while a raw
   * attendance row still carries the tombstoned duplicate's. Combining them
   * without following the merge would leave the survivor looking absent from
   * a day they attended — a merged duplicate turning a present member into a
   * follow-up call.
   */
  await db.insert(serviceReportingCaptures).values({ serviceId: s1, historyComplete: true })
  await db.insert(serviceRosterSnapshots).values({
    serviceId: s1,
    memberId: survivor,
    eligible: true,
    present: false,
    membershipStage: 'member',
    status: 'active',
    historyKnown: true,
  })
  const absMixed = await callGet('reports', 'fetchAbsentees', { serviceId: s1 })
  check(
    'the absentee list loads for a mixed captured/legacy day',
    absMixed.ok,
    absMixed.ok ? '' : absMixed.error,
  )
  if (absMixed.ok) {
    check(
      'a merge is followed before captured and legacy presence are combined',
      !decode<Absentees>(absMixed.value).absentees.some((row) => row.id === survivor),
      'the surviving member was reported absent from a day their duplicate attended',
    )
  }

  /*
   * D4 has a Sunday service and a midweek one on the same date. Midweek does
   * not count toward absence, exactly as the watchlist excludes it, so the
   * day group is the Sunday alone.
   */
  const absD4 = await callGet('reports', 'fetchAbsentees', { serviceId: s4 })
  /*
   * Asserted, not assumed. Guarding the assertion behind `if (absD4.ok)`
   * meant a refusal turned the check into a silent skip — the failure mode
   * this suite exists to catch.
   */
  check('the absentee list loads for D4', absD4.ok, absD4.ok ? '' : absD4.error)
  if (absD4.ok) {
    const payload = decode<Absentees>(absD4.value)
    check(
      'a non-counting midweek service on the same date is excluded',
      payload.countedServices.length === 1 && !payload.combinesServices,
      `counted ${payload.countedServices.length} services`,
    )
  }

  /* ---- 3. Watchlist — the flagging feature ---- */
  console.info('\nWatchlist:')
  type Watch = { rows: { displayName: string; missedCount: number }[]; occasionsConsidered: number }
  const w1 = await callGet('reports', 'fetchWatchlist', { threshold: 1 })
  check('the watchlist loads', w1.ok, w1.ok ? '' : w1.error)
  if (w1.ok) {
    const w = decode<Watch>(w1.value)
    const found = (name: string) => w.rows.find((r) => r.displayName === `${NAME_PREFIX} ${name}`)
    console.info(
      `        (occasions=${w.occasionsConsidered}; ours=${w.rows
        .filter((r) => r.displayName.startsWith(NAME_PREFIX))
        .map((r) => `${r.displayName.replace(`${NAME_PREFIX} `, '')}:${r.missedCount}`)
        .join(', ')})`,
    )
    check(
      /* D2 is half-marked, so it is not an occasion yet: D1, D3, D4. */
      `the three readable test occasions plus ${extra} real one(s) were considered`,
      w.occasionsConsidered === 3 + extra,
      `got ${w.occasionsConsidered}`,
    )
    /* Faithful attended every test occasion, so their only misses are real ones. */
    check(
      'Faithful missed nothing in the test world',
      (found('Faithful')?.missedCount ?? 0) === extra,
      `got ${found('Faithful')?.missedCount}`,
    )
    check(
      /*
       * D3 and D4 only. D2 is skipped while its second service is open —
       * nobody is charged a miss for a morning still being marked.
       */
      'Quiet missed D3 and D4, and is not charged for the half-marked D2',
      found('Quiet')?.missedCount === 2 + extra,
      `got ${found('Quiet')?.missedCount}`,
    )
    check(
      'Newcomer missed nothing they were on the roll for',
      (found('Newcomer')?.missedCount ?? 0) === extra,
      `got ${found('Newcomer')?.missedCount} — the Sunday-collapse or eligibility logic is wrong`,
    )
    check(
      'GhostNewbie missed only the one test occasion they were eligible for',
      found('GhostNewbie')?.missedCount === 1 + extra,
      `got ${found('GhostNewbie')?.missedCount} — a new member was charged for services predating them`,
    )
    check(
      'GhostNewbie is NOT charged for the three occasions before they joined',
      (found('GhostNewbie')?.missedCount ?? 99) < 4,
      'the eligibility guard failed',
    )
  }

  const w3 = await callGet('reports', 'fetchWatchlist', { threshold: 3 })

  if (w3.ok) {
    const w = decode<Watch>(w3.value)
    const has = (name: string) => w.rows.some((r) => r.displayName === `${NAME_PREFIX} ${name}`)
    check('at threshold 3 Quiet still appears', has('Quiet'))
    check(
      'at threshold 3 Faithful does not appear',
      !has('Faithful'),
      'someone present at every test occasion was flagged',
    )
  }

  /* ---- 4. Trend ---- */
  console.info('\nTrend:')
  const trend = await callGet('reports', 'fetchAttendanceTrend', {
    serviceTypeId: sundayType.id,
    limit: 26,
  })
  check('the trend loads', trend.ok, trend.ok ? '' : trend.error)
  if (trend.ok) {
    const firstDate = /"\d{4}-\d{2}-\d{2}"/.exec(trend.value)?.[0]
    check(
      'the trend excludes the open service',
      !trend.value.includes('2019-03-31'),
      'an unclosed service appeared in the trend',
    )
    check('the trend is oldest-first', firstDate === `"${D1}"`, `first date was ${firstDate}`)
  }

  /* ---- 5. Member history ---- */
  console.info('\nMember history:')
  const hist = await callGet('reports', 'fetchMemberHistory', { memberId: quiet })
  check('member history loads', hist.ok, hist.ok ? '' : hist.error)
  if (hist.ok) {
    check(
      'Quiet attended exactly one of the services considered',
      decode<{ attendedCount: number }>(hist.value).attendedCount === 1,
      `got ${decode<{ attendedCount: number }>(hist.value).attendedCount}`,
    )
    check(
      /*
       * OCCASIONS, not services: the streak collapses two services on one
       * date into one miss, like the watchlist. Quiet was at first service on
       * D1, so D1 is not a miss however many services it held.
       */
      `and the current missed streak is ${2} readable test occasions plus the real ones`,
      decode<{ currentStreakMissed: number }>(hist.value).currentStreakMissed === 2 + extra,
      `got ${decode<{ currentStreakMissed: number }>(hist.value).currentStreakMissed}`,
    )
  }

  const histNew = await callGet('reports', 'fetchMemberHistory', { memberId: newcomer })
  if (histNew.ok) {
    check(
      "a newcomer's history excludes services from before they joined",
      decode<{ eligibleCount: number }>(histNew.value).eligibleCount === 2 + extraClosedServices,
      `expected 2 test services (D4 + the same-date midweek) plus ${extraClosedServices} real, got ${decode<{ eligibleCount: number }>(histNew.value).eligibleCount}`,
    )
  }

  /* ---- 6. Group comparison ---- */
  console.info('\nGroup comparison:')
  const groupCmp = await callGet('reports', 'fetchGroupComparison', { lastNServices: 8 })
  check('group comparison loads', groupCmp.ok, groupCmp.ok ? '' : groupCmp.error)
  check(
    'it reports how many services it considered',
    groupCmp.ok && decode<{ servicesConsidered: number }>(groupCmp.value).servicesConsidered > 0,
  )

  /* ---- 7. Birthdays ---- */
  console.info('\nBirthdays:')
  const bdays = await callGet('reports', 'fetchBirthdays', { month: 7 })
  check('birthdays load', bdays.ok, bdays.ok ? '' : bdays.error)
  if (bdays.ok) {
    check('July includes the two July members', bdays.value.includes(`${NAME_PREFIX} Newcomer`))
    check('July excludes the March members', !bdays.value.includes(`${NAME_PREFIX} Quiet`))
  }

  /* ---- 8. PDF export ---- */
  console.info('\nPDF export:')
  type Pdf = { filename: string; base64: string; byteLength: number }

  const mCsv = await callPost('members', 'downloadMembersCsv', {})
  check('the member directory CSV builds', mCsv.ok, mCsv.ok ? '' : mCsv.error)
  if (mCsv.ok) {
    const out = decode<Pdf>(mCsv.value)
    const bytes = Buffer.from(out.base64, 'base64')
    check(
      'the member CSV has headers',
      bytes.toString('utf8').startsWith('\uFEFF"Name","Cell","Stage","Status"'),
    )
    check('the member CSV filename is dated', /^members-\d{4}-\d{2}-\d{2}\.csv$/.test(out.filename))
    check('the member CSV byte length matches', out.byteLength === bytes.byteLength)
  }
  const adminCookie = cookie
  cookie = ''
  try {
    const denied = await callPost('members', 'downloadMembersCsv', {})
    check('anonymous callers cannot export members', !denied.ok)
  } finally {
    cookie = adminCookie
  }

  const wPdf = await callPost('reports', 'downloadWatchlistPdf', { threshold: 1 })
  check('the watchlist PDF builds', wPdf.ok, wPdf.ok ? '' : wPdf.error)
  if (wPdf.ok) {
    const out = decode<Pdf>(wPdf.value)
    const bytes = Buffer.from(out.base64, 'base64')
    check(
      'it is a real PDF',
      bytes.subarray(0, 5).toString() === '%PDF-',
      bytes.subarray(0, 8).toString(),
    )
    check(
      'the filename is dated',
      /^absence-watchlist-\d{4}-\d{2}-\d{2}\.pdf$/.test(out.filename),
      out.filename,
    )
    check('the byte length is reported honestly', out.byteLength === bytes.byteLength)

    /*
     * The reason this app uses pdfmake at all: column headers must reprint on
     * every page. Count pages, then count header occurrences — a long list
     * spanning pages with the header only once would be unreadable from page
     * two onwards, and nothing else would catch it.
     */
    const raw = bytes.toString('latin1')
    const pages = (raw.match(/\/Type\s*\/Page[^s]/g) ?? []).length
    check('it spans several pages', pages > 1, `got ${pages} page(s)`)
    check(
      'the logo is embedded',
      raw.includes('/Image') || raw.includes('/XObject'),
      'no image object found',
    )
    console.info(`        (${pages} pages, ${Math.round(bytes.byteLength / 1024)} KB)`)
    writeSample('watchlist', bytes)
  }

  const aPdf = await callPost('reports', 'downloadAbsenteesPdf', { serviceId: s3 })
  check('the absentee PDF builds', aPdf.ok, aPdf.ok ? '' : aPdf.error)
  if (aPdf.ok) {
    const out = decode<Pdf>(aPdf.value)
    const bytes = Buffer.from(out.base64, 'base64')
    check('the absentee PDF is a real PDF', bytes.subarray(0, 5).toString() === '%PDF-')
    console.info(`        (${Math.round(bytes.byteLength / 1024)} KB)`)
    writeSample('absentees', bytes)
  }

  const openPdf = await callPost('reports', 'downloadAbsenteesPdf', { serviceId: sOpen })
  check(
    'an absentee PDF is refused for an unclosed roll',
    !openPdf.ok,
    'a PDF was produced for a roll nobody had closed',
  )

  await cleanup()
  const leftMembers = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${NAME_PREFIX}%`))
  const leftTypes = await db
    .select({ id: serviceTypes.id })
    .from(serviceTypes)
    .where(inArray(serviceTypes.name, [TYPE_SUNDAY, TYPE_MIDWEEK, TYPE_SECOND]))
  check(
    'the harness cleaned up after itself',
    leftMembers.length === 0 && leftTypes.length === 0,
    `${leftMembers.length} members, ${leftTypes.length} types left`,
  )

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error('Failed:', failures.join('; '))
    process.exitCode = 1
  } else {
    console.info('All report guard rails hold.')
  }
}

void main()
  .catch(async (error) => {
    console.error('\nHarness error:', error instanceof Error ? error.message : error)
    await cleanup().catch(() => undefined)
    process.exitCode = 1
  })
  .finally(() => pool.end())
