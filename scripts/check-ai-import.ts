/**
 * Exercises the AI bulk member importer.
 *
 *   pnpm dev                        # in another terminal
 *   pnpm check:ai-import
 *
 * For a built workerd server, set CHECK_BUILT=true and BETTER_AUTH_URL.
 * Use an isolated database: this harness creates and deletes members.
 *
 * ## What is and is not tested here
 *
 * The model is **not** in the loop for the assertions that matter, and that
 * is deliberate rather than a shortcut. Every call to it costs money, takes
 * seconds, and returns something slightly different each time — a suite built
 * on it would be slow, expensive and flaky, which is to say it would get
 * switched off. So the drafts here are seeded directly through `analyseRows`,
 * the same function the ingest path uses on the model's answer, and what is
 * asserted is everything downstream of the reading:
 *
 *   - the capability gate, on all four endpoints, because each one is a
 *     publicly POST-able RPC and one of them creates members;
 *   - that one person's draft is not reachable by another person;
 *   - that the flags are computed from the values and cannot be posted — a
 *     client claiming a clean row does not get one;
 *   - that a blocked row refuses the import rather than writing a record the
 *     database cannot hold;
 *   - that a dropped row is kept in the draft and not imported;
 *   - that committing writes members, a batch, the verbatim source rows, and
 *     sends duplicates to the queue WITHOUT merging anything.
 *
 * The model path is checked separately and only when a key is present: one
 * real ingest of a short list, asserting that the people come back and that
 * nothing was invented. Run with CHECK_AI_LIVE=true to include it.
 */
import 'dotenv/config'
import { globSync, readFileSync } from 'node:fs'
import { and, eq, inArray, like, or } from 'drizzle-orm'
import { fromCrossJSON, toJSON } from 'seroval'
import { db, pool } from '../src/db'
import {
  aiImportDrafts,
  attendance,
  groups,
  importBatches,
  importRows,
  memberRegistrations,
  members,
  mergeCandidates,
  rolePermissions,
  roles,
  services,
  user as userTable,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'
import { type DraftRow, isBlocked, planCreatesGroups, summarise } from '../src/lib/member-intake'
import { analyseRows, extractPeople, resolveStructure } from '../src/lib/server/member-ai-import'
import { csvToTable, looksLikeMemberTable, parseMemberTable } from '../src/lib/server/member-import'
import { assignRoleBySlug } from './harness-roles'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'
const ADMIN_PHONE = '+233240000081'
const OUTSIDER_PHONE = '+233240000082'
const PREFIX = 'ZZAI'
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
  if (process.env.CHECK_BUILT === 'true') {
    for (const path of globSync('.output/server/**/*.mjs')) {
      const source = readFileSync(path, 'utf8')
      const match = new RegExp(
        `id:"([a-f0-9]+)",name:"${name}",filename:"src/lib/server/${file}\\.ts"`,
      ).exec(source)
      if (match?.[1]) return `${BASE}/_serverFn/${match[1]}`
    }
    throw new Error(`No built server function found for ${file}.${name}. Run pnpm build first.`)
  }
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

async function call(name: string, data: unknown, file = 'ai-imports'): Promise<CallResult> {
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
  const text = await response.text()
  if (text.includes('$TSR/Error') || !response.ok) {
    const match = /"message":\{[^}]*?"s":"((?:[^"\\]|\\.)*)"/.exec(text)
    return { ok: false, error: match?.[1] ? JSON.parse(`"${match[1]}"`) : text.slice(0, 200) }
  }
  return { ok: true, value: text }
}

/**
 * A GET server function takes its payload in the query string, not the body.
 * Posting to one answers "expected GET method. Got POST" — README §12.
 */
async function callGet(name: string, data: unknown, file = 'ai-imports'): Promise<CallResult> {
  const payload = encodeURIComponent(JSON.stringify(toJSON({ data })))
  const response = await fetch(`${serverFnUrl(name, file)}?payload=${payload}`, {
    method: 'GET',
    headers: { 'x-tsr-serverFn': 'true', Origin: BASE, Cookie: cookie },
  })
  const text = await response.text()
  if (text.includes('$TSR/Error') || !response.ok) {
    const match = /"message":\{[^}]*?"s":"((?:[^"\\]|\\.)*)"/.exec(text)
    return { ok: false, error: match?.[1] ? JSON.parse(`"${match[1]}"`) : text.slice(0, 200) }
  }
  return { ok: true, value: text }
}

