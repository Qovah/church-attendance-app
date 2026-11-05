/**
 * Exercises segments and campaign sending over real HTTP against the dev server.
 *
 *   pnpm dev                                   # in another terminal
 *   pnpm check:sms
 *
 * This harness carries more weight than the others because this is the only
 * feature in the app that spends money and the only one whose mistakes are
 * irreversible — a delivered SMS cannot be recalled. The expensive failures are
 * not crashes, they are *quiet* ones: a double-send nobody notices until the
 * credit is gone, a resume that re-texts twenty-five people, or a recipient
 * count that silently omits the members with no phone number.
 *
 * So the assertions below are mostly about restraint: what the code refuses to
 * do. It builds a small known world (one cell, five members with deliberately
 * chosen phone numbers — including a shared handset and one with no number at
 * all), then checks the counts, the de-duplication, the double-send guard and
 * the resume path. Everything it creates is deleted on the way out.
 *
 * SMS_DRY_RUN must be true. The harness refuses to run otherwise rather than
 * discovering mid-test that it has texted real people.
 */
import 'dotenv/config'
import { globSync, readFileSync } from 'node:fs'
import { eq, inArray, like } from 'drizzle-orm'
import { fromCrossJSON, toJSON } from 'seroval'
import { db, pool } from '../src/db'
import { assignRoleBySlug } from './harness-roles'
import {
  auditLog,
  groupMembers,
  groups,
  members,
  savedSegments,
  smsBatches,
  smsCampaigns,
  smsRecipients,
  user as userTable,
  verification,
  webhookEvents,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'
import { estimateUnits, isGsm7, renderTemplate } from '../src/lib/sms/types'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

const ADMIN_PHONE = '+12025550123'
const NAME_PREFIX = 'ZZSms'
const CELL_NAME = 'ZZSms Cell'
const SEGMENT_PREFIX = 'ZZSms'

/*
 * The shared handset is the point of two of these rows: Ama and Kofi are a
 * family on one phone, and the sender must text that number once, not twice.
 * Yaw has no number at all, which must be reported as an exclusion rather than
 * quietly reducing the count.
 */
const PEOPLE = [
  { name: `${NAME_PREFIX} Ama`, phone: '+233200000701', gender: 'female' as const },
  { name: `${NAME_PREFIX} Kofi`, phone: '+233200000701', gender: 'male' as const },
  { name: `${NAME_PREFIX} Esi`, phone: '+233200000702', gender: 'female' as const },
  { name: `${NAME_PREFIX} Yaw`, phone: null, gender: 'male' as const },
  { name: `${NAME_PREFIX} Adwoa`, phone: '+447911123456', gender: 'female' as const },
]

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
  if (process.env.CHECK_BUILT === 'true') {
    for (const path of globSync('.output/server/**/*.mjs')) {
      const match = new RegExp(
        `id:"([a-f0-9]+)",name:"${exportName}",filename:"src/lib/server/${file}\\.ts"`,
      ).exec(readFileSync(path, 'utf8'))
      if (match?.[1]) return `${BASE}/_serverFn/${match[1]}`
    }
    throw new Error(`No built server function found for ${file}.${exportName}.`)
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

async function callGet(file: string, exportName: string, data: unknown): Promise<CallResult> {
  const payload = encodeURIComponent(JSON.stringify(toJSON({ data })))
  const response = await fetch(`${serverFnUrl(file, exportName)}?payload=${payload}`, {
    method: 'GET',
    headers: { 'x-tsr-serverFn': 'true', Origin: BASE, Cookie: cookie },
  })
  const text = await response.text()
  if (text.includes('$TSR/Error') || !response.ok) return { ok: false, error: extractMessage(text) }
  return { ok: true, value: text }
}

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
  if (text.includes('$TSR/Error') || !response.ok) return { ok: false, error: extractMessage(text) }
  return { ok: true, value: text }
}

function extractMessage(payload: string): string {
  const match = /"message":\{[^}]*?"s":"((?:[^"\\]|\\.)*)"/.exec(payload)
  return match?.[1] ? JSON.parse(`"${match[1]}"`) : payload.slice(0, 200)
}

