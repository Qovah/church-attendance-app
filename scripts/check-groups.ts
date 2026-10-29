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
import { and, eq, like } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { auditLog, groups, members, user as userTable, verification } from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

/** Phone and names chosen so the cleanup query cannot match anything real. */
const TEST_PHONE = '+233240000098'
const PREFIX = 'zzcheck-'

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
      file: '/src/lib/server/groups.ts?tss-serverfn-split',
      export: `${exportName}_createServerFn_handler`,
    }),
  )
    .toString('base64url')
    .replace(/=+$/, '')
  return `${BASE}/_serverFn/${id}`
}

type CallResult = { ok: true; value: unknown } | { ok: false; error: string }

/**
 * Server functions speak seroval, not plain JSON — posting raw JSON gets you a
 * `SerovalDeserializationError` that looks like an application bug and is not.
 */
async function call(exportName: string, data: unknown): Promise<CallResult> {
  const response = await fetch(serverFnUrl(exportName), {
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

  await db.delete(verification).where(eq(verification.identifier, TEST_PHONE))

  const sent = await fetch(`${BASE}/api/auth/phone-number/send-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: TEST_PHONE }),
  })
  if (!sent.ok) throw new Error(`send-otp failed: ${sent.status} ${await sent.text()}`)

  const row = await db.query.verification.findFirst({
    where: eq(verification.identifier, TEST_PHONE),
  })
  if (!row) throw new Error('No OTP was stored — is SMS_DRY_RUN=true?')
  const code = row.value.split(':')[0]

  const verified = await fetch(`${BASE}/api/auth/phone-number/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: TEST_PHONE, code }),
  })
  if (!verified.ok) throw new Error(`verify failed: ${verified.status} ${await verified.text()}`)

  const raw = verified.headers.getSetCookie?.() ?? []
  cookie = raw.map((c) => c.split(';')[0]).join('; ')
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
    (await call('updateGroup', { id: cellId, name: renamed, leaderUserId: null, description: 'x' }))
      .ok,
  )
  check('rename persisted', (await groupIdByName(renamed)) === cellId)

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
      leaderUserId: null,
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