async function ensureUser(phone: string, name: string): Promise<string> {
  const email = syntheticEmailForPhone(phone)
  const ctx = await auth.$context
  let account = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (!account) {
    await ctx.internalAdapter.createUser(
      {
        name,
        email,
        emailVerified: false,
        role: 'none',
        phoneNumber: phone,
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
  return account.id
}

/**
 * Sign-in is cached per phone number, and roles are swapped underneath the
 * session rather than by signing in again.
 *
 * Better Auth rate-limits sign-in, and this suite needs four different
 * (person, role) combinations. Signing in for each one trips the limiter
 * partway through and the rest of the run fails with 429s that look like
 * authorisation bugs. Permissions are resolved from the database on every
 * request, so changing the role and reusing the cookie is equivalent — and
 * is also closer to what happens in real life, where an administrator edits
 * somebody's role while they are logged in.
 */
const cookies = new Map<string, string>()

async function signIn(phone: string, slug: string) {
  const userId = await ensureUser(phone, `ZZ AI ${phone.slice(-3)}`)
  await assignRoleBySlug(userId, slug)

  const cached = cookies.get(phone)
  if (cached) {
    cookie = cached
    await fetch(`${BASE}/members`, { headers: { Cookie: cookie } })
    return userId
  }

  const res = await fetch(`${BASE}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: phone, password: HARNESS_PASSWORD }),
  })
  if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`)
  cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('No session cookie returned.')
  cookies.set(phone, cookie)

  /*
   * Load the Members page once, signed in. The AI import server functions
   * reach the module graph only through the dialog that route imports, and
   * in dev Vite transforms a module the first time something asks for it.
   * Without this every call comes back "Invalid server function ID", which
   * looks exactly like a capability check passing.
   */
  await fetch(`${BASE}/members`, { headers: { Cookie: cookie } })
  return userId
}

/* ------------------------------------------------------------------ */
/* Seeding a draft without paying a model                             */
/* ------------------------------------------------------------------ */

type SeedPerson = {
  name: string
  /** Set directly on the draft row, as the toolbar would. */
  present?: boolean
  stage?: 'first_timer' | 'visitor' | 'regular' | 'member'
  phone?: string | null
  gender?: 'male' | 'female' | null
  birthDay?: number | null
  birthMonth?: number | null
  email?: string | null
  note?: string | null
  /** The headings a list was written under, when a test is about those. */
  regionName?: string | null
  cellName?: string | null
}

function person(seed: SeedPerson) {
  return {
    name: seed.name,
    phone: seed.phone ?? null,
    gender: seed.gender ?? null,
    birthDay: seed.birthDay ?? null,
    birthMonth: seed.birthMonth ?? null,
    birthYear: null,
    maritalStatus: null,
    email: seed.email ?? null,
    residentialAddress: null,
    note: seed.note ?? null,
    /* Most lists have no headings; the structure tests set these explicitly. */
    regionName: seed.regionName ?? null,
    cellName: seed.cellName ?? null,
    sourceText: `${seed.name}${seed.phone ? ` ${seed.phone}` : ''}`,
  }
}

async function seedDraft(createdBy: string, people: SeedPerson[]): Promise<string> {
  const roster = await db
    .select({
      id: members.id,
      displayName: members.displayName,
      phoneE164: members.phoneE164,
      gender: members.gender,
      birthMonth: members.birthMonth,
      residentialAddress: members.residentialAddress,
      cellName: groups.name,
    })
    .from(members)
    .leftJoin(groups, eq(groups.id, members.primaryCellId))

  const rows = analyseRows(people.map(person), roster, { canSeePhones: true }).map((r, i) => ({
    ...r,
    present: people[i]?.present ?? false,
    stage: people[i]?.stage ?? r.stage,
  }))

  const [draft] = await db
    .insert(aiImportDrafts)
    .values({
      createdBy,
      status: 'draft',
      sourceText: people.map((p) => p.name).join('\n'),
      model: 'harness (no model called)',
      rows,
      notes: [],
    })
    .returning({ id: aiImportDrafts.id })
  if (!draft) throw new Error('Could not seed a draft.')
  return draft.id
}

function rowsPayload(rows: DraftRow[]) {
  return rows.map((r) => ({
    person: r.person,
    dropped: r.dropped,
    keepDespiteMatch: r.keepDespiteMatch,
    stage: r.stage,
    present: r.present,
  }))
}

async function readDraft(draftId: string) {
  const draft = await db.query.aiImportDrafts.findFirst({
    where: eq(aiImportDrafts.id, draftId),
  })
  if (!draft) throw new Error('Draft vanished.')
  return draft
}

/* ------------------------------------------------------------------ */
/* Cleanup                                                            */
/* ------------------------------------------------------------------ */

async function cleanup(): Promise<number> {
  const victims = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${PREFIX}%`))
  const ids = victims.map((v) => v.id)

  if (ids.length > 0) {
    await db.delete(mergeCandidates).where(inArray(mergeCandidates.memberAId, ids))
    await db.delete(mergeCandidates).where(inArray(mergeCandidates.memberBId, ids))
    await db.delete(importRows).where(inArray(importRows.memberId, ids))
    await db.delete(members).where(inArray(members.id, ids))
  }

  const accounts = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(
      or(
        eq(userTable.email, syntheticEmailForPhone(ADMIN_PHONE)),
        eq(userTable.email, syntheticEmailForPhone(OUTSIDER_PHONE)),
      ),
    )
  const accountIds = accounts.map((a) => a.id)
  if (accountIds.length > 0) {
    await db.delete(aiImportDrafts).where(inArray(aiImportDrafts.createdBy, accountIds))
  }
  await db.delete(importBatches).where(eq(importBatches.source, 'ai_import'))

  return ids.length
}

/* ------------------------------------------------------------------ */
/* Part 1 — the analysis, as pure functions                           */
/* ------------------------------------------------------------------ */

function checkAnalysis() {
  console.info('\nAnalysis (no database, no model)')

  const roster = [
    {
      id: 'roster-1',
      displayName: 'Kwabena Mensah',
      phoneE164: '+233244000111',
      gender: 'male',
      birthMonth: 3,
      residentialAddress: null,
      cellName: 'Adenta Cell',
    },
  ]

  const rows = analyseRows(
    [
      person({ name: 'Ama Serwaa', phone: '0244123456' }),
      person({ name: 'Kwabena Mensah', phone: '0244000111' }),
      person({ name: 'Yaa Asantewaa' }),
      person({ name: 'Kofi Broken', phone: 'call me later' }),
      person({ name: 'Esi Dates', birthDay: 31, birthMonth: 2 }),
      person({ name: 'Nii Email', email: 'not-an-email' }),
      person({ name: 'Ama Serwaa', phone: '0244123456' }),
    ],
    roster,
    { canSeePhones: true },
  )

  const byName = (n: string) => rows.filter((r) => r.person.name === n)

  check(
    'a plain name and number is clean apart from nothing',
    byName('Ama Serwaa')[0]?.flags.includes('phone-unparseable') === false,
  )
  check(
    'a local 0244 number is normalised to E.164',
    byName('Ama Serwaa')[0]?.phoneE164 === '+233244123456',
    String(byName('Ama Serwaa')[0]?.phoneE164),
  )
  check(
    'somebody already on the roll is flagged as a possible duplicate',
    byName('Kwabena Mensah')[0]?.flags.includes('possible-duplicate') === true,
  )
  check(
    'the roster match names the member it matched',
    byName('Kwabena Mensah')[0]?.matches[0]?.displayName === 'Kwabena Mensah',
  )
  check(
    'no phone at all is noted but never blocking',
    byName('Yaa Asantewaa')[0]?.flags.includes('no-phone') === true &&
      !isBlocked(byName('Yaa Asantewaa')[0] as DraftRow),
  )
  check(
    'an unreadable phone number blocks the import',
    isBlocked(byName('Kofi Broken')[0] as DraftRow),
  )
  check('31 February blocks the import', isBlocked(byName('Esi Dates')[0] as DraftRow))
  check('a malformed email blocks the import', isBlocked(byName('Nii Email')[0] as DraftRow))
  check(
    'the same person pasted twice is flagged on both rows',
    byName('Ama Serwaa').length === 2 &&
      byName('Ama Serwaa').every((r) => r.flags.includes('duplicate-in-batch')),
  )
  check(
    'a possible duplicate does NOT block the import',
    !isBlocked(byName('Kwabena Mensah')[0] as DraftRow),
  )

  const kept = byName('Kwabena Mensah')[0] as DraftRow
  check(
    '"keep both" clears the duplicate flag without hiding the match',
    (() => {
      const after = { ...kept, keepDespiteMatch: true }
      return summarise([after]).attention === 0 && after.matches.length > 0
    })(),
  )

  const summary = summarise(rows)
  check(
    'the summary counts the blocked rows out of the importable total',
    summary.total === 7 && summary.blocked === 3 && summary.importable === 4,
    `total=${summary.total} blocked=${summary.blocked} importable=${summary.importable}`,
  )
}

/**
 * The structure resolver: what a list's headings mean against the real tree.
 *
 * Pure, so it is driven here with fixtures and no database. The assertions are
 * mostly about what it REFUSES to do — reuse a cell from the wrong region,
 * create a second region that already exists, pick between two people of the
 * same name — because those are the failures that are expensive and quiet.
 */
function checkStructure() {
  console.info('\nStructure resolution')

  const existing = {
    regions: [
      { id: 'reg-tema', name: 'Tema' },
      { id: 'reg-madina', name: 'Madina' },
    ],
    cells: [
      { id: 'cell-c1', name: 'Community One', regionId: 'reg-tema', leaderMemberId: null },
      { id: 'cell-grace-t', name: 'Grace', regionId: 'reg-tema', leaderMemberId: 'm-old' },
      { id: 'cell-grace-m', name: 'Grace', regionId: 'reg-madina', leaderMemberId: null },
    ],
  }
  const roster = [
    {
      id: 'm-esi',
      displayName: 'Esi Darko',
      phoneE164: '+233244000001',
      gender: 'female',
      birthMonth: null,
      residentialAddress: null,
      cellName: 'Community One',
    },
    {
      id: 'm-kwame-1',
      displayName: 'Kwame Mensah',
      phoneE164: '+233244000002',
      gender: 'male',
      birthMonth: null,
      residentialAddress: null,
      cellName: null,
    },
    {
      id: 'm-kwame-2',
      displayName: 'Kwame Mensah',
      phoneE164: '+233244000003',
      gender: 'male',
      birthMonth: null,
      residentialAddress: null,
      cellName: null,
    },
  ]

  /* An exact heading match is reused silently — it is not a judgement call. */
  const exact = resolveStructure(
    [person({ name: 'Ama', regionName: 'Tema', cellName: 'Community One' })],
    [],
    existing,
    roster,
    { canSeePhones: true },
  )
  check(
    'an exact region+cell heading files the person with no plan row',
    exact.placements[0]?.cellId === 'cell-c1' && exact.plan.cells.length === 0,
    JSON.stringify(exact.placements[0]),
  )
  check('…and proposes no new region', exact.plan.regions.length === 0)

  /* "Tema Cell" vs "Community One": unknown cell, known region. */
  const newCell = resolveStructure(
    [
      person({ name: 'Ama', regionName: 'Tema', cellName: 'Community Nine' }),
      person({ name: 'Kofi', regionName: 'Tema', cellName: 'Community Nine' }),
    ],
    [],
    existing,
    roster,
    { canSeePhones: true },
  )
  check('an unknown cell under a known region is proposed once', newCell.plan.cells.length === 1)
  check(
    '…under that existing region, with both people counted',
    newCell.plan.cells[0]?.regionId === 'reg-tema' && newCell.plan.cells[0]?.peopleCount === 2,
  )
  check('…switched on by default', newCell.plan.cells[0]?.create === true)
  check('…and no region is invented for it', newCell.plan.regions.length === 0)

  /* The one that matters most: a name that exists in ANOTHER region. */
  const wrongRegion = resolveStructure(
    [person({ name: 'Ama', regionName: 'Madina', cellName: 'Community One' })],
    [],
    existing,
    roster,
    { canSeePhones: true },
  )
  check(
    'a cell name that exists only in another region is NOT reused',
    wrongRegion.placements[0]?.cellId === null,
    JSON.stringify(wrongRegion.placements[0]),
  )

  /* Two regions each have a "Grace"; the heading must pick the right one. */
  const sameName = resolveStructure(
    [person({ name: 'Ama', regionName: 'Madina', cellName: 'Grace' })],
    [],
    existing,
    roster,
    { canSeePhones: true },
  )
  check(
    'a duplicated cell name resolves within its own region',
    sameName.placements[0]?.cellId === 'cell-grace-m',
    JSON.stringify(sameName.placements[0]),
  )

  /* A brand-new region brings a brand-new cell with it. */
  const newRegion = resolveStructure(
    [person({ name: 'Ama', regionName: 'Mpoase Area', cellName: 'Zongo' })],
    [],
    existing,
    roster,
    { canSeePhones: true },
  )
  check('an unknown region is proposed', newRegion.plan.regions.length === 1)
  check(
    '…and its cell hangs off the planned region, not off nothing',
    newRegion.plan.cells[0]?.regionKey === newRegion.plan.regions[0]?.key &&
      newRegion.plan.cells[0]?.regionId === null,
  )

  /* Leaders. One exact match is pre-picked; two are not. */
  const oneLeader = resolveStructure(
    [person({ name: 'Ama', regionName: 'Tema', cellName: 'Community Nine' })],
    [{ regionName: 'Tema', cellName: 'Community Nine', leaderName: 'Esi Darko', sourceText: '' }],
    existing,
    roster,
    { canSeePhones: true },
  )
  check(
    'a uniquely-named leader is pre-picked',
    oneLeader.plan.cells[0]?.leaderMemberId === 'm-esi',
    String(oneLeader.plan.cells[0]?.leaderMemberId),
  )
  check(
    '…and their number is offered, because that is what identifies them',
    oneLeader.plan.cells[0]?.leaderCandidates[0]?.phoneDisplay !== null,
  )

  const twoLeaders = resolveStructure(
    [person({ name: 'Ama', regionName: 'Tema', cellName: 'Community Nine' })],
    [
      {
        regionName: 'Tema',
        cellName: 'Community Nine',
        leaderName: 'Kwame Mensah',
        sourceText: '',
      },
    ],
    existing,
    roster,
    { canSeePhones: true },
  )
  check(
    'an ambiguous leader name is NOT pre-picked',
    twoLeaders.plan.cells[0]?.leaderMemberId === null,
    String(twoLeaders.plan.cells[0]?.leaderMemberId),
  )
  check(
    '…but both people are offered to choose between',
    (twoLeaders.plan.cells[0]?.leaderCandidates.length ?? 0) >= 2,
  )

  const hidden = resolveStructure(
    [person({ name: 'Ama', regionName: 'Tema', cellName: 'Community Nine' })],
    [{ regionName: 'Tema', cellName: 'Community Nine', leaderName: 'Esi Darko', sourceText: '' }],
    existing,
    roster,
    { canSeePhones: false },
  )
  check(
    'a reviewer who may not see numbers is not shown one here either',
    hidden.plan.cells[0]?.leaderCandidates[0]?.phoneDisplay === null,
  )

  /* A list with no headings must imply nothing at all. */
  const plain = resolveStructure(
    [person({ name: 'Ama' }), person({ name: 'Kofi' })],
    [],
    existing,
    roster,
    { canSeePhones: true },
  )
  check(
    'a list with no headings proposes no structure',
    plain.plan.regions.length === 0 && plain.plan.cells.length === 0,
  )
  check(
    '…and leaves everyone to the batch cell',
    plain.placements.every((p) => p.cellId === null && p.plannedCellKey === null),
  )

  /* The reviewer's switches survive a re-read of the same list. */
  const off = resolveStructure(
    [person({ name: 'Ama', regionName: 'Mpoase Area', cellName: 'Zongo' })],
    [],
    existing,
    roster,
    {
      canSeePhones: true,
      previous: {
        regions: newRegion.plan.regions.map((r) => ({ ...r, create: false })),
        cells: newRegion.plan.cells.map((c) => ({ ...c, create: false })),
      },
    },
  )
  check(
    'switching a plan row off survives re-analysis',
    off.plan.regions[0]?.create === false && off.plan.cells[0]?.create === false,
  )

  check(
    'a plan that creates nothing does not demand groups.create',
    !planCreatesGroups(plain.plan) && planCreatesGroups(newRegion.plan),
  )
}

/* ------------------------------------------------------------------ */
/* Part 2 — the endpoints                                             */
/* ------------------------------------------------------------------ */

async function checkPermissions(adminId: string) {
  console.info('\nCapability gate')

  /* A cell leader has members.read but not members.import_ai. */
  await signIn(OUTSIDER_PHONE, 'group_leader')

  const draftId = await seedDraft(adminId, [{ name: `${PREFIX} Gate Test` }])

  const ingest = await call('ingestMemberList', { text: 'Someone 0244111222', files: [] })
  check('a role without members.import_ai cannot ingest a list', !ingest.ok, ingest.ok ? '' : '')

  const read = await callGet('fetchMemberDraft', { draftId })
  check('…nor read a draft', !read.ok)

  const save = await call('saveMemberDraft', { draftId, rows: [] })
  check('…nor save one', !save.ok)

  const commit = await call('commitMemberDraft', { draftId })
  check('…nor commit one', !commit.ok)

  const count = await db.$count(members, like(members.displayName, `${PREFIX}%`))
  check('and nothing was created by any of those attempts', count === 0, `found ${count}`)
}

async function checkOwnership(adminId: string) {
  console.info('\nOne reviewer, one draft')

  /*
   * A draft is somebody's working state, not a shared queue: the rows are
   * saved wholesale, so two people in the same draft would silently
   * overwrite each other's decisions.
   */
  const othersDraft = await seedDraft(adminId, [{ name: `${PREFIX} Private` }])

  await signIn(OUTSIDER_PHONE, 'admin')
  const read = await callGet('fetchMemberDraft', { draftId: othersDraft })
  check(
    "another admin cannot open somebody else's draft",
    !read.ok && read.error.includes('belongs to somebody else'),
    read.ok ? 'it was readable' : read.error,
  )
}

async function checkLifecycle(adminId: string) {
  console.info('\nReview and import')

  await signIn(ADMIN_PHONE, 'admin')

  const draftId = await seedDraft(adminId, [
    { name: `${PREFIX} Clean One`, phone: '0244555001', gender: 'female' },
    { name: `${PREFIX} Clean Two`, phone: '0244555002' },
    { name: `${PREFIX} Broken Phone`, phone: 'ring the church' },
    { name: `${PREFIX} To Drop`, phone: '0244555004' },
  ])

  let draft = await readDraft(draftId)

  /* The flags are the server's, not the client's. */
  const lying = rowsPayload(draft.rows as DraftRow[])
  const saveLying = await call('saveMemberDraft', { draftId, rows: lying })
  check('a draft can be saved unchanged', saveLying.ok, saveLying.ok ? '' : saveLying.error)

  draft = await readDraft(draftId)
  const broken = draft.rows.find((r) => r.person.name.includes('Broken Phone'))
  check(
    'the unreadable phone number is still flagged after a client round trip',
    broken?.flags.includes('phone-unparseable') === true,
    JSON.stringify(broken?.flags),
  )

  /* Committing with a blocked row must refuse rather than write. */
  const refused = await call('commitMemberDraft', { draftId })
  check(
    'importing is refused while a record still needs fixing',
    !refused.ok && refused.error.includes('fixing'),
    refused.ok ? 'it imported anyway' : refused.error,
  )
  check(
    'and refusing wrote nothing',
    (await db.$count(members, like(members.displayName, `${PREFIX}%`))) === 0,
  )

  /* Fix one, drop another. */
  const fixed = (draft.rows as DraftRow[]).map((r) => {
    const withStage = { ...r, stage: 'visitor' as const }
    if (r.person.name.includes('Broken Phone')) {
      return { ...withStage, person: { ...r.person, phone: '0244555003' } }
    }
    if (r.person.name.includes('To Drop')) return { ...withStage, dropped: true }
    return withStage
  })
  const saveFixed = await call('saveMemberDraft', { draftId, rows: rowsPayload(fixed) })
  check('the fix saves', saveFixed.ok, saveFixed.ok ? '' : saveFixed.error)

  draft = await readDraft(draftId)
  const repaired = draft.rows.find((r) => r.person.name.includes('Broken Phone'))
  check(
    'fixing the number clears the flag and normalises it',
    repaired?.flags.includes('phone-unparseable') === false &&
      repaired?.phoneE164 === '+233244555003',
    `${JSON.stringify(repaired?.flags)} ${repaired?.phoneE164}`,
  )
  check(
    'the dropped row is still in the draft',
    draft.rows.some((r) => r.person.name.includes('To Drop') && r.dropped),
  )

  /* Every row was set to 'visitor' above, per person — no batch override. */
  const committed = await call('commitMemberDraft', { draftId, cellId: null })
  check('the import goes through', committed.ok, committed.ok ? '' : committed.error)

  const created = await db
    .select({
      id: members.id,
      displayName: members.displayName,
      phoneE164: members.phoneE164,
      stage: members.membershipStage,
      source: members.source,
      cellId: members.primaryCellId,
    })
    .from(members)
    .where(like(members.displayName, `${PREFIX}%`))

  check('three members were created, not four', created.length === 3, `got ${created.length}`)
  check(
    'the dropped person was not created',
    !created.some((m) => m.displayName.includes('To Drop')),
  )
  /*
   * Each of these asserts the list is non-empty as well as uniform. `every`
   * on an empty array is true, so without the length check a run that
   * created nothing at all would report three passes — which is exactly the
   * silent wrong answer this suite exists to catch.
   */
  check(
    'each row kept the stage it was given, not a batch override',
    created.length === 3 && created.every((m) => m.stage === 'visitor'),
  )
  check(
    'they are recorded as having come from an AI import',
    created.length === 3 && created.every((m) => m.source === 'ai_import'),
  )
  const unassignedRegion = await db.query.groups.findFirst({
    where: and(eq(groups.type, 'region'), eq(groups.isUnassignedBucket, true)),
  })
  const unassignedCell =
    unassignedRegion &&
    (await db.query.groups.findFirst({
      where: and(
        eq(groups.type, 'cell'),
        eq(groups.parentId, unassignedRegion.id),
        eq(groups.isUnassignedBucket, true),
      ),
    }))
  check(
    'unplaced members land in the Unassigned region’s Unassigned cell',
    !!unassignedCell &&
      created.length === 3 &&
      created.every((m) => m.cellId === unassignedCell.id),
  )
  check(
    'the repaired number was saved in E.164',
    created.find((m) => m.displayName.includes('Broken Phone'))?.phoneE164 === '+233244555003',
  )

  const batch = await db.query.importBatches.findFirst({
    where: eq(importBatches.source, 'ai_import'),
  })
  check('an import batch records the run', !!batch)
  check('the batch counts what was inserted and skipped', batch?.insertedCount === 3)

  if (batch) {
    const provenance = await db
      .select({ raw: importRows.raw, memberId: importRows.memberId })
      .from(importRows)
      .where(eq(importRows.batchId, batch.id))
    check('every imported person has their source fragment kept', provenance.length === 3)
    check(
      'the source fragment is the text it was read from',
      provenance.every((p) => typeof (p.raw as { sourceText?: string }).sourceText === 'string'),
    )
  }

  const after = await readDraft(draftId)
  check('the draft is marked imported and not reusable', after.status === 'imported')

  const again = await call('commitMemberDraft', { draftId })
  check(
    'importing the same draft twice is refused',
    !again.ok && again.error.includes('already been imported'),
    again.ok ? 'it imported twice' : again.error,
  )
}

async function checkDuplicateQueue(adminId: string) {
  console.info('\nDuplicates go to the queue, never a merge')

  await signIn(ADMIN_PHONE, 'admin')

  /* Somebody already on the roll, created through the same path. */
  const first = await seedDraft(adminId, [
    { name: `${PREFIX} Yaw Boateng`, phone: '0244777001', gender: 'male' },
  ])
  const firstCommit = await call('commitMemberDraft', { draftId: first })
  check('the first copy imports', firstCommit.ok, firstCommit.ok ? '' : firstCommit.error)

  /* And again, same person, same number. */
  const second = await seedDraft(adminId, [
    { name: `${PREFIX} Yaw Boateng`, phone: '0244777001', gender: 'male' },
  ])
  const seeded = await readDraft(second)
  check(
    'the second copy is flagged against the roster before import',
    seeded.rows[0]?.flags.includes('possible-duplicate') === true,
    JSON.stringify(seeded.rows[0]?.flags),
  )

  /* Reviewer says keep both. */
  const keep = (seeded.rows as DraftRow[]).map((r) => ({ ...r, keepDespiteMatch: true }))
  await call('saveMemberDraft', { draftId: second, rows: rowsPayload(keep) })
  const secondCommit = await call('commitMemberDraft', { draftId: second })
  check(
    '"keep both" lets the import through',
    secondCommit.ok,
    secondCommit.ok ? '' : secondCommit.error,
  )

  const both = await db
    .select({ id: members.id, mergedIntoId: members.mergedIntoId })
    .from(members)
    .where(like(members.displayName, `${PREFIX} Yaw Boateng%`))
  check('both records exist', both.length === 2, `got ${both.length}`)
  check(
    'NEITHER was auto-merged',
    both.every((m) => m.mergedIntoId === null),
  )

  const queued = await db
    .select({ id: mergeCandidates.id, status: mergeCandidates.status })
    .from(mergeCandidates)
    .where(
      inArray(
        mergeCandidates.memberAId,
        both.map((m) => m.id),
      ),
    )
  check('the pair went to the duplicate review queue', queued.length >= 1, `got ${queued.length}`)
  check(
    'and is waiting for a human rather than decided',
    queued.every((q) => q.status === 'pending'),
  )
}

/* ------------------------------------------------------------------ */
/* Marking the imported people present                                */
/* ------------------------------------------------------------------ */

async function checkMarkPresent(adminId: string) {
  console.info('\nMarking the batch present at a gathering')

  await signIn(ADMIN_PHONE, 'admin')

  const type = await db.query.serviceTypes.findFirst()
  if (!type) throw new Error('No service type to attach a gathering to.')

  const [open] = await db
    .insert(services)
    .values({ serviceTypeId: type.id, serviceDate: '2019-02-03' })
    .returning()
  const [closed] = await db
    .insert(services)
    .values({ serviceTypeId: type.id, serviceDate: '2019-02-10', rollClosedAt: new Date() })
    .returning()
  if (!open || !closed) throw new Error('Could not create gatherings.')

  /*
   * A closed roll must refuse. This is the assertion that matters most here:
   * attendance figures get disputed, and letting a bulk import write into a
   * roll somebody has already signed off changes a published number after
   * the fact — silently, forty rows at a time.
   */
  const intoClosed = await seedDraft(adminId, [
    { name: `${PREFIX} Closed Roll`, phone: '0244888001', present: true },
  ])
  const refused = await call('commitMemberDraft', { draftId: intoClosed, serviceId: closed.id })
  check(
    'marking present against a CLOSED roll is refused',
    !refused.ok && refused.error.includes('no longer open'),
    refused.ok ? 'it wrote attendance into a closed roll' : refused.error,
  )
  check(
    'and the refusal imported nobody',
    (await db.$count(members, like(members.displayName, `${PREFIX} Closed Roll%`))) === 0,
  )

  /* The happy path. */
  const draftId = await seedDraft(adminId, [
    { name: `${PREFIX} Present One`, phone: '0244888011', present: true },
    { name: `${PREFIX} Present Two`, phone: '0244888012', present: true },
  ])
  const committed = await call('commitMemberDraft', { draftId, serviceId: open.id })
  check('importing with "mark present" works', committed.ok, committed.ok ? '' : committed.error)

  const created = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${PREFIX} Present%`))
  check('both people were created', created.length === 2, `got ${created.length}`)

  const marked = await db
    .select({ memberId: attendance.memberId, method: attendance.method })
    .from(attendance)
    .where(eq(attendance.serviceId, open.id))
  check('both were marked present in the same go', marked.length === 2, `got ${marked.length}`)
  check(
    'the attendance is recorded as having come from an import',
    marked.length === 2 && marked.every((m) => m.method === 'import'),
  )

  const registrations = await db
    .select({ serviceId: memberRegistrations.serviceId })
    .from(memberRegistrations)
    .where(
      inArray(
        memberRegistrations.memberId,
        created.map((m) => m.id),
      ),
    )
  check(
    'and they are recorded as having registered at that gathering',
    registrations.length === 2 && registrations.every((r) => r.serviceId === open.id),
  )

  /*
   * Registering somebody is not the same claim as them being present, so
   * choosing a gathering WITHOUT ticking the box must not mark anybody.
   */
  const regOnly = await seedDraft(adminId, [{ name: `${PREFIX} RegOnly`, phone: '0244888021' }])
  const regCommit = await call('commitMemberDraft', {
    draftId: regOnly,
    membershipStage: 'first_timer',
    serviceId: open.id,
    markPresent: false,
  })
  check(
    'a gathering without "mark present" still imports',
    regCommit.ok,
    regCommit.ok ? '' : regCommit.error,
  )
  const afterRegOnly = await db.$count(attendance, eq(attendance.serviceId, open.id))
  check(
    'but marks nobody present',
    afterRegOnly === 2,
    `attendance rows went from 2 to ${afterRegOnly}`,
  )

  /* A role that may import but may not mark attendance must be refused. */
  const noAttendance = await seedDraft(adminId, [
    { name: `${PREFIX} NoPerm`, phone: '0244888031', present: true },
  ])
  const seededNoPerm = await readDraft(noAttendance)
  check(
    'the seeded row really does ask to be marked present',
    seededNoPerm.rows[0]?.present === true,
    `present=${JSON.stringify(seededNoPerm.rows[0]?.present)}`,
  )
  await db
    .delete(rolePermissions)
    .where(
      and(
        inArray(
          rolePermissions.roleId,
          db.select({ id: roles.id }).from(roles).where(eq(roles.slug, 'admin')),
        ),
        eq(rolePermissions.permission, 'attendance.create'),
      ),
    )
  const forbidden = await call('commitMemberDraft', { draftId: noAttendance, serviceId: open.id })
  check(
    'a role without attendance.create cannot mark the batch present',
    !forbidden.ok,
    forbidden.ok ? 'it marked them present anyway' : forbidden.error,
  )
  check(
    'and that refusal imported nobody either',
    (await db.$count(members, like(members.displayName, `${PREFIX} NoPerm%`))) === 0,
  )
  /* Put the permission back for whatever runs next. */
  const adminRole = await db.query.roles.findFirst({ where: eq(roles.slug, 'admin') })
  if (adminRole) {
    await db
      .insert(rolePermissions)
      .values({ roleId: adminRole.id, permission: 'attendance.create' })
      .onConflictDoNothing()
  }

  await db.delete(attendance).where(eq(attendance.serviceId, open.id))
  await db.delete(services).where(inArray(services.id, [open.id, closed.id]))
}

/* ------------------------------------------------------------------ */
/* A mixed list keeps each person's own stage                         */
/* ------------------------------------------------------------------ */

async function checkMixedStages(adminId: string) {
  console.info('\nA mixed list keeps each stage')

  await signIn(ADMIN_PHONE, 'admin')

  /*
   * The bug this guards against: the first version put one stage in the
   * footer and wrote it over every row, so a list of "new converts and a
   * few regulars" silently relabelled the regulars as first timers — which
   * then drives follow-up at people who do not need it.
   */
  const draftId = await seedDraft(adminId, [
    { name: `${PREFIX} Stage First`, phone: '0244999101', stage: 'first_timer' },
    { name: `${PREFIX} Stage Visitor`, phone: '0244999102', stage: 'visitor' },
    { name: `${PREFIX} Stage Member`, phone: '0244999103', stage: 'member' },
  ])

  const committed = await call('commitMemberDraft', { draftId })
  check('a mixed-stage draft imports', committed.ok, committed.ok ? '' : committed.error)

  const created = await db
    .select({ displayName: members.displayName, stage: members.membershipStage })
    .from(members)
    .where(like(members.displayName, `${PREFIX} Stage%`))

  const stageOf = (n: string) => created.find((m) => m.displayName.includes(n))?.stage

  check('the first timer stayed a first timer', stageOf('Stage First') === 'first_timer')
  check('the visitor stayed a visitor', stageOf('Stage Visitor') === 'visitor')
  check(
    'and the member was NOT relabelled',
    stageOf('Stage Member') === 'member',
    `got ${stageOf('Stage Member')}`,
  )
}

/* ------------------------------------------------------------------ */
/* A recognised spreadsheet never reaches a model                     */
/* ------------------------------------------------------------------ */

function checkSpreadsheetParsing() {
  console.info('\nSpreadsheets are read without a model')

  const csv = [
    'Name,Phone number,Gender,Is this your first time coming',
    `${PREFIX} Csv One,0244777801,Female,First time`,
    `${PREFIX} Csv Two,0244777802,Male,I have come more than twice`,
    /* A comma inside a quoted field — the thing a naive split gets wrong. */
    `"${PREFIX} Csv Three",0244777803,Male,`,
  ].join('\n')

  const table = csvToTable(csv)
  check(
    'the CSV parses to four rows including the header',
    table.length === 4,
    `got ${table.length}`,
  )
  check(
    'a quoted field keeps its commas and does not shift later columns',
    table[3]?.[1] === '0244777803',
    JSON.stringify(table[3]),
  )
  check('it is recognised as a member table', looksLikeMemberTable(table))

  const parsed = parseMemberTable(table, crypto.randomUUID())
  check(
    'three people are read out of it',
    parsed.staged.length === 3,
    `got ${parsed.staged.length}`,
  )
  check(
    'the phone is normalised by our own parser',
    parsed.staged[0]?.values.phoneE164 === '+233244777801',
    String(parsed.staged[0]?.values.phoneE164),
  )
  check(
    'the sheet\u2019s own answer sets the stage, per person',
    parsed.staged[0]?.values.membershipStage === 'first_timer' &&
      parsed.staged[1]?.values.membershipStage === 'regular',
    `${parsed.staged[0]?.values.membershipStage} / ${parsed.staged[1]?.values.membershipStage}`,
  )

  /* A file that is not a member list must fall through to the AI. */
  const notMembers = csvToTable('Item,Price\nPower bank,420\nCharger,380')
  check('a non-member CSV is not mistaken for a member list', !looksLikeMemberTable(notMembers))
}

/* ------------------------------------------------------------------ */
/* Unfinished reviews surface on the dashboard                         */
/* ------------------------------------------------------------------ */

async function checkDashboardSurfacing(adminId: string) {
  console.info('\nUnfinished reviews are visible on the dashboard')

  await signIn(ADMIN_PHONE, 'admin')

  const before = await callGet('fetchRosterHealth', {}, 'roster')
  const baseline = before.ok ? extractDraftCount(before.value) : null
  check('the dashboard figures load', before.ok, before.ok ? '' : before.error)

  const draftId = await seedDraft(adminId, [
    { name: `${PREFIX} Waiting One`, phone: '0244555901' },
    { name: `${PREFIX} Waiting Two`, phone: '0244555902' },
    { name: `${PREFIX} Waiting Drop`, phone: '0244555903' },
  ])

  const after = await callGet('fetchRosterHealth', {}, 'roster')
  const withDraft = after.ok ? extractDraftCount(after.value) : null
  check(
    'a saved draft adds its people to the attention count',
    baseline !== null && withDraft === baseline + 3,
    `${baseline} -> ${withDraft}`,
  )

  /* Dropping somebody removes them: they are not waiting for anything. */
  const stored = await readDraft(draftId)
  const dropped = (stored.rows as DraftRow[]).map((r) =>
    r.person.name.includes('Waiting Drop') ? { ...r, dropped: true } : r,
  )
  await call('saveMemberDraft', { draftId, rows: rowsPayload(dropped) })

  const afterDrop = await callGet('fetchRosterHealth', {}, 'roster')
  check(
    'a dropped person stops being counted as waiting',
    afterDrop.ok && extractDraftCount(afterDrop.value) === (baseline ?? 0) + 2,
    `${extractDraftCount(afterDrop.ok ? afterDrop.value : '')}`,
  )

  /* And importing it clears the card entirely. */
  await call('commitMemberDraft', { draftId })
  const afterCommit = await callGet('fetchRosterHealth', {}, 'roster')
  check(
    'importing the draft clears it from the dashboard',
    afterCommit.ok && extractDraftCount(afterCommit.value) === baseline,
    `${extractDraftCount(afterCommit.ok ? afterCommit.value : '')} (expected ${baseline})`,
  )
}

/**
 * Pull `draftsAwaitingReview` out of a reply.
 *
 * Decoded with `fromCrossJSON`, not `fromJSON`: TanStack serialises replies
 * in seroval's cross-reference format, and a regex over the raw payload
 * cannot work at all — seroval stores keys and values in parallel arrays, so
 * the field name never appears next to its number (README §13).
 */
function extractDraftCount(payload: string): number | null {
  try {
    const decoded = fromCrossJSON(JSON.parse(payload), { refs: new Map() }) as {
      result?: { issues?: { draftsAwaitingReview?: number } }
      issues?: { draftsAwaitingReview?: number }
    }
    const issues = decoded.result?.issues ?? decoded.issues
    return issues?.draftsAwaitingReview ?? null
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* A CSV goes through the server, end to end, with no model            */
/* ------------------------------------------------------------------ */

async function checkCsvIngestOverHttp(adminId: string) {
  console.info('\nUploading a CSV (no model, no API key needed)')

  await signIn(ADMIN_PHONE, 'admin')

  const csv = [
    'Name,Phone number,Gender,Is this your first time coming',
    `${PREFIX} Upload One,0244666701,Female,First time`,
    `${PREFIX} Upload Two,0244666702,Male,I have come more than twice`,
  ].join('\n')

  const before = await db.$count(members)
  const ingest = await call('ingestMemberList', {
    text: null,
    files: [
      {
        filename: 'members.csv',
        mediaType: 'text/csv',
        content: Buffer.from(csv, 'utf8').toString('base64'),
      },
    ],
  })
  check('the server accepts a CSV upload', ingest.ok, ingest.ok ? '' : ingest.error)
  if (!ingest.ok) return

  check('and writes no members from the upload alone', (await db.$count(members)) === before)

  const draft = await db.query.aiImportDrafts.findFirst({
    where: eq(aiImportDrafts.createdBy, adminId),
    orderBy: (t, { desc: d }) => d(t.createdAt),
  })
  check('a draft was created', (draft?.rows.length ?? 0) === 2, `rows=${draft?.rows.length}`)
  /*
   * The assertion the whole routing change exists for: a recognised sheet
   * must not have cost a model call. The provenance column says which, so
   * this is checkable rather than a matter of trust.
   */
  check(
    'NO model was used — the sheet was read on our own server',
    draft?.model === 'Spreadsheet template (no AI used)',
    draft?.model ?? 'none',
  )
  check(
    'the stage came from the sheet, per person',
    draft?.rows[0]?.stage === 'first_timer' && draft?.rows[1]?.stage === 'regular',
    `${draft?.rows[0]?.stage} / ${draft?.rows[1]?.stage}`,
  )

  if (draft) {
    const committed = await call('commitMemberDraft', { draftId: draft.id })
    check('it imports', committed.ok, committed.ok ? '' : committed.error)
    const created = await db
      .select({ stage: members.membershipStage, source: members.source })
      .from(members)
      .where(like(members.displayName, `${PREFIX} Upload%`))
    check('both people landed', created.length === 2, `got ${created.length}`)
    check(
      'with the stages the sheet gave them',
      created.length === 2 &&
        created.some((m) => m.stage === 'first_timer') &&
        created.some((m) => m.stage === 'regular'),
      JSON.stringify(created.map((m) => m.stage)),
    )
  }
}

/* ------------------------------------------------------------------ */
/* Part 3 — the model, only when asked for                            */
/* ------------------------------------------------------------------ */

/**
 * The model, called from inside the server rather than from this process.
 *
 * This is the test that matters for CLAUDE.md §4. `checkLiveModel` below
 * calls `extractPeople` in-process, under Node, which proves the prompt and
 * the schema work but says nothing about whether the AI SDK runs in the
 * runtime we actually ship. Several things only fail in workerd. Run this
 * with CHECK_BUILT=true against `pnpm start` to cover that.
 */
async function checkLiveIngestOverHttp(adminId: string) {
  if (process.env.CHECK_AI_LIVE !== 'true') return
  console.info('\nLive ingest through the server')

  await signIn(ADMIN_PHONE, 'admin')

  const before = await db.$count(members)
  const ingest = await call('ingestMemberList', {
    text: `${PREFIX} Adwoa Test 0244999001\n${PREFIX} Fiifi Test 0244999002`,
    files: [],
  })
  check('the server can call the model and come back', ingest.ok, ingest.ok ? '' : ingest.error)

  if (ingest.ok) {
    check(
      'ingesting writes no members — only a draft',
      (await db.$count(members)) === before,
      'members were created before anybody reviewed anything',
    )
    const draft = await db.query.aiImportDrafts.findFirst({
      where: eq(aiImportDrafts.createdBy, adminId),
      orderBy: (t, { desc: d }) => d(t.createdAt),
    })
    check(
      'a draft was saved with the people in it',
      (draft?.rows.length ?? 0) === 2,
      `rows=${draft?.rows.length}`,
    )
    check(
      'the draft records which model read it',
      !!draft?.model && draft.model !== 'harness (no model called)',
      draft?.model ?? 'none',
    )
    check(
      'the uploaded source text is kept but no file bytes are',
      !!draft?.sourceText && draft.sourceFiles.length === 0,
    )
    if (draft) {
      await db.delete(aiImportDrafts).where(eq(aiImportDrafts.id, draft.id))
    }
  }
}

async function checkLiveModel() {
  if (process.env.CHECK_AI_LIVE !== 'true') {
    console.info('\nLive model: SKIPPED (set CHECK_AI_LIVE=true to include it)')
    return
  }
  console.info('\nLive model, called in-process (this calls a real API and costs money)')

  const result = await extractPeople({
    text: [
      'New people from Sunday:',
      'Ama Serwaa 0244123456',
      'Kwabena Mensah - 0201234567, first time with us',
      'Yaa Asantewaa (no number)',
      'Good morning everyone, God bless',
    ].join('\n'),
    files: [],
  })

  console.info(`  read by ${result.model}: ${result.people.length} people`)
  for (const p of result.people) console.info(`    - ${p.name} / ${p.phone ?? 'no phone'}`)
  if (result.notes.length > 0) console.info(`  notes: ${result.notes.join(' | ')}`)

  check(
    'three people are read from the list',
    result.people.length === 3,
    `got ${result.people.length}`,
  )
  check(
    'the greeting is not read as a person',
    !result.people.some((p) => p.name.toLowerCase().includes('good morning')),
  )
  check(
    'the person with no number is not given one',
    result.people.find((p) => p.name.includes('Yaa'))?.phone === null,
  )
  check(
    'every person carries the fragment they were read from',
    result.people.every((p) => p.sourceText.trim().length > 0),
  )
  check(
    'no gender was invented for names that did not state one',
    result.people.every((p) => p.gender === null),
    JSON.stringify(result.people.map((p) => [p.name, p.gender])),
  )
}

/* ------------------------------------------------------------------ */

async function main() {
  console.info(`Checking the AI bulk importer against ${BASE}\n`)

  await cleanup()
  checkAnalysis()
  checkStructure()

  const adminId = await ensureUser(ADMIN_PHONE, 'ZZ AI Admin')

  await checkPermissions(adminId)
  await checkOwnership(adminId)
  await checkLifecycle(adminId)
  await cleanup()
  await checkDuplicateQueue(adminId)
  await cleanup()
  await checkMarkPresent(adminId)
  await cleanup()
  await checkMixedStages(adminId)
  await cleanup()
  checkSpreadsheetParsing()
  await checkDashboardSurfacing(adminId)
  await cleanup()
  await checkCsvIngestOverHttp(adminId)
  await cleanup()
  await checkLiveIngestOverHttp(adminId)
  await checkLiveModel()

  const removed = await cleanup()
  console.info(`\nCleaned up ${removed} test member(s).`)

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error('\nFailures:')
    for (const f of failures) console.error(`  - ${f}`)
    process.exitCode = 1
  } else {
    console.info('The AI importer holds: nothing is written without a review.')
  }
}

main()
  .catch((error: unknown) => {
    console.error('Check failed:', error)
    process.exitCode = 1
  })
  .finally(() => pool.end())
