/**
 * Exercises the group server functions over real HTTP, against the running dev
 * server, as a signed-in administrator.
 *
 *   pnpm dev                                   # in another terminal
 *   pnpm tsx scripts/check-groups.ts
 *
 * Why over HTTP rather than calling the handlers directly: the guard rails that
 * matter here (capability checks, the refusal to strand members) live in
 * middleware and handler bodies that only exist inside a request. Calling the
 * exported functions in-process would skip exactly the layer under test.
 *
 * It signs in by reading the OTP straight out of the `verification` table,
 * which works because local dev runs with SMS_DRY_RUN=true. It creates its own
 * throwaway admin, and deletes everything it made on the way out.
 */
import 'dotenv/config'
import { toJSON } from 'seroval'
import { and, count as countFn, desc, eq, isNull, like, ne } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { assignRoleBySlug } from './harness-roles'
import {
  auditLog,
  groupMembers,
  groups,
  members,
  user as userTable,
  verification,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

/** Phone and names chosen so the cleanup query cannot match anything real. */
const TEST_PHONE = '+233240000098'
const PREFIX = 'zzcheck-'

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

function serverFnUrl(exportName: string, file = 'groups'): string {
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

/**
 * Server functions speak seroval, not plain JSON — posting raw JSON gets you a
 * `SerovalDeserializationError` that looks like an application bug and is not.
 */
async function call(exportName: string, data: unknown, file = 'groups'): Promise<CallResult> {
  const response = await fetch(serverFnUrl(exportName, file), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // CSRF middleware is scoped to server functions and checks this.
      Origin: BASE,
      Cookie: cookie,
    },
    body: JSON.stringify(toJSON({ data })),
  })

  const text = await response.text()
  if (/"\$TSR\/Error"|\bError\b/.test(text) && !response.ok) {
    return { ok: false, error: extractMessage(text) }
  }
  // A thrown Error still comes back 200 with an error payload.
  if (text.includes('$TSR/Error')) return { ok: false, error: extractMessage(text) }
  return { ok: true, value: text }
}

/**
 * `fetchGroups` is a GET server function, and a GET one answers
 * `expected GET method. Got POST` (README "Things that will bite you" #12).
 * The payload rides in a query param, not the body.
 */
async function callGet(exportName: string, data: unknown, file = 'groups'): Promise<CallResult> {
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

function extractMessage(payload: string): string {
  const match = /"message":\{[^}]*?"s":"((?:[^"\\]|\\.)*)"/.exec(payload)
  return match?.[1] ? JSON.parse(`"${match[1]}"`) : payload.slice(0, 200)
}

async function signIn() {
  const email = syntheticEmailForPhone(TEST_PHONE)
  const existing = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (!existing) {
    const ctx = await auth.$context
    await ctx.internalAdapter.createUser(
      {
        name: 'ZZ Check Harness',
        email,
        emailVerified: false,
        role: 'admin',
        phoneNumber: TEST_PHONE,
        phoneNumberVerified: true,
        banned: false,
      },
      { method: 'admin' },
    )
  } else if (existing.banned || existing.role !== 'admin') {
    await db
      .update(userTable)
      .set({ banned: false, role: 'admin' })
      .where(eq(userTable.id, existing.id))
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
    where: eq(userTable.phoneNumber, TEST_PHONE),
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
    body: JSON.stringify({ phoneNumber: TEST_PHONE, password: HARNESS_PASSWORD }),
  })
  if (!signedIn.ok) throw new Error(`sign-in failed: ${signedIn.status} ${await signedIn.text()}`)

  cookie = (signedIn.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('No session cookie returned.')
}

