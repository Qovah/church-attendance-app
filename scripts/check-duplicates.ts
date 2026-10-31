/**
 * Exercises the duplicate-review decisions over real HTTP.
 *
 *   pnpm dev                                  # in another terminal
 *   pnpm tsx scripts/check-duplicates.ts
 *
 * Unlike check-merge.ts this creates its own pair rather than depending on a
 * pending candidate left behind by the spreadsheet import, so it runs on any
 * checkout and never touches a real person's record.
 *
 * It covers the two decisions added alongside the plain merge: merging with
 * field values chosen by hand, and deleting a record permanently. The second
 * is the only destructive action in the app, so most of what is asserted here
 * is about what it refuses to do and what it leaves behind in the audit log.
 */
import 'dotenv/config'
import { and, eq, like } from 'drizzle-orm'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import {
  attendance,
  auditLog,
  members,
  mergeCandidates,
  serviceTypes,
  services,
  user as userTable,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'
import { assignRoleBySlug } from './harness-roles'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'
const ADMIN_PHONE = '+233240000083'
const PREFIX = 'zzcheck-dup'
const TEST_TYPE = 'zzcheck-dup-Service'
const TEST_DATE = '2019-02-10'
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

function serverFnUrl(name: string, file: string): string {
  const id = Buffer.from(
    JSON.stringify({
      file: `/src/lib/server/${file}.ts?tss-serverfn-split`,
      export: `${name}_createServerFn_handler`,
    }),
  )
    .toString('base64url')
    .replace(/=+$/, '')
  return `${BASE}/_serverFn/${id}`
}

type CallResult = { ok: true; value: string } | { ok: false; error: string }

async function call(name: string, data: unknown, file = 'duplicates'): Promise<CallResult> {
  const response = await fetch(serverFnUrl(name, file), {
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

/** A GET server function takes its payload in the query string, not the body. */
async function callGet(name: string, data: unknown, file = 'duplicates'): Promise<CallResult> {
  const payload = encodeURIComponent(JSON.stringify(toJSON({ data })))
  const response = await fetch(`${serverFnUrl(name, file)}?payload=${payload}`, {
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

async function signIn(slug: string) {
  const email = syntheticEmailForPhone(ADMIN_PHONE)
  const ctx = await auth.$context
  let account = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (!account) {
    await ctx.internalAdapter.createUser(
      {
        name: 'ZZ Dup Admin',
        email,
        emailVerified: false,
        role: 'none',
        phoneNumber: ADMIN_PHONE,
        phoneNumberVerified: true,
        banned: false,
      },
      { method: 'admin' },
    )
    account = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  }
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
    .set({ mustChangePassword: false, banned: false })
    .where(eq(userTable.id, account.id))
  await assignRoleBySlug(account.id, slug)

  const signedIn = await fetch(`${BASE}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: ADMIN_PHONE, password: HARNESS_PASSWORD }),
  })
  if (!signedIn.ok) throw new Error(`sign-in failed: ${signedIn.status}`)
  cookie = (signedIn.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('No session cookie.')
  return account.id
}

async function cleanup() {
  const made = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${PREFIX}%`))
  for (const m of made) {
    await db.delete(auditLog).where(eq(auditLog.entityId, m.id))
    await db.delete(mergeCandidates).where(eq(mergeCandidates.memberAId, m.id))
    await db.delete(mergeCandidates).where(eq(mergeCandidates.memberBId, m.id))
    await db.delete(members).where(eq(members.id, m.id))
  }

  const svc = await db
    .select({ id: services.id })
    .from(services)
    .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
    .where(eq(serviceTypes.name, TEST_TYPE))
  for (const s of svc) {
    await db.delete(attendance).where(eq(attendance.serviceId, s.id))
    await db.delete(services).where(eq(services.id, s.id))
  }
  await db.delete(serviceTypes).where(eq(serviceTypes.name, TEST_TYPE))

  const admin = await db.query.user.findFirst({
    where: eq(userTable.email, syntheticEmailForPhone(ADMIN_PHONE)),
  })
  if (admin) {
    await db.delete(auditLog).where(eq(auditLog.actorUserId, admin.id))
    const ctx = await auth.$context
    await ctx.internalAdapter.deleteUser(admin.id)
  }
}

/** A fresh pending pair, returned as ids. */
async function makePair(suffix: string) {
  const [a] = await db
    .insert(members)
    .values({
      displayName: `${PREFIX} ${suffix} CAPS`,
      phoneE164: '+233240000079',
      residentialAddress: 'ODORKOR TSUIMAMI',
      source: 'app',
    })
    .returning({ id: members.id })
  const [b] = await db
    .insert(members)
    .values({
      displayName: `${PREFIX} ${suffix} lower`,
      phoneE164: '+233240000079',
      whatsappE164: '+233240000079',
      source: 'app',
    })
    .returning({ id: members.id })
  if (!a || !b) throw new Error('Could not create the pair.')

  const [candidate] = await db
    .insert(mergeCandidates)
    .values({
      memberAId: a.id,
      memberBId: b.id,
      score: '0.9',
      reasons: ['same phone number'],
      status: 'pending',
    })
    .returning({ id: mergeCandidates.id })
  if (!candidate) throw new Error('Could not create the candidate.')
  return { aId: a.id, bId: b.id, candidateId: candidate.id }
}

async function main() {
  console.info(`Checking duplicate decisions against ${BASE}\n`)
  await cleanup()
  await signIn('admin')

  /* --- merging with values chosen by hand ----------------------------- */
  const pair = await makePair('merge')
  const merged = await call('decideDuplicate', {
    candidateId: pair.candidateId,
    decision: 'merge',
    keepId: pair.aId,
    choices: {
      displayName: `${PREFIX} Merge Fixed`,
      residentialAddress: 'Odorkor Tsuimami',
      whatsappE164: '+233240000078',
    },
  })
  check(
    'a merge accepts field values chosen by the reviewer',
    merged.ok,
    merged.ok ? '' : merged.error,
  )

  const survivor = await db.query.members.findFirst({ where: eq(members.id, pair.aId) })
  check(
    'a chosen value OVERWRITES one the survivor already had',
    survivor?.residentialAddress === 'Odorkor Tsuimami',
    `got ${survivor?.residentialAddress ?? 'null'}`,
  )
  check(
    'a chosen name is applied, not the shouted one',
    survivor?.displayName === `${PREFIX} Merge Fixed`,
    `got ${survivor?.displayName ?? 'null'}`,
  )
  check(
    'a value neither record had can be typed in',
    survivor?.whatsappE164 === '+233240000078',
    `got ${survivor?.whatsappE164 ?? 'null'}`,
  )
  const loser = await db.query.members.findFirst({ where: eq(members.id, pair.bId) })
  check('the other record is tombstoned, not deleted', loser?.mergedIntoId === pair.aId)

  const mergeAudit = await db
    .select({ after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entityId, pair.aId), eq(auditLog.action, 'duplicate.merged')))
  check(
    'the audit row names the fields set by hand',
    JSON.stringify(mergeAudit).includes('editedFields') &&
      JSON.stringify(mergeAudit).includes('residentialAddress'),
    JSON.stringify(mergeAudit).slice(0, 200),
  )

  /* --- permanent deletion --------------------------------------------- */
  const doomed = await makePair('delete')

  const impact = await callGet('fetchDeletionImpact', { memberId: doomed.bId })
  check('the deletion impact can be read first', impact.ok, impact.ok ? '' : impact.error)

  /* Give them attendance, so the destructive part is actually exercised. */
  const [type] = await db
    .insert(serviceTypes)
    .values({ name: TEST_TYPE, cadence: 'weekly' })
    .returning({ id: serviceTypes.id })
  const [service] = await db
    .insert(services)
    .values({
      serviceTypeId: type?.id as string,
      serviceDate: TEST_DATE,
      rollClosedAt: new Date(),
    })
    .returning({ id: services.id })
  await db
    .insert(attendance)
    .values({ serviceId: service?.id as string, memberId: doomed.bId, method: 'group_leader' })

  const impact2 = await callGet('fetchDeletionImpact', { memberId: doomed.bId })
  check(
    'and it reports the closed roll the record is counted in',
    impact2.ok && impact2.value.includes('closedRolls') && impact2.value.includes('1'),
    impact2.ok ? impact2.value.slice(0, 200) : impact2.error,
  )

  const deleted = await call('deleteMemberPermanently', {
    memberId: doomed.bId,
    candidateId: doomed.candidateId,
  })
  check('a record can be deleted permanently', deleted.ok, deleted.ok ? '' : deleted.error)

  const gone = await db.query.members.findFirst({ where: eq(members.id, doomed.bId) })
  check('the row is really gone, not tombstoned', gone === undefined)

  const orphans = await db
    .select({ id: attendance.id })
    .from(attendance)
    .where(eq(attendance.memberId, doomed.bId))
  check('their attendance went with them, as the dialog warns', orphans.length === 0)

  const deleteAudit = await db
    .select({ before: auditLog.before, after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entityId, doomed.bId), eq(auditLog.action, 'member.deleted')))
  check('the deletion was audited', deleteAudit.length === 1, `got ${deleteAudit.length}`)
  check(
    'and the audit row holds the whole record, so it can be re-entered by hand',
    JSON.stringify(deleteAudit).includes(`${PREFIX} delete lower`),
    JSON.stringify(deleteAudit).slice(0, 200),
  )
  check(
    'and records how much attendance was destroyed',
    JSON.stringify(deleteAudit).includes('attendanceRowsRemoved'),
  )

  /* A tombstone holds history for its survivor and must not be deletable. */
  const tombstone = await call('deleteMemberPermanently', { memberId: pair.bId })
  check(
    'a record that was merged away cannot be deleted',
    !tombstone.ok,
    'a tombstone was deleted, orphaning the survivor it carries history for',
  )

  /* --- the capability gate -------------------------------------------- */
  await signIn('secretary')
  const asSecretary = await call('deleteMemberPermanently', { memberId: pair.aId })
  check(
    'a role without members.delete cannot delete permanently',
    !asSecretary.ok,
    'the secretary role deleted a member',
  )
  const stillThere = await db.query.members.findFirst({ where: eq(members.id, pair.aId) })
  check('and the record survived the attempt', stillThere !== undefined)

  await cleanup()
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
    console.info('All duplicate-decision guard rails hold.')
  }
  await pool.end()
}

main().catch(async (error) => {
  console.error(error)
  await cleanup().catch(() => {})
  process.exitCode = 1
  await pool.end()
})