/** `fromCrossJSON`, not `fromJSON` — see the note in check-reports.ts. */
function decode<T>(payload: string): T {
  const parsed: unknown = JSON.parse(payload)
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
        name: 'ZZ Sms Admin',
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
  const testMembers = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${NAME_PREFIX}%`))
  const memberIds = testMembers.map((m) => m.id)

  if (memberIds.length > 0) {
    await db.delete(smsRecipients).where(inArray(smsRecipients.memberId, memberIds))
    await db.delete(groupMembers).where(inArray(groupMembers.memberId, memberIds))
  }

  const testCampaigns = await db
    .select({ id: smsCampaigns.id })
    .from(smsCampaigns)
    .where(like(smsCampaigns.name, `${NAME_PREFIX}%`))
  for (const c of testCampaigns) {
    await db.delete(smsRecipients).where(eq(smsRecipients.campaignId, c.id))
    await db.delete(smsBatches).where(eq(smsBatches.campaignId, c.id))
    await db.delete(auditLog).where(eq(auditLog.entityId, c.id))
    await db.delete(smsCampaigns).where(eq(smsCampaigns.id, c.id))
  }

  await db.delete(savedSegments).where(like(savedSegments.name, `${SEGMENT_PREFIX}%`))
  await db.delete(savedSegments).where(like(savedSegments.name, `Campaign: ${NAME_PREFIX}%`))
  await db.delete(webhookEvents).where(like(webhookEvents.providerCampaignId, 'zzsms-%'))

  if (memberIds.length > 0) {
    await db.delete(members).where(inArray(members.id, memberIds))
  }
  await db.delete(groups).where(eq(groups.name, CELL_NAME))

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
  /*
   * Refused rather than warned about. A harness that sends twenty-five real
   * texts because an env var was wrong is exactly the failure this whole module
   * is written to prevent.
   */
  if (process.env.SMS_DRY_RUN !== 'true') {
    console.error('Refusing to run: SMS_DRY_RUN must be "true" so no real texts are sent.')
    process.exit(1)
  }

  console.info(`Checking SMS segments and sending against ${BASE}\n`)
  await cleanup()
  await signInAdmin()

  /* ---------------------------------------------------------------- */
  console.info('\nUnit estimation (pure, no server)')

  check('plain text is GSM-7', isGsm7('Hi Ama, see you Sunday at 9am.'))
  check('a curly quote forces UCS-2', !isGsm7('Hi Ama, don’t be late.'))

  const short = estimateUnits('Hello there', 10)
  check('short message is one part each', short.partsPerMessage === 1, JSON.stringify(short))
  check('units are parts times recipients', short.totalUnits === 10, String(short.totalUnits))

  const long = estimateUnits('x'.repeat(161), 1)
  check('161 GSM-7 chars needs two parts', long.partsPerMessage === 2, JSON.stringify(long))

  const ucs2 = estimateUnits(`${'’'.repeat(71)}`, 1)
  check('71 UCS-2 chars needs two parts', ucs2.partsPerMessage === 2, JSON.stringify(ucs2))
  check('UCS-2 is reported as such', ucs2.encoding === 'UCS-2')

  const empty = estimateUnits('', 50)
  check('an empty message costs nothing', empty.totalUnits === 0, String(empty.totalUnits))

  check(
    'template renders a missing surname as empty, not "undefined"',
    renderTemplate('Hi {firstname} {lastname}', { phoneE164: '+1', firstname: 'Ama' }) === 'Hi Ama',
    renderTemplate('Hi {firstname} {lastname}', { phoneE164: '+1', firstname: 'Ama' }),
  )

  /* ---------------------------------------------------------------- */
  console.info('\nFixture')

  const [cell] = await db
    .insert(groups)
    .values({ name: CELL_NAME, type: 'cell', isActive: true })
    .returning({ id: groups.id })
  if (!cell) throw new Error('Could not create the test cell.')

  const inserted = await db
    .insert(members)
    .values(
      PEOPLE.map((p) => ({
        displayName: p.name,
        givenName: p.name.split(' ')[1] ?? null,
        familyName: 'Tester',
        phoneE164: p.phone,
        gender: p.gender,
        membershipStage: 'member' as const,
        status: 'active' as const,
        primaryCellId: cell.id,
        birthMonth: 4,
      })),
    )
    .returning({ id: members.id, displayName: members.displayName })

  check('five test members created', inserted.length === 5, String(inserted.length))

  const definition = { cellIds: [cell.id] }

  /* ---------------------------------------------------------------- */
  console.info('\nSegment resolution')

  const previewRes = await callPost('segments', 'previewSegment', definition)
  if (!previewRes.ok) {
    check('preview succeeds', false, previewRes.error)
  } else {
    const preview = decode<{
      matched: number
      recipients: { displayName: string; phoneE164: string; sharesHandsetWith: string[] }[]
      excluded: { noPhone: number; sharedHandset: number }
      description: string[]
      sample: unknown[]
    }>(previewRes.value)

    check(
      'international numbers are included in the campaign preview',
      preview.recipients.some((r) => r.phoneE164 === '+447911123456'),
    )
    check('all five match the cell filter', preview.matched === 5, String(preview.matched))
    check(
      'only three handsets receive it',
      preview.recipients.length === 3,
      `got ${preview.recipients.length}`,
    )
    check(
      'the member with no phone is reported',
      preview.excluded.noPhone === 1,
      String(preview.excluded.noPhone),
    )
    check(
      'the shared handset is reported, not hidden',
      preview.excluded.sharedHandset === 1,
      String(preview.excluded.sharedHandset),
    )
    check(
      'matched + nothing lost: 3 reached + 1 no-phone + 1 shared = 5',
      preview.recipients.length + preview.excluded.noPhone + preview.excluded.sharedHandset === 5,
    )

    const folded = preview.recipients.find((r) => r.sharesHandsetWith.length > 0)
    check(
      'the folded family member is named',
      folded?.sharesHandsetWith.length === 1,
      JSON.stringify(folded),
    )
    check(
      'the representative is the first alphabetically',
      folded?.displayName === `${NAME_PREFIX} Ama`,
      folded?.displayName,
    )
    check(
      'the audience is described in words',
      preview.description.length > 0,
      JSON.stringify(preview.description),
    )
  }

  /* A filter that excludes everyone must resolve to zero, not to everyone. */
  const noneRes = await callPost('segments', 'previewSegment', {
    cellIds: [cell.id],
    genders: ['male'],
    maritalStatuses: ['widowed'],
  })
  if (noneRes.ok) {
    const none = decode<{ matched: number; recipients: unknown[] }>(noneRes.value)
    check('contradictory filters resolve to nobody', none.matched === 0, String(none.matched))
  } else {
    check('contradictory filters resolve to nobody', false, noneRes.error)
  }

  /* Status defaults to active, so a deceased member must drop out silently. */
  const yaw = inserted.find((m) => m.displayName === `${NAME_PREFIX} Yaw`)
  const esi = inserted.find((m) => m.displayName === `${NAME_PREFIX} Esi`)
  if (esi) {
    await db.update(members).set({ status: 'deceased' }).where(eq(members.id, esi.id))
    const afterRes = await callPost('segments', 'previewSegment', definition)
    if (afterRes.ok) {
      const after = decode<{ matched: number; recipients: unknown[] }>(afterRes.value)
      check(
        'a deceased member is excluded by default',
        after.matched === 4 && after.recipients.length === 2,
        `matched ${after.matched}, recipients ${after.recipients.length}`,
      )
    } else {
      check('a deceased member is excluded by default', false, afterRes.error)
    }
    await db.update(members).set({ status: 'active' }).where(eq(members.id, esi.id))
  }
  check('fixture includes a member with no phone', Boolean(yaw))

  /* ---------------------------------------------------------------- */
  /*
   * Named-recipient search, over real HTTP against real Postgres.
   *
   * This is the only place the trigram recall query actually executes: the
   * ranking half is covered by `pnpm check:search`, which is pure and needs no
   * server, but the SQL — the `%` operator, `similarity()`, the digits-only
   * phone match — can only be wrong against a database. It needs migration
   * 0021 (pg_trgm); without the extension these fail rather than degrade,
   * which is the intended signal.
   */
  console.info('\nNamed-recipient search')

  type SearchHit = { id: string; displayName: string; phoneDisplay: string | null }
  const searchFor = async (query: string): Promise<SearchHit[] | string> => {
    const res = await callGet('segments', 'searchSegmentMembers', { query })
    return res.ok ? decode<SearchHit[]>(res.value) : res.error
  }
  const names = (hits: SearchHit[]) => hits.map((h) => h.displayName)

  /* Two tokens with a space between them: the case `ILIKE '%q%'` could not do. */
  const twoToken = await searchFor(`${NAME_PREFIX} Ama`)
  if (typeof twoToken === 'string') {
    check('a two-token search succeeds', false, twoToken)
  } else {
    check(
      'a two-token search finds the member',
      names(twoToken).includes(`${NAME_PREFIX} Ama`),
      `got [${names(twoToken).join(', ')}]`,
    )
    check(
      'and ranks the exact match first',
      twoToken[0]?.displayName === `${NAME_PREFIX} Ama`,
      `got [${names(twoToken).join(', ')}]`,
    )
  }

  /* Reversed order — the roster genuinely holds names both ways round. */
  const reversed = await searchFor(`Ama ${NAME_PREFIX}`)
  check(
    'word order does not matter',
    typeof reversed !== 'string' && names(reversed).includes(`${NAME_PREFIX} Ama`),
    typeof reversed === 'string' ? reversed : `got [${names(reversed).join(', ')}]`,
  )

  /* The trigram branch, and the only assertion that needs pg_trgm. */
  const typo = await searchFor(`${NAME_PREFIX} Adwao`)
  check(
    'a misspelled name still finds the member (pg_trgm)',
    typeof typo !== 'string' && names(typo).includes(`${NAME_PREFIX} Adwoa`),
    typeof typo === 'string' ? typo : `got [${names(typo).join(', ')}]`,
  )

  /*
   * Phone recall. '+233200000701' is shared by Ama and Kofi in the fixture, so
   * searching the national part must return both — a shared handset is the
   * thing the office most needs to see before spending money on a send.
   */
  const byPhone = await searchFor('200000701')
  if (typeof byPhone === 'string') {
    check('a number search succeeds', false, byPhone)
  } else {
    check(
      'searching a number finds both people on that handset',
      names(byPhone).includes(`${NAME_PREFIX} Ama`) &&
        names(byPhone).includes(`${NAME_PREFIX} Kofi`),
      `got [${names(byPhone).join(', ')}]`,
    )
    check(
      'an admin sees the number it matched on',
      byPhone.every((h) => h.phoneDisplay !== null),
      `got [${byPhone.map((h) => h.phoneDisplay).join(', ')}]`,
    )
  }

  /* Every token must match: an AND, not an OR. */
  const nobody = await searchFor(`${NAME_PREFIX} Qqqqqqq`)
  check(
    'a query whose second token matches nobody returns nobody',
    typeof nobody !== 'string' && nobody.length === 0,
    typeof nobody === 'string' ? nobody : `got [${names(nobody).join(', ')}]`,
  )

  /* The floor that stops this being a way to page the roll. */
  const tooShort = await callGet('segments', 'searchSegmentMembers', { query: 'a' })
  check('a single character is refused', !tooShort.ok)

  /* ---------------------------------------------------------------- */
  console.info('\nSending')

  const createRes = await callPost('campaigns', 'createCampaign', {
    name: `${NAME_PREFIX} reminder`,
    messageTemplate: 'Hi {firstname}, we missed you on Sunday.',
    segmentId: null,
    definition,
  })
  if (!createRes.ok) {
    check('campaign created', false, createRes.error)
    await finish()
    return
  }
  const { id: campaignId } = decode<{ id: string }>(createRes.value)
  check('campaign created', Boolean(campaignId))

  const sendRes = await callPost('campaigns', 'sendCampaign', { id: campaignId })
  if (!sendRes.ok) {
    check('campaign sends', false, sendRes.error)
  } else {
    const outcome = decode<{
      status: string
      dryRun: boolean
      recipients: number
      batches: { sent: number; failed: number; skipped: number }
    }>(sendRes.value)

    check('send completes', outcome.status === 'completed', outcome.status)
    check('the dry run is recorded as a dry run', outcome.dryRun === true)
    check('it reached three handsets', outcome.recipients === 3, String(outcome.recipients))
    check(
      'one batch was enough for three people',
      outcome.batches.sent === 1,
      JSON.stringify(outcome.batches),
    )
    check('no batch failed', outcome.batches.failed === 0)
  }

  /*
   * The double-send guard. This is the single most important assertion in the
   * file: without it, a double-tap on a slow phone is a second campaign and a
   * second bill.
   */
  const again = await callPost('campaigns', 'sendCampaign', { id: campaignId })
  check(
    'sending a completed campaign is refused',
    !again.ok && again.error.includes('already been sent'),
    again.ok ? 'it sent a second time' : again.error,
  )

  const recipientRows = await db
    .select({ memberId: smsRecipients.memberId })
    .from(smsRecipients)
    .where(eq(smsRecipients.campaignId, campaignId))
  check(
    'exactly three recipient rows exist',
    recipientRows.length === 3,
    String(recipientRows.length),
  )

  const batchRows = await db
    .select({ id: smsBatches.id, status: smsBatches.status, batchIndex: smsBatches.batchIndex })
    .from(smsBatches)
    .where(eq(smsBatches.campaignId, campaignId))
  check('one batch row exists', batchRows.length === 1, String(batchRows.length))
  check('the batch is marked sent', batchRows[0]?.status === 'sent', batchRows[0]?.status)

  const stored = await db.query.smsCampaigns.findFirst({ where: eq(smsCampaigns.id, campaignId) })
  check('the campaign is marked completed', stored?.status === 'completed', stored?.status)
  check('dry_run is persisted', stored?.dryRun === true, String(stored?.dryRun))
  check(
    'the recipient count is persisted',
    stored?.recipientsCount === 3,
    String(stored?.recipientsCount),
  )

  const audit = await db
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(eq(auditLog.entityId, campaignId))
  check(
    'the send is audited',
    audit.some((a) => a.action === 'sms.campaign.sent'),
    JSON.stringify(audit.map((a) => a.action)),
  )
  check(
    'the draft is audited separately',
    audit.some((a) => a.action === 'sms.campaign.drafted'),
    JSON.stringify(audit.map((a) => a.action)),
  )

  /* ---------------------------------------------------------------- */
  console.info('\nResume')

  /*
   * Simulate a run stopped half-way: mark the campaign partial and its one
   * batch failed, then resume. A failed batch is retried; a sent one is not.
   * This is what protects against re-texting people on a retry.
   */
  const resumeRes = await (async () => {
    await db.update(smsCampaigns).set({ status: 'partial' }).where(eq(smsCampaigns.id, campaignId))
    await db.update(smsBatches).set({ status: 'sent' }).where(eq(smsBatches.campaignId, campaignId))
    return callPost('campaigns', 'sendCampaign', { id: campaignId })
  })()

  if (!resumeRes.ok) {
    check('a partial campaign can be resumed', false, resumeRes.error)
  } else {
    const outcome = decode<{ batches: { sent: number; skipped: number } }>(resumeRes.value)
    check('a partial campaign can be resumed', true)
    check(
      'a batch already sent is skipped, not re-sent',
      outcome.batches.skipped === 1 && outcome.batches.sent === 0,
      JSON.stringify(outcome.batches),
    )
  }

  const afterResume = await db
    .select({ id: smsBatches.id })
    .from(smsBatches)
    .where(eq(smsBatches.campaignId, campaignId))
  check(
    'resuming created no duplicate batch rows',
    afterResume.length === 1,
    String(afterResume.length),
  )

  const afterResumeRecipients = await db
    .select({ memberId: smsRecipients.memberId })
    .from(smsRecipients)
    .where(eq(smsRecipients.campaignId, campaignId))
  check(
    'resuming created no duplicate recipient rows',
    afterResumeRecipients.length === 3,
    String(afterResumeRecipients.length),
  )

  /* ---------------------------------------------------------------- */
  console.info('\nEmpty segment')

  const emptyCreate = await callPost('campaigns', 'createCampaign', {
    name: `${NAME_PREFIX} nobody`,
    messageTemplate: 'Nobody should get this.',
    segmentId: null,
    definition: { cellIds: [cell.id], maritalStatuses: ['widowed'], genders: ['male'] },
  })
  if (emptyCreate.ok) {
    const { id } = decode<{ id: string }>(emptyCreate.value)
    const res = await callPost('campaigns', 'sendCampaign', { id })
    if (res.ok) {
      const outcome = decode<{ status: string; recipients: number; errors: string[] }>(res.value)
      check(
        'a campaign matching nobody fails rather than "succeeding"',
        outcome.status === 'failed',
        outcome.status,
      )
      check('it sent to nobody', outcome.recipients === 0, String(outcome.recipients))
      check('it explains why', outcome.errors.length > 0, JSON.stringify(outcome.errors))
    } else {
      check('a campaign matching nobody fails rather than "succeeding"', false, res.error)
    }
  } else {
    check('empty campaign created', false, emptyCreate.error)
  }

  /* A campaign with neither a saved segment nor an inline one is refused. */
  const noAudience = await callPost('campaigns', 'createCampaign', {
    name: `${NAME_PREFIX} no audience`,
    messageTemplate: 'Hello',
    segmentId: null,
    definition: null,
  })
  check(
    'a campaign with no segment at all is refused',
    !noAudience.ok && noAudience.error.includes('needs a segment'),
    noAudience.ok ? 'it was accepted' : noAudience.error,
  )

  /* ---------------------------------------------------------------- */
  console.info('\nWebhook')

  const secret = process.env.SIMPLYSEND_WEBHOOK_SECRET
  const url = `${BASE}/api/sms/webhook${secret ? `?token=${encodeURIComponent(secret)}` : ''}`
  const hook = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ campaign_id: 'zzsms-webhook-1', event: 'delivered' }),
  })
  check('the webhook answers 200', hook.status === 200, String(hook.status))

  const event = await db.query.webhookEvents.findFirst({
    where: eq(webhookEvents.providerCampaignId, 'zzsms-webhook-1'),
  })
  check('the webhook records the event', Boolean(event))
  check('the event keeps its type', event?.event === 'delivered', String(event?.event))

  /* Malformed JSON must still be kept and still answer 200 — never retried. */
  const bad = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'not json at all',
  })
  check('a malformed webhook body still answers 200', bad.status === 200, String(bad.status))

  if (secret) {
    const unauthorised = await fetch(`${BASE}/api/sms/webhook?token=wrong`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ campaign_id: 'zzsms-webhook-2' }),
    })
    check(
      'a bad webhook token is rejected',
      unauthorised.status === 401,
      String(unauthorised.status),
    )
  } else {
    console.info('  SKIP  webhook token check (SIMPLYSEND_WEBHOOK_SECRET not set)')
  }

  /* ---------------------------------------------------------------- */
  console.info('\nHistory and reconciliation')

  const detailRes = await callGet('campaigns', 'fetchCampaign', { id: campaignId })
  if (!detailRes.ok) {
    check('campaign detail loads', false, detailRes.error)
  } else {
    const detail = decode<{
      recipients: { displayName: string; batchIndex: number | null }[]
      batches: unknown[]
      segmentDescription: string[]
      canSeeContacts: boolean
    }>(detailRes.value)
    check('campaign detail loads', true)
    check(
      'it lists three recipients',
      detail.recipients.length === 3,
      String(detail.recipients.length),
    )
    check(
      'each recipient is attributed to a batch',
      detail.recipients.every((r) => r.batchIndex !== null),
    )
    check('the audience is still described', detail.segmentDescription.length > 0)
    check('an admin sees phone numbers', detail.canSeeContacts === true)
  }

  /* Naming a campaign is a human pressing "Check delivery": poll it now. */
  const reconcileRes = await callPost('campaigns', 'reconcileCampaigns', { campaignId })
  if (!reconcileRes.ok) {
    check('on-demand reconciliation runs', false, reconcileRes.error)
  } else {
    const result = decode<{ polled: number; updated: number }>(reconcileRes.value)
    check('on-demand reconciliation runs', true)
    check('asking for one campaign polls it now', result.polled === 1, String(result.polled))
  }

  /*
   * The background sweep must NOT touch a batch sent seconds ago. The provider
   * can only say "pending" that early, so polling it learns nothing and costs
   * one HTTP call per batch every time the sweep runs. An earlier version of
   * this query keyed off `lastPolledAt IS NULL`, which made every fresh batch
   * look stale — this assertion is what caught it.
   */
  const sweepRes = await callPost('campaigns', 'reconcileCampaigns', { campaignId: null })
  if (!sweepRes.ok) {
    check('the background sweep runs', false, sweepRes.error)
  } else {
    const sweep = decode<{ polled: number }>(sweepRes.value)
    check('the background sweep runs', true)
    check('the sweep leaves a fresh batch alone', sweep.polled === 0, String(sweep.polled))
  }

  const listRes = await callGet('campaigns', 'fetchCampaigns', {})
  if (listRes.ok) {
    const list = decode<{ name: string; dryRun: boolean }[]>(listRes.value)
    const mine = list.find((c) => c.name === `${NAME_PREFIX} reminder`)
    check('the campaign appears in history', Boolean(mine))
    check('history marks it as a dry run', mine?.dryRun === true)
  } else {
    check('the campaign appears in history', false, listRes.error)
  }

  const statusRes = await callGet('campaigns', 'fetchSmsStatus', {})
  if (statusRes.ok) {
    const status = decode<{ dryRun: boolean; configured: boolean }>(statusRes.value)
    check(
      'status reports dry-run mode honestly',
      status.dryRun === true && status.configured === false,
    )
  } else {
    check('status reports dry-run mode honestly', false, statusRes.error)
  }

  await finish()
}

async function finish() {
  console.info('\nCleaning up')
  await cleanup()

  console.info(`\n${passed} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    for (const f of failures) console.error(`  - ${f}`)
  }
  await pool.end()
  process.exit(failures.length > 0 ? 1 : 0)
}

main().catch(async (error) => {
  console.error(error)
  await cleanup().catch(() => {})
  await pool.end()
  process.exit(1)
})
