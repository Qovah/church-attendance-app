/**
 * Exercises the spreadsheet import over real HTTP.
 *
 *   pnpm dev                              # in another terminal
 *   pnpm tsx scripts/check-imports.ts
 *
 * For a built workerd server, set CHECK_BUILT=true and BETTER_AUTH_URL.
 * CHECK_IMPORT_FILE optionally checks a private workbook against loopback only.
 * Use an isolated database: this harness clears the duplicate review queue.
 *
 * Builds its own small workbook in memory rather than reading the real
 * membership sheet: that file holds a thousand real people and is gitignored
 * for exactly that reason, so a test must not depend on it being present.
 *
 * What is asserted is the part that would be expensive to get wrong:
 *
 *   - the capability gate, because `importMembers` is a publicly POST-able
 *     endpoint and it creates members;
 *   - that a dry run writes nothing;
 *   - that a row with a broken phone number is still imported, because the
 *     rule is that a person is never discarded for bad data;
 *   - that a duplicate goes to the review queue and is never merged.
 */
import 'dotenv/config'
import { globSync, readFileSync } from 'node:fs'
import ExcelJS from 'exceljs'
import { eq, like } from 'drizzle-orm'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import {
  importBatches,
  importRows,
  members,
  mergeCandidates,
  user as userTable,
} from '../src/db/schema'
import { auth, syntheticEmailForPhone } from '../src/lib/auth'
import { assignRoleBySlug } from './harness-roles'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'
const ADMIN_PHONE = '+233240000071'
const PREFIX = 'zzcheck-import'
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

