/**
 * Exercises per-cell roll completion over real HTTP against the running dev
 * server.
 *
 *   pnpm dev                                   # in another terminal
 *   pnpm tsx scripts/check-cell-rolls.ts
 *
 * For a built workerd server, set CHECK_BUILT=true and BETTER_AUTH_URL.
 *
 * Same approach and reasons as check-groups.ts and check-attendance.ts: the
 * guard rails worth testing live in middleware and handler bodies that only
 * exist inside a request.
 *
 * The assertion this suite exists for is the one in the middle: **a cell may
 * report with nobody present, and that is different from not reporting at
 * all.** Everything else here protects that distinction, because the whole
 * feature is the difference between "nobody came" and "nobody looked".
 *
 * It builds its own region, cells, service type, service and members, on a
 * date far in the past, and deletes all of it on the way out. It never closes
 * a roll for a real service.
 */
import 'dotenv/config'
import { globSync, readFileSync } from 'node:fs'
import { and, eq, inArray } from 'drizzle-orm'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import { assignRoleBySlug } from './harness-roles'
import {
  attendance,
  auditLog,
  groupRolls,
  groups,
  members,
  serviceTypes,
  services,
  user as userTable,
  verification,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

const ADMIN_PHONE = '+233240000095'
const TEST_DATE = '2019-02-03'
const TEST_TYPE = 'zzroll-Service'
const PREFIX = 'zzroll-'
const MEMBER_NAMES = ['ZZ Roll Check A', 'ZZ Roll Check B', 'ZZ Roll Check Leader']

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

function serverFnUrl(exportName: string, file = 'cell-rolls'): string {
  if (process.env.CHECK_BUILT === 'true') {
    for (const path of globSync('.output/server/**/*.mjs')) {
      const source = readFileSync(path, 'utf8')
      const match = new RegExp(
        `id:"([a-f0-9]+)",name:"${exportName}",filename:"src/lib/server/${file}\\.ts"`,
      ).exec(source)
      if (match?.[1]) return `${BASE}/_serverFn/${match[1]}`
    }
    throw new Error(`No built server function found for ${exportName}.`)
  }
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

function extractMessage(payload: string): string {
  const match = /"message":\{[^}]*?"s":"((?:[^"\\]|\\.)*)"/.exec(payload)
  return match?.[1] ? JSON.parse(`"${match[1]}"`) : payload.slice(0, 200)
}

async function call(exportName: string, data: unknown, file?: string): Promise<CallResult> {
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
  const text = await response.text()
  if (text.includes('$TSR/Error')) return { ok: false, error: extractMessage(text) }
  if (!response.ok) return { ok: false, error: extractMessage(text) }
  return { ok: true, value: text }
}

async function callGet(exportName: string, data: unknown, file?: string): Promise<CallResult> {
  const payload = encodeURIComponent(JSON.stringify(toJSON({ data })))
  const response = await fetch(`${serverFnUrl(exportName, file)}?payload=${payload}`, {
    method: 'GET',
    headers: { 'x-tsr-serverFn': 'true', Origin: BASE, Cookie: cookie },
  })
  const text = await response.text()
  if (text.includes('$TSR/Error')) return { ok: false, error: extractMessage(text) }
  if (!response.ok) return { ok: false, error: extractMessage(text) }
  return { ok: true, value: text }
}

