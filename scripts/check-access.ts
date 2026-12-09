/**
 * Exercises granting a member app access, and how their first password is
 * delivered, over real HTTP against the running dev server.
 *
 *   pnpm dev                              # in another terminal
 *   pnpm tsx scripts/check-access.ts
 *
 * Same approach and the same reason as check-attendance.ts: the things worth
 * testing here — the capability gate, the channel resolution, and the promise
 * that a password never reaches the audit log — live in middleware and handler
 * bodies that only exist inside a request.
 *
 * It creates its own throwaway member and its own admin, and deletes both on
 * the way out. It never grants access to a real member, and it never flips a
 * provider out of dry-run, so nothing is ever texted or emailed.
 */
import 'dotenv/config'
import { eq, like } from 'drizzle-orm'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import { assignRoleBySlug } from './harness-roles'
import { withPrerequisites } from '../src/lib/permission-catalog'
import {
  appSettings,
  auditLog,
  members,
  rolePermissions,
  roles,
  user as userTable,
  userRoles,
  verification,
} from '../src/db/schema'
import { auth, mayDisableRateLimit, syntheticEmailForPhone } from '../src/lib/auth'
import { DELIVERY_DEFAULT, DELIVERY_SETTING_KEY } from '../src/lib/delivery'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

const ADMIN_PHONE = '+233240000089'
/* Prefixed so cleanup can find them and nothing real can match. */
const MEMBER_PREFIX = 'zzcheck-access'
const MEMBER_PHONE = '+233240000088'
const MEMBER_EMAIL = 'zzcheck-access@example.invalid'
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

