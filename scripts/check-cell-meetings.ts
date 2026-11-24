/**
 * Exercises cell meetings over real HTTP against the running dev server.
 *
 *   pnpm dev                                   # in another terminal
 *   pnpm tsx scripts/check-cell-meetings.ts
 *
 * For a built workerd server, set CHECK_BUILT=true and BETTER_AUTH_URL.
 *
 * The assertions this suite exists for are the ones about **money**, because
 * they are the ones that fail silently and embarrassingly:
 *
 *  - a role without `cell_meetings.read.offering` must never *receive* the
 *    figure, not merely have it hidden by the UI;
 *  - such a role must not be able to write one either, since a value you
 *    cannot read back is one you cannot check;
 *  - editing a meeting as that role must not wipe a figure it never saw;
 *  - and the amount must never reach the audit log, which has no notion of the
 *    permission and is readable by roles that lack it.
 *
 * It builds its own region, cell, members and users, and deletes all of it on
 * the way out.
 */
import 'dotenv/config'
import { globSync, readFileSync } from 'node:fs'
import { and, eq, inArray, like } from 'drizzle-orm'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import { assignRoleBySlug } from './harness-roles'
import {
  auditLog,
  cellMeetingAttendance,
  cellMeetingVisitors,
  cellMeetings,
  groups,
  members,
  rolePermissions,
  roles,
  user as userTable,
  userRoles,
  verification,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

const ADMIN_PHONE = '+233240000093'
const LIMITED_PHONE = '+233240000092'
const PREFIX = 'zzmeet-'
const LIMITED_ROLE_SLUG = 'zzmeet-no-money'
const MEMBER_NAMES = ['ZZ Meet Check A', 'ZZ Meet Check B', 'ZZ Meet Other Cell']
const OFFERING_PESEWAS = 12_050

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

function serverFnUrl(exportName: string, file = 'cell-meetings'): string {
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

/** Signs in and returns the user id. `roleSlug` null means no role at all. */
async function signIn(phone: string, name: string, roleSlug: string | null) {
  const email = syntheticEmailForPhone(phone)
  const existing = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (!existing) {
    const ctx = await auth.$context
    await ctx.internalAdapter.createUser(
      {
        name,
        email,
        emailVerified: false,
        role: 'user',
        phoneNumber: phone,
        phoneNumberVerified: true,
        banned: false,
      },
      { method: 'admin' },
    )
  }

  const ctx = await auth.$context
  const account = await db.query.user.findFirst({ where: eq(userTable.phoneNumber, phone) })
  if (!account) throw new Error(`Harness account ${phone} missing after creation.`)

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

  if (roleSlug) await assignRoleBySlug(account.id, roleSlug)

  const signedIn = await fetch(`${BASE}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: phone, password: HARNESS_PASSWORD }),
  })
  if (!signedIn.ok) throw new Error(`sign-in failed: ${signedIn.status} ${await signedIn.text()}`)
  cookie = (signedIn.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('No session cookie returned.')
  return account.id
}

async function cleanup() {
  /* Meetings first: attendance and visitors cascade from them. */
  const testCells = await db
    .select({ id: groups.id })
    .from(groups)
    .where(like(groups.name, `${PREFIX}%`))
  if (testCells.length > 0) {
    const cellIds = testCells.map((c) => c.id)
    const meetings = await db
      .select({ id: cellMeetings.id })
      .from(cellMeetings)
      .where(inArray(cellMeetings.cellId, cellIds))
    for (const m of meetings) {
      await db.delete(auditLog).where(eq(auditLog.entityId, m.id))
    }
    await db.delete(cellMeetings).where(inArray(cellMeetings.cellId, cellIds))
  }

  const testPeople = await db
    .select({ id: members.id })
    .from(members)
    .where(inArray(members.displayName, MEMBER_NAMES))
  if (testPeople.length > 0) {
    const ids = testPeople.map((p) => p.id)
    for (const id of ids) {
      await db.update(groups).set({ leaderMemberId: null }).where(eq(groups.leaderMemberId, id))
    }
    await db.delete(auditLog).where(inArray(auditLog.entityId, ids))
    await db.delete(members).where(inArray(members.id, ids))
  }

  /* Cells before the region: `parent_id` is SET NULL, and a leftover cell with
     no region would trip the "cells with no region" health count forever. */
  const region = await db.query.groups.findFirst({
    where: and(eq(groups.type, 'region'), eq(groups.name, `${PREFIX}region`)),
  })
  if (region) {
    const children = await db
      .select({ id: groups.id })
      .from(groups)
      .where(eq(groups.parentId, region.id))
    for (const c of children) {
      await db.delete(auditLog).where(eq(auditLog.entityId, c.id))
      await db.delete(groups).where(eq(groups.id, c.id))
    }
    await db.delete(auditLog).where(eq(auditLog.entityId, region.id))
    await db.delete(groups).where(eq(groups.id, region.id))
  }
  await db.delete(groups).where(like(groups.name, `${PREFIX}%`))

  const role = await db.query.roles.findFirst({ where: eq(roles.slug, LIMITED_ROLE_SLUG) })
  if (role) {
    await db.delete(userRoles).where(eq(userRoles.roleId, role.id))
    await db.delete(rolePermissions).where(eq(rolePermissions.roleId, role.id))
    await db.delete(auditLog).where(eq(auditLog.entityId, role.id))
    await db.delete(roles).where(eq(roles.id, role.id))
  }

  for (const phone of [ADMIN_PHONE, LIMITED_PHONE]) {
    const row = await db.query.user.findFirst({
      where: eq(userTable.email, syntheticEmailForPhone(phone)),
    })
    if (!row) continue
    await db.delete(auditLog).where(eq(auditLog.actorUserId, row.id))
    const ctx = await auth.$context
    await ctx.internalAdapter.deleteUser(row.id)
    await db.delete(verification).where(eq(verification.identifier, phone))
  }
}

async function main() {
  console.info(`Checking cell meetings against ${BASE}\n`)
  await cleanup()

  /* ---- fixtures ---------------------------------------------------- */
  const [region] = await db
    .insert(groups)
    .values({ name: `${PREFIX}region`, type: 'region' })
    .returning({ id: groups.id })
  if (!region) throw new Error('Could not create the test region.')

  const madeCells = await db
    .insert(groups)
    .values([
      { name: `${PREFIX}cell`, type: 'cell' as const, parentId: region.id },
      { name: `${PREFIX}other-cell`, type: 'cell' as const, parentId: region.id },
      { name: `${PREFIX}ministry`, type: 'ministry' as const },
    ])
    .returning({ id: groups.id, name: groups.name })
  const cell = madeCells.find((c) => c.name === `${PREFIX}cell`)
  const otherCell = madeCells.find((c) => c.name === `${PREFIX}other-cell`)
  const ministry = madeCells.find((c) => c.name === `${PREFIX}ministry`)
  if (!cell || !otherCell || !ministry) throw new Error('Could not create the test groups.')

  const people = await db
    .insert(members)
    .values([
      { displayName: MEMBER_NAMES[0]!, primaryCellId: cell.id },
      { displayName: MEMBER_NAMES[1]!, primaryCellId: cell.id },
      { displayName: MEMBER_NAMES[2]!, primaryCellId: otherCell.id },
    ])
    .returning({ id: members.id, name: members.displayName })
  const inCell = people.find((p) => p.name === MEMBER_NAMES[0])
  const alsoInCell = people.find((p) => p.name === MEMBER_NAMES[1])
  const inOtherCell = people.find((p) => p.name === MEMBER_NAMES[2])
  if (!inCell || !alsoInCell || !inOtherCell) throw new Error('Could not create the test members.')

  /* A role that may record meetings but must never see the money. */
  const [limitedRole] = await db
    .insert(roles)
    .values({
      slug: LIMITED_ROLE_SLUG,
      name: 'ZZ Meet Harness (no money)',
      description: 'Harness role: records cell meetings, cannot see the offering.',
    })
    .returning({ id: roles.id })
  if (!limitedRole) throw new Error('Could not create the harness role.')
  await db
    .insert(rolePermissions)
    .values(
      [
        'cell_meetings.read',
        'cell_meetings.create',
        'cell_meetings.update',
        'groups.read',
        'members.read',
      ].map((permission) => ({ roleId: limitedRole.id, permission })),
    )

  /* ---- as an administrator ----------------------------------------- */
  const adminId = await signIn(ADMIN_PHONE, 'ZZ Meet Admin', 'admin')
  console.info('As an administrator:')

  const today = new Date().toISOString().slice(0, 10)

  const future = await call('createCellMeeting', {
    cellId: cell.id,
    meetingDate: '2099-01-01',
    visitorCount: 0,
  })
  check(
    'a meeting in the future is refused',
    !future.ok && /future/i.test(future.error),
    future.ok ? 'it was recorded' : future.error,
  )

  const asMinistry = await call('createCellMeeting', {
    cellId: ministry.id,
    meetingDate: today,
    visitorCount: 0,
  })
  check(
    'a ministry cannot hold a cell meeting',
    !asMinistry.ok && /not a cell/i.test(asMinistry.error),
    asMinistry.ok ? 'it was allowed' : asMinistry.error,
  )

  const asRegion = await call('createCellMeeting', {
    cellId: region.id,
    meetingDate: today,
    visitorCount: 0,
  })
  check(
    'a region cannot hold a cell meeting',
    !asRegion.ok && /not a cell/i.test(asRegion.error),
    asRegion.ok ? 'it was allowed' : asRegion.error,
  )

  const created = await call('createCellMeeting', {
    cellId: cell.id,
    meetingDate: today,
    venue: 'Harness house',
    visitorCount: 3,
    notes: 'harness',
    offeringMinor: OFFERING_PESEWAS,
  })
  check('records a meeting with an offering', created.ok, created.ok ? '' : created.error)

  const meetingRow = await db.query.cellMeetings.findFirst({
    where: and(eq(cellMeetings.cellId, cell.id), eq(cellMeetings.meetingDate, today)),
  })
  if (!meetingRow) throw new Error('The test meeting was not created; cannot continue.')
  const meetingId = meetingRow.id

  check(
    'the offering is stored as integer pesewas',
    meetingRow.offeringMinor === OFFERING_PESEWAS,
    `stored ${String(meetingRow.offeringMinor)}, expected ${OFFERING_PESEWAS}`,
  )
  check('the visitor count is stored', meetingRow.visitorCount === 3)

  const dupe = await call('createCellMeeting', {
    cellId: cell.id,
    meetingDate: today,
    visitorCount: 0,
  })
  check(
    'a second meeting for the same cell on the same day is refused',
    !dupe.ok && /already has a meeting/i.test(dupe.error),
    dupe.ok ? 'a duplicate roll was created' : dupe.error,
  )

  /*
   * The claim in the module comment: the amount never reaches the audit log,
   * which is readable by roles that lack the offering permission.
   */
  const createAudit = await db.query.auditLog.findFirst({
    where: and(eq(auditLog.entityId, meetingId), eq(auditLog.action, 'cell_meeting.created')),
  })
  check('recording a meeting is audited', createAudit !== undefined)
  check(
    'and the audit row does NOT carry the offering amount',
    !JSON.stringify(createAudit?.after ?? {}).includes(String(OFFERING_PESEWAS)) &&
      !JSON.stringify(createAudit?.after ?? {}).includes('120.5'),
    'the amount leaked into the audit log, which roles without the permission can read',
  )
  check(
    'but it does record that a figure was set',
    JSON.stringify(createAudit?.after ?? {}).includes('offeringRecorded'),
    'there is no trace that an offering was entered at all',
  )

  /* ---- marking ------------------------------------------------------ */
  const marked = await call('markCellMeetingAttendance', {
    meetingId,
    memberIds: [inCell.id],
    present: true,
  })
  check('marks a member present', marked.ok, marked.ok ? '' : marked.error)

  const again = await call('markCellMeetingAttendance', {
    meetingId,
    memberIds: [inCell.id],
    present: true,
  })
  check(
    'marking twice counts once',
    again.ok && again.value.includes('1'),
    'the count moved past 1',
  )

  const foreign = await call('markCellMeetingAttendance', {
    meetingId,
    memberIds: [inOtherCell.id],
    present: true,
  })
  check(
    'a member of another cell cannot be marked at this meeting',
    !foreign.ok && /belong to this cell/i.test(foreign.error),
    foreign.ok ? "one cell's record claimed another cell's person" : foreign.error,
  )

  const unmarked = await call('markCellMeetingAttendance', {
    meetingId,
    memberIds: [inCell.id],
    present: false,
  })
  check('unmarks again', unmarked.ok, unmarked.ok ? '' : unmarked.error)
  const afterUnmark = await db
    .select({ memberId: cellMeetingAttendance.memberId })
    .from(cellMeetingAttendance)
    .where(eq(cellMeetingAttendance.meetingId, meetingId))
  check('and the row is gone', afterUnmark.length === 0, `${afterUnmark.length} row(s) left`)

  /* ---- visitors ------------------------------------------------------ */
  const membersBefore = await db.select({ id: members.id }).from(members)
  const visitor = await call('addCellMeetingVisitor', {
    meetingId,
    name: 'ZZ Meet Visitor',
    phone: '0241234567',
  })
  check('names a visitor', visitor.ok, visitor.ok ? '' : visitor.error)
  const membersAfter = await db.select({ id: members.id }).from(members)
  check(
    'a named visitor does NOT become a member record',
    membersBefore.length === membersAfter.length,
    'an unreviewed name landed on the roll, bypassing the duplicate queue',
  )
  const visitorRow = await db.query.cellMeetingVisitors.findFirst({
    where: eq(cellMeetingVisitors.meetingId, meetingId),
  })
  check(
    'the visitor phone is normalised to E.164',
    visitorRow?.phoneE164 === '+233241234567',
    `stored ${String(visitorRow?.phoneE164)}`,
  )

  /* ---- finishing the roll -------------------------------------------- */
  const finished = await call('setCellMeetingComplete', { meetingId, completed: true })
  check(
    'the roll can be finished with nobody marked',
    finished.ok,
    finished.ok
      ? ''
      : `${finished.error} — a meeting where only the leader came is still a real report`,
  )
  const finishedRow = await db.query.cellMeetings.findFirst({
    where: eq(cellMeetings.id, meetingId),
  })
  check('finishing is recorded with who did it', finishedRow?.completedBy === adminId)
  check(
    'and it snapshots the cell size',
    finishedRow?.rosterSizeAtClose === 2,
    `got ${String(finishedRow?.rosterSizeAtClose)}, expected 2`,
  )

  /* ---- as a role that may record but not see money -------------------- */
  await signIn(LIMITED_PHONE, 'ZZ Meet Limited', LIMITED_ROLE_SLUG)
  console.info('\nAs a role without `cell_meetings.read.offering`:')

  const listed = await callGet('fetchCellMeetings', {})
  check('it can list cell meetings', listed.ok, listed.ok ? '' : listed.error)
  check(
    'the offering figure is ABSENT from the payload, not merely hidden',
    listed.ok && !listed.value.includes(String(OFFERING_PESEWAS)),
    'the amount was sent to the browser of a role that may not see it',
  )
  /*
   * Without this, the assertion above is worthless: an empty list contains no
   * offering either. The meeting must be *present* and the figure *missing*,
   * which is redaction rather than the row having vanished.
   *
   * Asserted on the cell name rather than the `canSeeOffering` flag because
   * seroval encodes booleans positionally — `{"t":2,"s":3}` — so there is no
   * substring in the wire format to match a named flag against.
   */
  check(
    'while the meeting itself is still listed, so this is redaction not an empty list',
    listed.ok && listed.value.includes(`${PREFIX}cell`),
    listed.ok ? 'the meeting was missing entirely' : listed.error,
  )

  const detail = await callGet('fetchCellMeeting', { meetingId })
  check(
    'the detail view withholds it too',
    detail.ok && !detail.value.includes(String(OFFERING_PESEWAS)),
    'the amount leaked through the detail endpoint',
  )

  const writeMoney = await call('createCellMeeting', {
    cellId: otherCell.id,
    meetingDate: today,
    visitorCount: 0,
    offeringMinor: 5000,
  })
  check(
    'it cannot record an offering either',
    !writeMoney.ok && /permission/i.test(writeMoney.error),
    writeMoney.ok ? 'it wrote a figure it cannot read back' : writeMoney.error,
  )

  /*
   * The subtle one. This role receives `offeringMinor: null`, so a plain edit
   * would send null back — and must not be taken as "clear the offering".
   */
  const edited = await call('updateCellMeeting', {
    meetingId,
    meetingDate: today,
    venue: 'Edited by limited role',
    visitorCount: 4,
    offeringMinor: null,
  })
  check('it can edit the rest of the meeting', edited.ok, edited.ok ? '' : edited.error)
  const afterEdit = await db.query.cellMeetings.findFirst({
    where: eq(cellMeetings.id, meetingId),
  })
  check(
    'and editing does NOT wipe the offering it never saw',
    afterEdit?.offeringMinor === OFFERING_PESEWAS,
    `offering is now ${String(afterEdit?.offeringMinor)}, was ${OFFERING_PESEWAS}`,
  )
  check('while the edit itself applied', afterEdit?.visitorCount === 4)

  /* ---- back as an administrator, to confirm it is still there --------- */
  await signIn(ADMIN_PHONE, 'ZZ Meet Admin', 'admin')
  console.info('\nBack as an administrator:')

  const adminList = await callGet('fetchCellMeetings', {})
  check(
    'a permitted role still receives the offering',
    adminList.ok && adminList.value.includes(String(OFFERING_PESEWAS)),
    'the figure went missing for everybody, which is not redaction but data loss',
  )

  const reopened = await call('setCellMeetingComplete', { meetingId, completed: false })
  check(
    'an administrator can reopen a finished roll',
    reopened.ok,
    reopened.ok ? '' : reopened.error,
  )

  const removed = await call('deleteCellMeeting', { meetingId })
  check('deletes a meeting', removed.ok, removed.ok ? '' : removed.error)
  const visitorsLeft = await db
    .select({ id: cellMeetingVisitors.id })
    .from(cellMeetingVisitors)
    .where(eq(cellMeetingVisitors.meetingId, meetingId))
  check(
    'and its visitors go with it',
    visitorsLeft.length === 0,
    `${visitorsLeft.length} visitor row(s) survived`,
  )

  await cleanup()
  console.info('\nCleaned up the test region, cell, members, role and users.')

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error('\nFailures:')
    for (const f of failures) console.error(`  - ${f}`)
    process.exitCode = 1
  } else {
    console.info('All cell-meeting guard rails hold.')
  }
}

main()
  .catch(async (error: unknown) => {
    console.error('\nCheck failed:', error instanceof Error ? error.message : error)
    await cleanup().catch(() => undefined)
    process.exitCode = 1
  })
  .finally(() => pool.end())