async function signIn() {
  const email = syntheticEmailForPhone(ADMIN_PHONE)
  const existing = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (!existing) {
    const ctx = await auth.$context
    await ctx.internalAdapter.createUser(
      {
        name: 'ZZ Roll Harness',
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

  const ctx = await auth.$context
  const account = await db.query.user.findFirst({
    where: eq(userTable.phoneNumber, ADMIN_PHONE),
  })
  if (!account) throw new Error('Harness account missing after creation.')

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
    .set({ mustChangePassword: false, phoneNumberVerified: true, banned: false })
    .where(eq(userTable.id, account.id))
  await assignRoleBySlug(account.id, 'admin')

  const signedIn = await fetch(`${BASE}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: ADMIN_PHONE, password: HARNESS_PASSWORD }),
  })
  if (!signedIn.ok) throw new Error(`sign-in failed: ${signedIn.status} ${await signedIn.text()}`)
  cookie = (signedIn.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('No session cookie returned.')
  return account.id
}

async function cleanup() {
  const madeServices = await db
    .select({ id: services.id })
    .from(services)
    .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
    .where(eq(serviceTypes.name, TEST_TYPE))

  for (const s of madeServices) {
    await db.delete(auditLog).where(eq(auditLog.entityId, s.id))
    await db.delete(groupRolls).where(eq(groupRolls.serviceId, s.id))
    await db.delete(attendance).where(eq(attendance.serviceId, s.id))
    await db.delete(services).where(eq(services.id, s.id))
  }
  await db.delete(serviceTypes).where(eq(serviceTypes.name, TEST_TYPE))

  const testPeople = await db
    .select({ id: members.id })
    .from(members)
    .where(inArray(members.displayName, MEMBER_NAMES))
  if (testPeople.length > 0) {
    const ids = testPeople.map((p) => p.id)
    /* Leadership first: a cell pointing at a member blocks the delete. */
    for (const id of ids) {
      await db.update(groups).set({ leaderMemberId: null }).where(eq(groups.leaderMemberId, id))
    }
    await db.delete(auditLog).where(inArray(auditLog.entityId, ids))
    await db.delete(members).where(inArray(members.id, ids))
  }

  /* Cells before their region — `parent_id` is SET NULL, so a leftover cell
     would otherwise sit with no region and trip the health count. */
  const testCells = await db
    .select({ id: groups.id })
    .from(groups)
    .where(
      and(
        eq(groups.type, 'cell'),
        inArray(groups.name, [`${PREFIX}cell-a`, `${PREFIX}cell-b`, 'Unassigned']),
      ),
    )
  const testRegion = await db.query.groups.findFirst({
    where: and(eq(groups.type, 'region'), eq(groups.name, `${PREFIX}region`)),
  })
  if (testRegion) {
    const children = await db
      .select({ id: groups.id })
      .from(groups)
      .where(eq(groups.parentId, testRegion.id))
    for (const c of children) {
      await db.delete(groupRolls).where(eq(groupRolls.groupId, c.id))
      await db.delete(auditLog).where(eq(auditLog.entityId, c.id))
      await db.delete(groups).where(eq(groups.id, c.id))
    }
    await db.delete(auditLog).where(eq(auditLog.entityId, testRegion.id))
    await db.delete(groups).where(eq(groups.id, testRegion.id))
  }
  void testCells

  await db.delete(groups).where(eq(groups.name, `${PREFIX}ministry`))

  const email = syntheticEmailForPhone(ADMIN_PHONE)
  const row = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (row) {
    await db.delete(auditLog).where(eq(auditLog.actorUserId, row.id))
    const ctx = await auth.$context
    await ctx.internalAdapter.deleteUser(row.id)
    await db.delete(verification).where(eq(verification.identifier, ADMIN_PHONE))
  }
}

async function main() {
  console.info(`Checking per-cell roll completion against ${BASE}\n`)
  await cleanup()
  const adminUserId = await signIn()
  console.info('Signed in as a throwaway administrator.\n')

  /* ---- fixtures ---------------------------------------------------- */
  const [region] = await db
    .insert(groups)
    .values({ name: `${PREFIX}region`, type: 'region' })
    .returning({ id: groups.id })
  if (!region) throw new Error('Could not create the test region.')

  const madeCells = await db
    .insert(groups)
    .values([
      { name: `${PREFIX}cell-a`, type: 'cell' as const, parentId: region.id },
      { name: `${PREFIX}cell-b`, type: 'cell' as const, parentId: region.id },
      { name: 'Unassigned', type: 'cell' as const, parentId: region.id, isUnassignedBucket: true },
    ])
    .returning({ id: groups.id, name: groups.name })
  const cellA = madeCells.find((c) => c.name === `${PREFIX}cell-a`)
  const cellB = madeCells.find((c) => c.name === `${PREFIX}cell-b`)
  if (!cellA || !cellB) throw new Error('Could not create the test cells.')

  const [ministry] = await db
    .insert(groups)
    .values({ name: `${PREFIX}ministry`, type: 'ministry' })
    .returning({ id: groups.id })
  if (!ministry) throw new Error('Could not create the test ministry.')

  /* Two members in cell A, one in cell B, plus the leader linked to the login. */
  const people = await db
    .insert(members)
    .values([
      { displayName: MEMBER_NAMES[0]!, primaryCellId: cellA.id, phoneE164: '+233240000085' },
      { displayName: MEMBER_NAMES[1]!, primaryCellId: cellB.id, phoneE164: '+233240000086' },
      { displayName: MEMBER_NAMES[2]!, primaryCellId: cellA.id, userId: adminUserId },
    ])
    .returning({ id: members.id, name: members.displayName })
  const inA = people.find((p) => p.name === MEMBER_NAMES[0])
  const leaderMember = people.find((p) => p.name === MEMBER_NAMES[2])
  if (!inA || !leaderMember) throw new Error('Could not create the test members.')

  const [type] = await db
    .insert(serviceTypes)
    .values({ name: TEST_TYPE, dayOfWeek: 0, countsTowardAbsenceStreak: false, sortOrder: 99 })
    .returning({ id: serviceTypes.id })
  if (!type) throw new Error('Could not create the test service type.')

  const [service] = await db
    .insert(services)
    .values({ serviceTypeId: type.id, serviceDate: TEST_DATE })
    .returning({ id: services.id })
  if (!service) throw new Error('Could not create the test service.')
  const serviceId = service.id

  /* ---- the progress view ------------------------------------------ */
  const listed = await callGet('fetchCellRolls', { serviceId })
  check('lists cell progress for a service', listed.ok, listed.ok ? '' : listed.error)
  check(
    'a cell with nobody marked and no report still appears',
    listed.ok && listed.value.includes(`${PREFIX}cell-b`),
    'the silent cell was missing — which is the one the report exists to show',
  )
  check(
    'each cell carries its region, so identical names can be told apart',
    listed.ok && listed.value.includes(`${PREFIX}region`),
    listed.ok ? 'no region name in the payload' : listed.error,
  )

  /* ---- completing -------------------------------------------------- */
  const completed = await call('completeCellRoll', { serviceId, cellId: cellA.id })
  check(
    'a cell can be reported with nobody marked present',
    completed.ok,
    completed.ok
      ? ''
      : `${completed.error} — a genuine zero must be reportable, or leaders mark someone to make the button work`,
  )

  const rollRow = await db.query.groupRolls.findFirst({
    where: and(eq(groupRolls.serviceId, serviceId), eq(groupRolls.groupId, cellA.id)),
  })
  check('the completion is stored', rollRow?.completedAt !== null && rollRow !== undefined)
  check(
    'it records who reported it',
    rollRow?.completedBy === adminUserId,
    `stored ${String(rollRow?.completedBy)}`,
  )
  check(
    'it snapshots the roster size, so an old row stays honest',
    rollRow?.rosterSizeAtClose === 2,
    `got ${String(rollRow?.rosterSizeAtClose)}, expected 2`,
  )

  const completedAudit = await db.query.auditLog.findFirst({
    where: and(eq(auditLog.entityId, serviceId), eq(auditLog.action, 'cell_roll.completed')),
  })
  check('reporting is audited', completedAudit !== undefined)

  /* A double tap on a phone must not rewrite who reported it. */
  const firstAt = rollRow?.completedAt?.toISOString()
  const again = await call('completeCellRoll', { serviceId, cellId: cellA.id })
  check('reporting twice is accepted rather than erroring', again.ok, again.ok ? '' : again.error)
  check(
    'and it says it was already reported',
    again.ok && again.value.includes('alreadyComplete'),
    'the response did not carry the alreadyComplete flag',
  )
  const afterSecond = await db.query.groupRolls.findFirst({
    where: and(eq(groupRolls.serviceId, serviceId), eq(groupRolls.groupId, cellA.id)),
  })
  check(
    'the first report is preserved, not overwritten by the second',
    afterSecond?.completedAt?.toISOString() === firstAt,
    `${String(afterSecond?.completedAt?.toISOString())} vs ${String(firstAt)}`,
  )

  /* ---- only a cell has a roll -------------------------------------- */
  const asMinistry = await call('completeCellRoll', { serviceId, cellId: ministry.id })
  check(
    'a ministry cannot report a roll',
    !asMinistry.ok && /not a cell/i.test(asMinistry.error),
    asMinistry.ok ? 'it was allowed — two leaders would claim the same person' : asMinistry.error,
  )

  const asRegion = await call('completeCellRoll', { serviceId, cellId: region.id })
  check(
    'a region cannot report on its cells’ behalf',
    !asRegion.ok && /not a cell/i.test(asRegion.error),
    asRegion.ok ? 'it was allowed' : asRegion.error,
  )

  /* ---- withdrawing -------------------------------------------------- */
  const notReported = await call('reopenCellRoll', { serviceId, cellId: cellB.id })
  check(
    'withdrawing a report that was never made is refused',
    !notReported.ok && /not been reported/i.test(notReported.error),
    notReported.ok ? 'it was allowed' : notReported.error,
  )

  const withdrawn = await call('reopenCellRoll', { serviceId, cellId: cellA.id })
  check('a report can be withdrawn', withdrawn.ok, withdrawn.ok ? '' : withdrawn.error)
  const afterWithdraw = await db.query.groupRolls.findFirst({
    where: and(eq(groupRolls.serviceId, serviceId), eq(groupRolls.groupId, cellA.id)),
  })
  check(
    'and the completion is cleared',
    afterWithdraw?.completedAt === null && afterWithdraw?.rosterSizeAtClose === null,
    `completedAt ${String(afterWithdraw?.completedAt)}`,
  )
  const withdrawAudit = await db.query.auditLog.findFirst({
    where: and(eq(auditLog.entityId, serviceId), eq(auditLog.action, 'cell_roll.reopened')),
  })
  check('withdrawing is audited too', withdrawAudit !== undefined)

  /* ---- the accountability grid ------------------------------------- */
  await call('completeCellRoll', { serviceId, cellId: cellA.id })

  const openGrid = await callGet('fetchAccountability', { limit: 6 })
  check(
    'an open service is left out of the grid',
    openGrid.ok && !openGrid.value.includes(TEST_DATE),
    openGrid.ok
      ? 'a service whose roll is still open appeared — every Sunday morning would read as a failure'
      : openGrid.error,
  )

  /* Close the roll directly: this suite is about reporting, not closing. */
  await db
    .update(services)
    .set({ rollClosedAt: new Date(), rollClosedBy: adminUserId, rosterSizeAtClose: 3 })
    .where(eq(services.id, serviceId))

  const closedGrid = await callGet('fetchAccountability', { limit: 6 })
  check(
    'a closed service appears in the grid',
    closedGrid.ok && closedGrid.value.includes(TEST_DATE),
    closedGrid.ok ? 'the closed service was missing' : closedGrid.error,
  )
  check(
    'the grid carries the region and both cells',
    closedGrid.ok &&
      closedGrid.value.includes(`${PREFIX}region`) &&
      closedGrid.value.includes(`${PREFIX}cell-a`) &&
      closedGrid.value.includes(`${PREFIX}cell-b`),
    'a cell or the region was missing from the grid',
  )

  /* ---- my leadership ------------------------------------------------ */
  const notALeader = await callGet('fetchMyLeadership', undefined)
  check(
    'somebody who leads nothing gets empty lists, not an error',
    notALeader.ok && notALeader.value.includes('"cells"'),
    notALeader.ok ? 'the payload had no cells key' : notALeader.error,
  )

  await db.update(groups).set({ leaderMemberId: leaderMember.id }).where(eq(groups.id, cellA.id))
  const asCellLeader = await callGet('fetchMyLeadership', undefined)
  check(
    'a cell leader with a login sees their own cell',
    asCellLeader.ok && asCellLeader.value.includes(`${PREFIX}cell-a`),
    asCellLeader.ok ? 'their cell was missing' : asCellLeader.error,
  )

  await db.update(groups).set({ leaderMemberId: leaderMember.id }).where(eq(groups.id, region.id))
  const asRegionLeader = await callGet('fetchMyLeadership', undefined)
  check(
    'a region leader sees their region',
    asRegionLeader.ok && asRegionLeader.value.includes(`${PREFIX}region`),
    asRegionLeader.ok ? 'their region was missing' : asRegionLeader.error,
  )

  await cleanup()
  console.info('\nCleaned up the test region, cells, service and harness account.')

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error('\nFailures:')
    for (const f of failures) console.error(`  - ${f}`)
    process.exitCode = 1
  } else {
    console.info('All cell-roll guard rails hold.')
  }
}

main()
  .catch(async (error: unknown) => {
    console.error('\nCheck failed:', error instanceof Error ? error.message : error)
    await cleanup().catch(() => undefined)
    process.exitCode = 1
  })
  .finally(() => pool.end())