function serverFnUrl(exportName: string, file = 'users'): string {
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

async function call(exportName: string, data: unknown, file = 'users'): Promise<CallResult> {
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

async function callGet(exportName: string, data: unknown, file = 'users'): Promise<CallResult> {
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
  /* The logins the grant created, found through the members that own them. */
  const made = await db
    .select({ id: members.id, userId: members.userId })
    .from(members)
    .where(like(members.displayName, `${MEMBER_PREFIX}%`))

  const ctx = await auth.$context
  for (const m of made) {
    if (m.userId) {
      await db.delete(auditLog).where(eq(auditLog.entityId, m.userId))
      await ctx.internalAdapter.deleteUser(m.userId)
    }
    await db.delete(auditLog).where(eq(auditLog.entityId, m.id))
    await db.delete(members).where(eq(members.id, m.id))
  }

  const admin = await db.query.user.findFirst({
    where: eq(userTable.email, syntheticEmailForPhone(ADMIN_PHONE)),
  })
  if (admin) {
    await db.delete(auditLog).where(eq(auditLog.actorUserId, admin.id))
    await ctx.internalAdapter.deleteUser(admin.id)
    await db.delete(verification).where(eq(verification.identifier, ADMIN_PHONE))
  }
}

/**
 * The local-only escape hatch for sign-in rate limiting must stay local-only.
 *
 * `AUTH_DISABLE_RATE_LIMIT` turns off brute-force protection on an app whose
 * users sign in with a phone number and a password, so the guard that keeps
 * it off deployed environments is a security control, not a convenience.
 * Pure, so it costs nothing and runs without a server.
 */
function checkRateLimitEscapeHatch() {
  console.info('The rate-limit escape hatch is local-only')

  const cases: [label: string, flag: string | undefined, url: string, allowed: boolean][] = [
    ['the flag unset leaves it on', undefined, 'http://localhost:3000', false],
    ['the flag on localhost turns it off', 'true', 'http://localhost:3000', true],
    ['…on any local port', 'true', 'http://localhost:3007', true],
    ['…and on 127.0.0.1', 'true', 'http://127.0.0.1:3000', true],
    ['PRODUCTION ignores it', 'true', 'https://ghlc-attendance.qovah.workers.dev', false],
    ['STAGING ignores it', 'true', 'https://ghlc-attendance-staging.qovah.workers.dev', false],
    /* Previews set BETTER_AUTH_URL="" and infer the origin per request. */
    ['a PREVIEW ignores it', 'true', '', false],
    /* The two ways a sloppy substring test would be fooled. */
    ['a lookalike host cannot claim it', 'true', 'https://localhost.evil.com', false],
    ['nor can localhost in a path', 'true', 'https://evil.com/localhost', false],
  ]

  for (const [label, flag, url, allowed] of cases) {
    check(label, mayDisableRateLimit(flag, url) === allowed, `url=${url || '(empty)'}`)
  }
}

async function main() {
  console.info(`Checking app-access granting against ${BASE}\n`)
  checkRateLimitEscapeHatch()
  await cleanup()

  /* Remember the real setting so the harness can put it back. */
  const settingBefore = await db.query.appSettings.findFirst({
    where: eq(appSettings.key, DELIVERY_SETTING_KEY),
  })

  await signIn(ADMIN_PHONE, 'admin', 'ZZ Check Access Admin')

  /* --- the setting round-trips, and is audited ------------------------- */
  const initial = await callGet('fetchDeliverySetting', undefined)
  check(
    'the delivery setting can be read',
    initial.ok && initial.value.includes(DELIVERY_DEFAULT),
    initial.ok ? initial.value.slice(0, 120) : initial.error,
  )
  /*
   * Asserted through the human-readable reason rather than the boolean: the
   * payload is seroval-encoded, where `false` is a token rather than the
   * string "false", and an assertion that greps for "false" passes or fails
   * for reasons unrelated to the thing under test.
   */
  check(
    'and it reports WHY SMS is unavailable in dry run',
    initial.ok && initial.value.includes('SMS_DRY_RUN=true'),
    initial.ok ? initial.value.slice(0, 200) : initial.error,
  )

  const setEmail = await call('setDeliverySetting', { channel: 'email' })
  check('the default can be changed', setEmail.ok, setEmail.ok ? '' : setEmail.error)
  const stored = await db.query.appSettings.findFirst({
    where: eq(appSettings.key, DELIVERY_SETTING_KEY),
  })
  check('the new default was persisted', stored?.value === 'email', `got ${String(stored?.value)}`)
  const settingAudit = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(eq(auditLog.entityId, DELIVERY_SETTING_KEY))
  check('changing it was audited', settingAudit.length > 0, `got ${settingAudit.length}`)

  const badChannel = await call('setDeliverySetting', { channel: 'carrier-pigeon' })
  check('an unknown channel is refused', !badChannel.ok)

  /* --- granting access ------------------------------------------------- */
  const [memberWithBoth] = await db
    .insert(members)
    .values({
      displayName: `${MEMBER_PREFIX} Both`,
      phoneE164: MEMBER_PHONE,
      email: MEMBER_EMAIL,
      source: 'app',
    })
    .returning({ id: members.id })
  const [memberWithNeither] = await db
    .insert(members)
    .values({ displayName: `${MEMBER_PREFIX} Neither`, source: 'app' })
    .returning({ id: members.id })
  if (!memberWithBoth || !memberWithNeither) throw new Error('Could not create test members.')

  /*
   * The picker behind the "From the roll" tab. It decides what an
   * administrator is even offered, so getting it wrong is how somebody ends up
   * granting a second login to a member who already has one.
   */
  const grantable = await callGet('fetchGrantableMembers', undefined)
  check('the roll can be listed for granting', grantable.ok, grantable.ok ? '' : grantable.error)
  /*
   * Asserted on the wire text rather than a parsed array: the server-function
   * response is TanStack's own serialisation (`{"t":2,"s":2}` for a boolean),
   * and a check that hard-codes those tags would break on an upgrade for no
   * reason. What matters is which members appear and that the two flags differ
   * between somebody reachable and somebody not.
   */
  if (grantable.ok) {
    const segmentFor = (id: string) => grantable.value.split(id)[1]?.slice(0, 220) ?? ''
    check(
      'a member with no login is offered',
      grantable.value.includes(memberWithBoth.id) && grantable.value.includes(memberWithNeither.id),
    )
    const bothFlags = segmentFor(memberWithBoth.id)
    const neitherFlags = segmentFor(memberWithNeither.id)
    check(
      'and the picker distinguishes who has something to sign in with',
      bothFlags !== '' && neitherFlags !== '' && bothFlags.slice(-40) !== neitherFlags.slice(-40),
      'both members serialised identically, so hasPhone/hasEmail are not being reported',
    )
  }

  const neither = await call('grantMemberAccess', {
    memberId: memberWithNeither.id,
    channel: null,
  })
  check(
    'a member with no phone and no email cannot be given access',
    !neither.ok,
    'an account was created with nothing to sign in with',
  )

  /*
   * Email is the saved default and the member has an address, but email is in
   * dry run — so this must fall back to the screen rather than reporting a
   * send that never happened.
   */
  const granted = await call('grantMemberAccess', { memberId: memberWithBoth.id, channel: null })
  check(
    'a member with contact details can be given access',
    granted.ok,
    granted.ok ? '' : granted.error,
  )
  check(
    'an unconfigured channel falls back to showing the password on screen',
    granted.ok && granted.value.includes('screen'),
    granted.ok ? granted.value.slice(0, 200) : granted.error,
  )

  const afterGrant = await callGet('fetchGrantableMembers', undefined)
  check(
    'and they drop off the picker once they have a login',
    afterGrant.ok && !afterGrant.value.includes(memberWithBoth.id),
    'a member who already has an account was still offered a second one',
  )
  check(
    'and it says WHY nothing was sent',
    granted.ok && granted.value.includes('not configured'),
    granted.ok ? granted.value.slice(0, 300) : granted.error,
  )

  const linked = await db.query.members.findFirst({ where: eq(members.id, memberWithBoth.id) })
  check('the member is now linked to a login', Boolean(linked?.userId))

  const account = linked?.userId
    ? await db.query.user.findFirst({ where: eq(userTable.id, linked.userId) })
    : null
  check(
    'the login uses the real email, not a synthetic one, so they can sign in with it',
    account?.email === MEMBER_EMAIL,
    `got ${account?.email ?? 'none'}`,
  )
  check('the login is pinned to a password change', account?.mustChangePassword === true)
  check('and it is a cell leader, not an administrator', account?.role === 'group_leader')

  /*
   * The whole point of the delivery rules: the plaintext must not be anywhere
   * durable. The response carries it once; the audit row must not.
   */
  const grantAudit = linked?.userId
    ? await db.select().from(auditLog).where(eq(auditLog.entityId, linked.userId))
    : []
  check('granting access was audited', grantAudit.length > 0, `got ${grantAudit.length}`)
  const auditText = JSON.stringify(grantAudit)
  /*
   * Found by its shape — three groups of four from the generator's alphabet —
   * rather than by its JSON key, because the payload is seroval-encoded and a
   * key-based regex that silently misses would make the leak assertion below
   * pass for the wrong reason. A test that cannot find the secret must not be
   * able to report "no leak".
   */
  const passwordMatch = granted.ok
    ? /[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}/.exec(granted.value)
    : null
  const plaintext = passwordMatch?.[0] ?? null
  check(
    'the response really did carry a password to read out',
    plaintext !== null,
    granted.ok ? granted.value.slice(0, 300) : granted.error,
  )
  if (plaintext === null) {
    /* Say so rather than claiming either outcome. */
    check('the leak check could not run: no password was found in the response', false)
  } else {
    check(
      'and that password is NOT in the audit log',
      !auditText.includes(plaintext),
      'the plaintext password was written to the audit log',
    )
  }
  check(
    'the audit row records how it travelled instead',
    auditText.includes('"delivery"') && auditText.includes('screen'),
    auditText.slice(0, 200),
  )

  const twice = await call('grantMemberAccess', { memberId: memberWithBoth.id, channel: null })
  check('granting twice is refused', !twice.ok, 'a second login was created for one member')

  /* --- permissions that cannot work alone ------------------------------ */
  /*
   * A role given only "Mark people present" used to be saved exactly that
   * way, and the attendance screen then failed for whoever held it: the page
   * lists the gatherings to mark against, and that read is a separate
   * permission. Saving now closes over what each permission needs.
   */
  const madeRole = await call(
    'createRole',
    {
      name: `${MEMBER_PREFIX} Attendance Only`,
      description: null,
      permissions: ['attendance.create'],
    },
    'roles',
  )
  check('a role can be created', madeRole.ok, madeRole.ok ? '' : madeRole.error)

  const createdRole = await db.query.roles.findFirst({
    where: eq(roles.name, `${MEMBER_PREFIX} Attendance Only`),
  })
  if (createdRole) {
    const stored = await db
      .select({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, createdRole.id))
    const got = new Set(stored.map((r) => r.permission))
    check(
      'marking people present brings the gathering list with it',
      got.has('services.read'),
      `got ${[...got].join(', ')}`,
    )
    check('and the roll it marks', got.has('members.read'), `got ${[...got].join(', ')}`)
    check('and seeing attendance', got.has('attendance.read'), `got ${[...got].join(', ')}`)
    check(
      'what was actually asked for is still there',
      got.has('attendance.create'),
      `got ${[...got].join(', ')}`,
    )
    /*
     * The other half of the promise: prerequisites are added, nothing else
     * is. Contact details are never implied — a third of this roster are
     * minors, and seeing the roll is not seeing where they live.
     */
    check(
      'and nothing else was granted quietly',
      !got.has('members.read.phone') &&
        !got.has('members.read.address') &&
        !got.has('members.update') &&
        !got.has('attendance.approve'),
      `got ${[...got].join(', ')}`,
    )

    await db.delete(roles).where(eq(roles.id, createdRole.id))
  }

  /* --- the protected role --------------------------------------------- */
  const superuser = await db.query.roles.findFirst({ where: eq(roles.slug, 'superuser') })
  check('a protected role exists', Boolean(superuser?.isProtected))

  if (superuser) {
    const edit = await call(
      'updateRole',
      {
        id: superuser.id,
        name: 'Hijacked',
        description: null,
        permissions: ['members.read'],
      },
      'roles',
    )
    check('the protected role cannot be edited', !edit.ok, 'it was edited')

    const drop = await call('deleteRole', { id: superuser.id }, 'roles')
    check('the protected role cannot be deleted', !drop.ok, 'it was deleted')

    /*
     * The check that actually closes the hole: an unbreakable role nobody
     * holds locks everyone out exactly as thoroughly as a deleted one.
     */
    /*
     * The last-holder guard, tested on a protected role of the harness's own
     * making. The real one is held by real administrators, and a test must
     * not take their access away to prove a point.
     */
    const [temp] = await db
      .insert(roles)
      .values({
        slug: `${MEMBER_PREFIX}-protected`,
        name: 'ZZ Check Protected',
        isProtected: true,
      })
      .returning({ id: roles.id })
    const admin = await db.query.user.findFirst({
      where: eq(userTable.email, syntheticEmailForPhone(ADMIN_PHONE)),
    })
    if (temp && admin) {
      await db.insert(userRoles).values({ userId: admin.id, roleId: temp.id })

      const strip = await call('setUserRoles', { userId: admin.id, roleIds: [] }, 'users')
      check(
        'the last holder of a protected role cannot have it taken away',
        !strip.ok,
        'the only holder was stripped of it',
      )

      const ban = await call('setUserBanned', { userId: admin.id, banned: true }, 'users')
      check('and the last holder cannot be deactivated', !ban.ok, 'the only holder was deactivated')

      const stillHeld = await db
        .select({ userId: userRoles.userId })
        .from(userRoles)
        .where(eq(userRoles.roleId, temp.id))
      check('so the protected role still has its holder', stillHeld.length === 1)

      await db.delete(userRoles).where(eq(userRoles.roleId, temp.id))
      await db.delete(roles).where(eq(roles.id, temp.id))
    }
  }

  /* --- the capability gate -------------------------------------------- */
  await signIn(ADMIN_PHONE, 'group_leader', 'ZZ Check Access Admin')
  const asLeader = await call('grantMemberAccess', {
    memberId: memberWithNeither.id,
    channel: null,
  })
  check(
    'a cell leader cannot grant app access (needs user:manage)',
    !asLeader.ok,
    'a cell leader created a login',
  )
  const leaderList = await callGet('fetchGrantableMembers', undefined)
  check(
    'a cell leader cannot even list the roll for granting',
    !leaderList.ok,
    'a cell leader read the grantable list',
  )
  const leaderSetting = await call('setDeliverySetting', { channel: 'sms' })
  check('a cell leader cannot change the delivery default', !leaderSetting.ok)

  /* --- put the database back ------------------------------------------ */
  await cleanup()
  if (settingBefore) {
    await db
      .update(appSettings)
      .set({ value: settingBefore.value })
      .where(eq(appSettings.key, DELIVERY_SETTING_KEY))
  } else {
    await db.delete(appSettings).where(eq(appSettings.key, DELIVERY_SETTING_KEY))
  }
  const after = await db.query.appSettings.findFirst({
    where: eq(appSettings.key, DELIVERY_SETTING_KEY),
  })
  check(
    'the harness restored the delivery setting it found',
    settingBefore ? after?.value === settingBefore.value : after === undefined,
  )
  const leftovers = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${MEMBER_PREFIX}%`))
  check('the harness cleaned up after itself', leftovers.length === 0, `${leftovers.length} left`)

  /*
   * Saving a role must never hand it authority nobody chose to give it.
   *
   * Prerequisites are expanded and persisted on every save (updateRole ->
   * withPrerequisites), so a permission that declares `attendance.create` as
   * a prerequisite turns a RENAME into a grant of the authority to mark
   * people present. `ai.attendance` therefore carries only the roster it
   * reads; marking is granted deliberately and enforced in the handler.
   */
  console.info('\nPermission prerequisites:')
  const expandedAi = withPrerequisites(['ai.attendance'])
  check(
    'reading an attendance list does not imply marking attendance',
    !expandedAi.includes('attendance.create'),
    `expanded to ${expandedAi.join(', ')}`,
  )
  check(
    'and does not imply seeing contact details',
    !expandedAi.includes('members.read.phone') && !expandedAi.includes('members.read.address'),
    `expanded to ${expandedAi.join(', ')}`,
  )
  check(
    'it does carry the roster it matches names against',
    expandedAi.includes('members.read'),
    `expanded to ${expandedAi.join(', ')}`,
  )
  const expandedImport = withPrerequisites(['ai.members_import'])
  check(
    'bulk import still carries what it needs to review and commit',
    expandedImport.includes('members.read') && expandedImport.includes('members.create'),
    `expanded to ${expandedImport.join(', ')}`,
  )
  check(
    'and grants no attendance authority either',
    !expandedImport.includes('attendance.create'),
    `expanded to ${expandedImport.join(', ')}`,
  )

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error(`Failed: ${failures.join(', ')}`)
    process.exitCode = 1
  } else {
    console.info('All app-access guard rails hold.')
  }
  await pool.end()
}

main().catch(async (error) => {
  console.error(error)
  await cleanup().catch(() => {})
  process.exitCode = 1
  await pool.end()
})