async function call(name: string, data: unknown, file = 'imports'): Promise<CallResult> {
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

async function signIn(slug: string) {
  const email = syntheticEmailForPhone(ADMIN_PHONE)
  const ctx = await auth.$context
  let account = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (!account) {
    await ctx.internalAdapter.createUser(
      {
        name: 'ZZ Import Admin',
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

  const res = await fetch(`${BASE}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: ADMIN_PHONE, password: HARNESS_PASSWORD }),
  })
  if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`)
  cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('No session cookie returned.')

  /*
   * Load the Members page once, signed in.
   *
   * `importMembers` reaches the module graph through the import dialog, which
   * only that route imports — and in dev, Vite transforms a module the first
   * time something asks for it. Without this the server function is not
   * registered yet and every call here comes back "Invalid server function
   * ID", which looks exactly like a capability check passing.
   */
  await fetch(`${BASE}/members`, { headers: { Cookie: cookie } })
}

/**
 * The columns the importer looks for, in the wording the real form uses. The
 * importer matches on a substring, so these must stay recognisable.
 */
const HEADERS = [
  'Timestamp',
  'Full Name',
  'Phone number',
  'WhatsApp number',
  'Gender',
  'Month of birth',
  'What is your age group',
  'Residential address',
  'Digital Address',
  'Marital Status',
  'What is your employment or academic status',
  'Level of education',
  'What is your field of study',
  'What is your job title',
  'Which industry',
  'Describe your business or services',
  'What skills that you have',
  'Who invited you to the church',
  'What is your current status',
  'Is this your first time coming',
]

async function buildSheet(rows: string[][]): Promise<string> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Form Responses 1')
  sheet.addRow(HEADERS)
  for (const row of rows) sheet.addRow(row)
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer).toString('base64')
}

function row(name: string, phone: string, gender = 'Male', month = 'March'): string[] {
  return [
    '2026-01-01',
    name,
    phone,
    '',
    gender,
    month,
    '25 to 34',
    'Dansoman',
    '',
    'Single',
    'Employed',
    '',
    '',
    'Nurse',
    'Healthcare',
    '',
    '',
    '',
    'Member',
    'No',
  ]
}

async function cleanup() {
  const mine = await db
    .select({ id: members.id })
    .from(members)
    .where(like(members.displayName, `${PREFIX}%`))
  const ids = mine.map((m) => m.id)
  if (ids.length > 0) {
    await db.delete(mergeCandidates)
    for (const id of ids) {
      await db.delete(importRows).where(eq(importRows.memberId, id))
      await db.delete(members).where(eq(members.id, id))
    }
  }
  await db.delete(importBatches).where(like(importBatches.filename, `${PREFIX}%`))
  const email = syntheticEmailForPhone(ADMIN_PHONE)
  const account = await db.query.user.findFirst({ where: eq(userTable.email, email) })
  if (account) await db.delete(userTable).where(eq(userTable.id, account.id))
  return ids.length
}

async function main() {
  console.info(`Checking the spreadsheet import against ${BASE}\n`)
  await cleanup()
  await signIn('admin')

  const before = await db.$count(members)

  /* --- the capability gate -------------------------------------------- */
  await signIn('group_leader')
  const asLeader = await call('importMembers', {
    filename: `${PREFIX}-denied.xlsx`,
    content: await buildSheet([row(`${PREFIX} Denied`, '0240000001')]),
    dryRun: false,
  })
  /*
   * Asserts the REASON, not just the refusal. An unregistered server function
   * also fails, with "Invalid server function ID" — which would let this pass
   * while the capability check was never reached. That happened while writing
   * this suite.
   */
  check(
    'a cell leader cannot import members (needs imports.create)',
    !asLeader.ok && asLeader.error.toLowerCase().includes('permission'),
    asLeader.ok ? 'a cell leader imported a roster' : asLeader.error,
  )
  check(
    'and the roll is untouched',
    (await db.$count(members)) === before,
    'members were created by a refused import',
  )

  await signIn('admin')

  /* --- a dry run writes nothing --------------------------------------- */
  const dry = await call('importMembers', {
    filename: `${PREFIX}-dry.xlsx`,
    content: await buildSheet([
      row(`${PREFIX} Dry One`, '0240000002'),
      row(`${PREFIX} Dry Two`, '0240000003'),
    ]),
    dryRun: true,
  })
  check('a sheet can be checked before importing', dry.ok, dry.ok ? '' : dry.error)
  check(
    'the check reports what it found',
    dry.ok && dry.value.includes('"parsed"'),
    dry.ok ? dry.value.slice(0, 160) : dry.error,
  )
  check('and writes nothing', (await db.$count(members)) === before, 'a dry run created members')

  /* --- the real thing -------------------------------------------------- */
  const real = await call('importMembers', {
    filename: `${PREFIX}-real.xlsx`,
    content: await buildSheet([
      row(`${PREFIX} Ama Mensah`, '0240000004'),
      /* Deliberately unparseable: this person must still be imported. */
      row(`${PREFIX} Kofi Broken`, 'not a phone number'),
      row(`${PREFIX} Foreign`, '+44 7911 123456'),
      /* Same name, same phone, same month as the first: a duplicate. */
      row(`${PREFIX} Ama Mensah`, '0240000004'),
    ]),
    dryRun: false,
  })
  check('a sheet can be imported', real.ok, real.ok ? '' : real.error)

  const imported = await db
    .select({ id: members.id, displayName: members.displayName, phoneE164: members.phoneE164 })
    .from(members)
    .where(like(members.displayName, `${PREFIX}%`))
  check('every row with a name became a member', imported.length === 4, `got ${imported.length}`)

  check(
    'an international phone survives spreadsheet import',
    imported.find((m) => m.displayName.endsWith('Foreign'))?.phoneE164 === '+447911123456',
  )

  const broken = imported.find((m) => m.displayName.includes('Kofi Broken'))
  check(
    'a row with an unreadable phone number is still imported',
    Boolean(broken),
    'somebody was discarded for bad data',
  )
  check('and their phone is left empty rather than guessed', broken?.phoneE164 === null)

  const rowsKept = broken
    ? await db
        .select({ id: importRows.id, error: importRows.error })
        .from(importRows)
        .where(eq(importRows.memberId, broken.id))
    : []
  check(
    'the problem is recorded against the row',
    rowsKept.some((r) => (r.error ?? '').includes('phone')),
    `got ${rowsKept.map((r) => r.error).join(' | ')}`,
  )

  const candidates = await db.select({ id: mergeCandidates.id }).from(mergeCandidates)
  check(
    'the duplicate went to the review queue',
    candidates.length > 0,
    'no candidate was raised for two identical rows',
  )
  check(
    'and nothing was merged',
    imported.every((m) => m.displayName.length > 0) && imported.length === 4,
    'an import merged records on its own',
  )

  /* --- rubbish in -------------------------------------------------------- */
  const notASheet = await call('importMembers', {
    filename: `${PREFIX}-bad.xlsx`,
    content: Buffer.from('this is not a spreadsheet').toString('base64'),
    dryRun: true,
  })
  check('a file that is not a spreadsheet is refused', !notASheet.ok)

  const wrongColumns = await call('importMembers', {
    filename: `${PREFIX}-wrong.xlsx`,
    content: await (async () => {
      const wb = new ExcelJS.Workbook()
      const s = wb.addWorksheet('Form Responses 1')
      s.addRow(['Name', 'Something else'])
      s.addRow(['Someone', 'x'])
      return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64')
    })(),
    dryRun: true,
  })
  check(
    'a spreadsheet with the wrong columns is refused by name',
    !wrongColumns.ok && wrongColumns.error.toLowerCase().includes('membership sheet'),
    wrongColumns.ok ? 'it was accepted' : wrongColumns.error,
  )

  // Optional local-only regression against the original workbook. It contains
  // member data, so only send it to a loopback test server and never commit it.
  if (process.env.CHECK_IMPORT_FILE) {
    if (!['localhost', '127.0.0.1'].includes(new URL(BASE).hostname)) {
      throw new Error('The original workbook regression requires a local server.')
    }
    const beforeOriginal = await db.$count(members)
    const original = await call('importMembers', {
      filename: 'original-membership.xlsx',
      content: readFileSync(process.env.CHECK_IMPORT_FILE).toString('base64'),
      dryRun: true,
    })
    check(
      'the original membership workbook can be checked without writing',
      original.ok,
      original.ok ? '' : original.error,
    )
    check(
      'checking the original workbook writes no members',
      (await db.$count(members)) === beforeOriginal,
    )
  }

  const removed = await cleanup()
  console.info(`\nCleaned up ${removed} test member(s) and the harness account.`)

  console.info(`\n${passed} passed, ${failures.length} failed.`)
  if (failures.length > 0) {
    console.error('\nFailures:')
    for (const f of failures) console.error(`  - ${f}`)
    process.exitCode = 1
  } else {
    console.info('All import guard rails hold.')
  }
}

main()
  .catch((error: unknown) => {
    console.error('Check failed:', error)
    process.exitCode = 1
  })
  .finally(() => pool.end())