async function cleanup() {
  const made = await db
    .select({ id: groups.id })
    .from(groups)
    .where(like(groups.name, `${PREFIX}%`))

  for (const g of made) {
    await db.delete(auditLog).where(eq(auditLog.entityId, g.id))
    await db.delete(groups).where(eq(groups.id, g.id))
  }

  const harness = await db.query.user.findFirst({
    where: eq(userTable.email, syntheticEmailForPhone(TEST_PHONE)),
  })
  if (harness) {
    const ctx = await auth.$context
    await ctx.internalAdapter.deleteUserSessions(harness.id)
    await db.delete(auditLog).where(eq(auditLog.actorUserId, harness.id))
    await db.delete(userTable).where(eq(userTable.id, harness.id))
  }
  await db.delete(verification).where(eq(verification.identifier, TEST_PHONE))
  return made.length
}

async function groupIdByName(name: string): Promise<string | null> {
  const row = await db.query.groups.findFirst({ where: eq(groups.name, name) })
  return row?.id ?? null
}

async function main() {
  console.info(`Checking group server functions against ${BASE}\n`)

  // Start clean in case a previous run died midway.
  await cleanup()
  await signIn()
  console.info('Signed in as a throwaway administrator.\n')

  const cellName = `${PREFIX}cell-a`
  const otherCellName = `${PREFIX}cell-b`
  const ministryName = `${PREFIX}choir`

  // --- create ------------------------------------------------------------
  check('creates a cell', (await call('createGroup', { name: cellName, type: 'cell' })).ok)
  check(
    'creates a second cell',
    (await call('createGroup', { name: otherCellName, type: 'cell' })).ok,
  )
  check(
    'creates a ministry',
    (await call('createGroup', { name: ministryName, type: 'ministry' })).ok,
  )

  const dupe = await call('createGroup', { name: cellName, type: 'cell' })
  check(
    'refuses a duplicate name within the same type',
    !dupe.ok && /already a cell called/i.test(dupe.error),
    dupe.ok ? 'it was allowed' : dupe.error,
  )

  const sameNameOtherType = await call('createGroup', { name: cellName, type: 'ministry' })
  check(
    'allows the same name for a different type',
    sameNameOtherType.ok,
    sameNameOtherType.ok ? '' : sameNameOtherType.error,
  )

  const cellId = await groupIdByName(cellName)
  const otherCellId = await groupIdByName(otherCellName)
  if (!cellId || !otherCellId) throw new Error('Test cells were not created; cannot continue.')

  // --- update ------------------------------------------------------------
  const renamed = `${PREFIX}cell-a-renamed`
  check(
    'renames a cell',
    (
      await call('updateGroup', {
        id: cellId,
        name: renamed,
        leaderMemberId: null,
        description: 'x',
      })
    ).ok,
  )
  check('rename persisted', (await groupIdByName(renamed)) === cellId)

  /*
   * --- a leader is a MEMBER, not a user (DECISIONS.md §2) ----------------
   *
   * The point of the change: any of the ~910 members can lead a cell, not just
   * the handful who happen to have logins. So the positive case is "an
   * ordinary member with no account can be made leader", and the negative case
   * is "a user id is not accepted in that field".
   */
  const [candidate] = await db
    .select({ id: members.id, name: members.displayName })
    .from(members)
    .where(and(isNull(members.mergedIntoId), isNull(members.userId)))
    .limit(1)
  if (!candidate) throw new Error('No member without a login to test leadership with.')

  const named = await call('updateGroup', {
    id: cellId,
    name: renamed,
    leaderMemberId: candidate.id,
    description: 'x',
  })
  check('a member with no login can be made a cell leader', named.ok, named.ok ? '' : named.error)

  const led = await db.query.groups.findFirst({ where: eq(groups.id, cellId) })
  check(
    'the leader is stored as a member id',
    led?.leaderMemberId === candidate.id,
    `stored ${led?.leaderMemberId ?? 'null'}, expected ${candidate.id}`,
  )

  const listed = await callGet('fetchGroups', undefined)
  check(
    "the named member is shown as the cell's leader",
    listed.ok && listed.value.includes(candidate.name),
    listed.ok ? 'the leader name was not in the payload' : listed.error,
  )
  /*
   * The picker must offer the whole roster. Two options would mean it is still
   * listing users; this roster has ~910 members, so anything under 100 says
   * the query went back to `user`.
   */
  const optionCount = await db
    .select({ value: countFn() })
    .from(members)
    .where(and(isNull(members.mergedIntoId), ne(members.status, 'deceased')))
  const expectedOptions = Number(optionCount[0]?.value ?? 0)
  const sampled = await db
    .select({ name: members.displayName })
    .from(members)
    .where(and(isNull(members.mergedIntoId), ne(members.status, 'deceased')))
    .orderBy(desc(members.displayName))
    .limit(1)
  check(
    `the leader picker offers members, not just the users with logins (${expectedOptions} on the roll)`,
    expectedOptions > 100 && listed.ok && listed.value.includes(sampled[0]?.name ?? '\u0000'),
    'the last member alphabetically was missing from leaderOptions',
  )

  /*
   * A Better Auth user id is a nanoid, not a uuid, so this is both the "wrong
   * table" case and the "malformed id" case at once. It must be refused rather
   * than written.
   */
  const asUser = await call('updateGroup', {
    id: cellId,
    name: renamed,
    leaderMemberId: 'ZrLg2B3eqXJl84Sgf8g7Uo1wwObJQzyF',
    description: 'x',
  })
  check(
    'refuses a user id in the leader field',
    !asUser.ok,
    asUser.ok ? 'a user id was accepted as a member leader' : '',
  )

  // Put it back to nobody, so the rest of the guard-rail tests start clean.
  await call('updateGroup', {
    id: cellId,
    name: renamed,
    leaderMemberId: null,
    description: 'x',
  })

  // --- the guard rails ---------------------------------------------------
  const bucket = await db.query.groups.findFirst({
    where: eq(groups.isUnassignedBucket, true),
  })
  if (bucket) {
    const archiveBucket = await call('setGroupActive', { id: bucket.id, isActive: false })
    check(
      'refuses to archive the Unassigned bucket',
      !archiveBucket.ok && /cannot be archived/i.test(archiveBucket.error),
      archiveBucket.ok ? 'it was allowed' : archiveBucket.error,
    )

    const deleteBucket = await call('deleteGroup', { id: bucket.id })
    check(
      'refuses to delete the Unassigned bucket',
      !deleteBucket.ok && /cannot be deleted/i.test(deleteBucket.error),
      deleteBucket.ok ? 'it was allowed' : deleteBucket.error,
    )

    const renameBucket = await call('updateGroup', {
      id: bucket.id,
      name: `${PREFIX}renamed-bucket`,
      leaderMemberId: null,
      description: null,
    })
    check(
      'refuses to rename the Unassigned bucket',
      !renameBucket.ok && /cannot be renamed/i.test(renameBucket.error),
      renameBucket.ok ? 'it was allowed' : renameBucket.error,
    )
  }

  /*
   * The important one. Park a real member in the test cell, then confirm the
   * cell can be neither deleted nor archived while they are in it — because
   * the FK is ON DELETE SET NULL, so a cascade would leave that member with
   * nobody responsible for marking them, reading as absent forever.
   */
  const victim = await db.query.members.findFirst({
    where: and(eq(members.status, 'active')),
    columns: { id: true, primaryCellId: true },
  })
  if (!victim) throw new Error('No member to test reassignment with.')
  const originalCell = victim.primaryCellId

  await db.update(members).set({ primaryCellId: cellId }).where(eq(members.id, victim.id))

  const deleteOccupied = await call('deleteGroup', { id: cellId })
  check(
    'refuses to delete a cell that still has members',
    !deleteOccupied.ok && /still has 1 member/i.test(deleteOccupied.error),
    deleteOccupied.ok ? 'it was allowed' : deleteOccupied.error,
  )

  const archiveOccupied = await call('setGroupActive', { id: cellId, isActive: false })
  check(
    'refuses to archive a cell that still has members',
    !archiveOccupied.ok && /still has 1 member/i.test(archiveOccupied.error),
    archiveOccupied.ok ? 'it was allowed' : archiveOccupied.error,
  )

  // --- reassign ----------------------------------------------------------
  const selfMove = await call('reassignCellMembers', {
    fromGroupId: cellId,
    toGroupId: cellId,
  })
  check(
    'refuses to move a cell into itself',
    !selfMove.ok && /different cell/i.test(selfMove.error),
    selfMove.ok ? 'it was allowed' : selfMove.error,
  )

  const ministryId = await groupIdByName(ministryName)
  if (ministryId) {
    const toMinistry = await call('reassignCellMembers', {
      fromGroupId: cellId,
      toGroupId: ministryId,
    })
    check(
      'refuses to move members into a ministry',
      !toMinistry.ok && /not a cell/i.test(toMinistry.error),
      toMinistry.ok ? 'it was allowed' : toMinistry.error,
    )
  }

  const moved = await call('reassignCellMembers', {
    fromGroupId: cellId,
    toGroupId: otherCellId,
  })
  check('moves members to another cell', moved.ok, moved.ok ? '' : moved.error)

  const after = await db.query.members.findFirst({
    where: eq(members.id, victim.id),
    columns: { primaryCellId: true },
  })
  check('the member actually moved', after?.primaryCellId === otherCellId)

  // --- now that it is empty ----------------------------------------------
  check(
    'archives an empty cell',
    (await call('setGroupActive', { id: cellId, isActive: false })).ok,
  )
  check(
    'restores an archived cell',
    (await call('setGroupActive', { id: cellId, isActive: true })).ok,
  )
  check('deletes an empty cell', (await call('deleteGroup', { id: cellId })).ok)
  check('the cell is gone', (await groupIdByName(renamed)) === null)

  // Put the borrowed member back exactly where they were.
  await db.update(members).set({ primaryCellId: originalCell }).where(eq(members.id, victim.id))
  const restored = await db.query.members.findFirst({
    where: eq(members.id, victim.id),
    columns: { primaryCellId: true },
  })
  check('the borrowed member was put back', restored?.primaryCellId === originalCell)

  /* ---- member ministry assignment ---- */
  console.info('\nMinistry assignment on a member:')

  const ministryA = await call('createGroup', {
    name: `${PREFIX}Choir`,
    type: 'ministry',
    leaderMemberId: null,
    description: null,
  })
  const ministryB = await call('createGroup', {
    name: `${PREFIX}Ushers`,
    type: 'ministry',
    leaderMemberId: null,
    description: null,
  })
  check('two test ministries were created', ministryA.ok && ministryB.ok)

  const mA = await db.query.groups.findFirst({ where: eq(groups.name, `${PREFIX}Choir`) })
  const mB = await db.query.groups.findFirst({ where: eq(groups.name, `${PREFIX}Ushers`) })
  /*
   * A CELL used as the clobber subject. `group_members` carries cell rows too
   * (a leader or assistant is recorded there), so this is the realistic case:
   * editing someone's ministries must not detach them from a cell they help
   * lead.
   */
  const cellGroup = await call('createGroup', {
    name: `${PREFIX}ClobberCell`,
    type: 'cell',
    leaderMemberId: null,
    description: null,
  })
  check('a non-ministry group was created for the clobber test', cellGroup.ok)
  const dept = await db.query.groups.findFirst({
    where: eq(groups.name, `${PREFIX}ClobberCell`),
  })

  const [subject] = await db
    .select({ id: members.id, name: members.displayName })
    .from(members)
    .where(isNull(members.mergedIntoId))
    .limit(1)

  if (mA && mB && dept && subject) {
    /* A cell membership row that the ministry field does NOT govern. */
    await db
      .insert(groupMembers)
      .values({ groupId: dept.id, memberId: subject.id, role: 'member' })
      .onConflictDoNothing()

    const base = {
      id: subject.id,
      displayName: subject.name,
      gender: null,
      maritalStatus: null,
      membershipStage: 'member',
      status: 'active',
      birthMonth: null,
      birthDay: null,
      birthYear: null,
      cellId: null,
      phone: null,
      email: null,
      residentialAddress: null,
      notes: null,
    }

    const assigned = await call('updateMember', { ...base, ministryIds: [mA.id, mB.id] }, 'members')
    check(
      'a member can be put in two ministries at once',
      assigned.ok,
      assigned.ok ? '' : assigned.error,
    )

    const after = await db
      .select({ groupId: groupMembers.groupId })
      .from(groupMembers)
      .where(eq(groupMembers.memberId, subject.id))
    const ids = new Set(after.map((a) => a.groupId))
    check('both ministries were written', ids.has(mA.id) && ids.has(mB.id))

    /* The guard that matters: editing a member must not wipe other group types. */
    const dropped = await call('updateMember', { ...base, ministryIds: [mA.id] }, 'members')
    check('a ministry can be removed', dropped.ok, dropped.ok ? '' : dropped.error)
    const after2 = await db
      .select({ groupId: groupMembers.groupId })
      .from(groupMembers)
      .where(eq(groupMembers.memberId, subject.id))
    const ids2 = new Set(after2.map((a) => a.groupId))
    check('the removed ministry is gone', !ids2.has(mB.id))
    check('the kept ministry survives', ids2.has(mA.id))
    check(
      'a CELL membership row is NOT clobbered by editing ministries',
      ids2.has(dept.id),
      'editing a member wiped a group membership the form does not govern',
    )

    /* A cell id smuggled into ministryIds must be ignored, not stored. */
    const unassignedCell = await db.query.groups.findFirst({
      where: eq(groups.isUnassignedBucket, true),
    })
    if (unassignedCell) {
      await call('updateMember', { ...base, ministryIds: [unassignedCell.id] }, 'members')
      const after3 = await db
        .select({ groupId: groupMembers.groupId })
        .from(groupMembers)
        .where(eq(groupMembers.memberId, subject.id))
      check(
        'a CELL id passed as a ministry is rejected, not stored',
        !after3.some((a) => a.groupId === unassignedCell.id),
        'a cell was written into group_members via the ministry field',
      )
    }

    /*
     * The birthday. A day and a month are one fact; the year is a separate,
     * optional one. Enforced server-side because the form is not the only
     * caller — every server function is a publicly POST-able endpoint.
     */
    const noYear = await call(
      'updateMember',
      { ...base, ministryIds: [], birthMonth: 3, birthDay: 14, birthYear: null },
      'members',
    )
    check('a birthday saves without a year', noYear.ok, noYear.ok ? '' : noYear.error)
    const bdayRow = await db.query.members.findFirst({ where: eq(members.id, subject.id) })
    check(
      'and the day and month are both stored',
      bdayRow?.birthMonth === 3 && bdayRow?.birthDay === 14 && bdayRow?.birthYear === null,
      `got ${String(bdayRow?.birthDay)}/${String(bdayRow?.birthMonth)}/${String(bdayRow?.birthYear)}`,
    )

    /*
     * A year inside the allowed range must be accepted.
     *
     * The bound used to be `.max(new Date().getUTCFullYear())`, evaluated when
     * the module loaded. On Workers that is before any I/O, so the clock reads
     * the Unix epoch and the bound became 1970 — every modern birth year was
     * refused in production while Node development saw nothing wrong. Run this
     * suite against `pnpm start` as well as `pnpm dev` for it to mean anything.
     */
    const thisYear = new Date().getUTCFullYear()
    const withYear = await call(
      'updateMember',
      { ...base, ministryIds: [], birthMonth: 3, birthDay: 14, birthYear: thisYear - 25 },
      'members',
    )
    check(
      'a birth year in living memory is accepted',
      withYear.ok,
      withYear.ok ? '' : withYear.error,
    )
    const yearRow = await db.query.members.findFirst({ where: eq(members.id, subject.id) })
    check(
      'and it is stored as given',
      yearRow?.birthYear === thisYear - 25,
      `got ${String(yearRow?.birthYear)}`,
    )

    const nextYear = await call(
      'updateMember',
      { ...base, ministryIds: [], birthMonth: 3, birthDay: 14, birthYear: thisYear + 1 },
      'members',
    )
    check('a birth year in the future is refused', !nextYear.ok, 'a future year was stored')

    const dayOnly = await call(
      'updateMember',
      { ...base, ministryIds: [], birthMonth: null, birthDay: 14, birthYear: null },
      'members',
    )
    check('a day with no month is refused', !dayOnly.ok, 'a day was stored with no month')

    const impossible = await call(
      'updateMember',
      { ...base, ministryIds: [], birthMonth: 2, birthDay: 31, birthYear: null },
      'members',
    )
    check('31 February is refused', !impossible.ok, 'a birthday that never arrives was stored')

    const leap = await call(
      'updateMember',
      { ...base, ministryIds: [], birthMonth: 2, birthDay: 29, birthYear: null },
      'members',
    )
    check('29 February is accepted', leap.ok, leap.ok ? '' : leap.error)

    /* The legacy shape: ~994 imported members have a month and no day. */
    const monthOnly = await call(
      'updateMember',
      { ...base, ministryIds: [], birthMonth: 7, birthDay: null, birthYear: null },
      'members',
    )
    check(
      'a month with no day still saves, so imported members stay editable',
      monthOnly.ok,
      monthOnly.ok ? '' : monthOnly.error,
    )

    /*
     * The employment branch. The form hides what does not apply, but every
     * server function is a publicly POST-able endpoint, so the clearing has
     * to happen server-side — otherwise a record says "student" while
     * carrying a job title nothing displays and nothing corrects.
     */
    const asOther = await call(
      'updateMember',
      { ...base, ministryIds: [], employmentStatus: 'other', otherStatus: 'Retired' },
      'members',
    )
    check('"Other" can carry what it actually is', asOther.ok, asOther.ok ? '' : asOther.error)
    const otherRow = await db.query.members.findFirst({ where: eq(members.id, subject.id) })
    check(
      'and that text is stored',
      otherRow?.otherStatus === 'Retired',
      `got ${String(otherRow?.otherStatus)}`,
    )

    const asStudent = await call(
      'updateMember',
      { ...base, ministryIds: [], employmentStatus: 'student', otherStatus: 'Retired' },
      'members',
    )
    check('the status can be changed away from Other', asStudent.ok)
    const studentRow = await db.query.members.findFirst({ where: eq(members.id, subject.id) })
    check(
      'and the Other text is cleared, not left stranded on a student',
      studentRow?.otherStatus === null,
      `got ${String(studentRow?.otherStatus)}`,
    )

    /*
     * No explicit cleanup of the subject's rows: deleting every
     * `group_members` row for this member would wipe real memberships the
     * moment the church starts using ministries. Dropping the test GROUPS in
     * cleanup() cascades to exactly the rows this test created, and nothing
     * else.
     */
  }

  const removed = await cleanup()
  console.info(`\nCleaned up ${removed} test group(s) and the harness account.`)

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error('\nFailures:')
    for (const f of failures) console.error(`  - ${f}`)
    process.exitCode = 1
  } else {
    console.info('All group guard rails hold.')
  }
}

main()
  .catch(async (error: unknown) => {
    console.error('\nCheck failed:', error instanceof Error ? error.message : error)
    await cleanup().catch(() => undefined)
    process.exitCode = 1
  })
  .finally(() => pool.end())
