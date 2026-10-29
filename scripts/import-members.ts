/**
 * One-time import of the GHLC membership spreadsheet.
 *
 *   pnpm import:members -- --file "/path/to/sheet.xlsx" [--dry-run]
 *
 * Design notes:
 *   - Every original row is preserved verbatim in `import_rows`, because
 *     normalisation is lossy and dedupe decisions are judgement calls.
 *   - Rows are never rejected for bad data. A member with an unparseable phone
 *     number is still a real person; the problem is recorded, not the person
 *     discarded.
 *   - NOTHING is auto-merged. Suspected duplicates go to `merge_candidates`
 *     for a human who knows the congregation to adjudicate.
 */
import 'dotenv/config'
import ExcelJS from 'exceljs'
import { eq } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { groups, importBatches, importRows, members, mergeCandidates } from '../src/db/schema'
import { nameMatchKey, nameSimilarity, parseFullName } from '../src/lib/names'
import { parseGhanaPhone } from '../src/lib/phone'

const SHEET_NAME = 'Form Responses 1'

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]

type Args = { file: string; dryRun: boolean; reset: boolean }

function parseArgs(): Args {
  const argv = process.argv.slice(2)
  const fileIndex = argv.indexOf('--file')
  const file = fileIndex >= 0 ? argv[fileIndex + 1] : undefined
  if (!file) {
    throw new Error(
      'Usage: pnpm import:members -- --file "/path/to/sheet.xlsx" [--dry-run] [--reset]',
    )
  }
  return { file, dryRun: argv.includes('--dry-run'), reset: argv.includes('--reset') }
}

function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value) return cellText(value.result as ExcelJS.CellValue)
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText
        .map((r) => r.text)
        .join('')
        .trim()
    }
  }
  return String(value).trim()
}

function mapGender(raw: string): 'male' | 'female' | null {
  const v = raw.trim().toLowerCase()
  if (v.startsWith('m')) return 'male'
  if (v.startsWith('f')) return 'female'
  return null
}

function mapMaritalStatus(
  raw: string,
): 'single' | 'married' | 'divorced' | 'separated' | 'widowed' | null {
  const v = raw.trim().toLowerCase()
  if (v.startsWith('single')) return 'single'
  if (v.startsWith('married')) return 'married'
  if (v.startsWith('divorce')) return 'divorced'
  if (v.startsWith('separat')) return 'separated'
  if (v.startsWith('widow')) return 'widowed'
  return null
}

function mapBirthMonth(raw: string): number | null {
  const idx = MONTHS.indexOf(raw.trim().toLowerCase())
  return idx === -1 ? null : idx + 1
}

/**
 * The sheet is a *membership* submission list, so a blank "first time?" answer
 * means an established member rather than an unknown visitor. Only an explicit
 * answer downgrades the stage.
 */
function mapStage(
  firstTimeAnswer: string,
  currentStatus: string,
): 'first_timer' | 'visitor' | 'regular' | 'member' {
  const ft = firstTimeAnswer.trim().toLowerCase()
  if (ft.startsWith('first')) return 'first_timer'
  if (ft.startsWith('second')) return 'visitor'
  if (ft.includes('more than twice')) return 'regular'
  if (currentStatus.trim().toLowerCase().includes('just visiting')) return 'visitor'
  return 'member'
}

function toDateOnly(value: ExcelJS.CellValue): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10)
  }
  // Excel serial fallback (1900 date system, with the usual 2-day offset).
  if (typeof value === 'number' && value > 20000 && value < 90000) {
    const ms = Math.round((value - 25569) * 86_400_000)
    const d = new Date(ms)
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10)
  }
  return null
}

type StagedMember = {
  sourceRowNumber: number
  raw: Record<string, string>
  values: typeof members.$inferInsert
  problems: string[]
}

async function main() {
  const { file, dryRun, reset } = parseArgs()

  const existing = await db.$count(members)

  if (existing > 0 && reset) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('--reset is refused when NODE_ENV=production.')
    }
    // Development convenience only: lets the import be re-run after a fix to
    // the parsing rules. Cascades through import_rows and merge_candidates.
    console.warn(`--reset: deleting ${existing} existing members and their import history…`)
    await db.delete(mergeCandidates)
    await db.delete(importRows)
    await db.delete(importBatches)
    await db.delete(members)
  } else if (existing > 0) {
    throw new Error(
      `Refusing to import: ${existing} members already exist. This script is for the initial load only. Pass --reset in development to wipe and re-import.`,
    )
  }

  const unassigned = await db.query.groups.findFirst({
    where: eq(groups.isUnassignedBucket, true),
  })
  if (!unassigned) throw new Error('No "Unassigned" cell found. Run `pnpm db:seed` first.')

  console.info(`Reading ${file}…`)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(file)

  const sheet = workbook.getWorksheet(SHEET_NAME)
  if (!sheet) throw new Error(`Sheet "${SHEET_NAME}" not found.`)

  const headerRow = sheet.getRow(1)
  const headers: string[] = []
  headerRow.eachCell({ includeEmpty: true }, (cell, col) => {
    headers[col] = cellText(cell.value)
  })

  const colOf = (needle: string): number => {
    const i = headers.findIndex((h) => h?.toLowerCase().includes(needle.toLowerCase()))
    if (i === -1) throw new Error(`Column matching "${needle}" not found in the sheet.`)
    return i
  }

  const COL = {
    timestamp: colOf('Timestamp'),
    name: colOf('Full Name'),
    phone: colOf('Phone number'),
    whatsapp: colOf('WhatsApp'),
    gender: colOf('Gender'),
    birthMonth: colOf('Month of birth'),
    ageGroup: colOf('age group'),
    address: colOf('Residential address'),
    digitalAddress: colOf('Digital Address'),
    marital: colOf('Marital Status'),
    employment: colOf('employment or academic'),
    education: colOf('Level of education'),
    fieldOfStudy: colOf('field of study'),
    jobTitle: colOf('job title'),
    industry: colOf('industry'),
    business: colOf('business or services'),
    skills: colOf('skills that you have'),
    invitedBy: colOf('invited you to the church'),
    currentStatus: colOf('current status'),
    firstTime: colOf('first time coming'),
  }

  const staged: StagedMember[] = []
  const problemCounts = new Map<string, number>()
  const note = (p: string) => problemCounts.set(p, (problemCounts.get(p) ?? 0) + 1)

  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return

    const get = (col: number) => cellText(row.getCell(col).value)
    const displayName = get(COL.name)
    if (!displayName) {
      note('blank name (row skipped)')
      return
    }

    const raw: Record<string, string> = {}
    for (const [key, col] of Object.entries(COL)) raw[key] = get(col)

    const problems: string[] = []
    const parsedName = parseFullName(displayName)
    if (parsedName.ambiguous) problems.push('name split needs review')

    const phoneRawValue = get(COL.phone)
    const phone = parseGhanaPhone(phoneRawValue)
    if (!phone.ok) {
      if (phone.reason !== 'empty') problems.push(`phone unparseable: ${phone.reason}`)
      note(`phone: ${phone.reason}`)
    } else if (phone.suspicious) {
      problems.push('phone has an unusual prefix')
      note('phone: suspicious prefix')
    }

    const whatsapp = parseGhanaPhone(get(COL.whatsapp))
    const joinedAt = toDateOnly(row.getCell(COL.timestamp).value)

    const profileExtra: Record<string, string> = {}
    const addExtra = (key: string, col: number) => {
      const v = get(col)
      if (v) profileExtra[key] = v
    }
    addExtra('employmentStatus', COL.employment)
    addExtra('educationLevel', COL.education)
    addExtra('fieldOfStudy', COL.fieldOfStudy)
    addExtra('jobTitle', COL.jobTitle)
    addExtra('industry', COL.industry)
    addExtra('businessServices', COL.business)
    addExtra('skills', COL.skills)
    addExtra('currentStatus', COL.currentStatus)
    addExtra('firstTimeAnswer', COL.firstTime)
    // Second number found in a shared cell, e.g. "0268855759/0558126267".
    if (phone.ok && phone.extras.length > 0) {
      profileExtra['alternatePhones'] = phone.extras.join(', ')
      note('phone: second number kept as alternate')
    }

    staged.push({
      sourceRowNumber: rowNumber,
      raw,
      problems,
      values: {
        displayName: parsedName.displayName,
        givenName: parsedName.givenName,
        familyName: parsedName.familyName,
        gender: mapGender(get(COL.gender)),
        birthMonth: mapBirthMonth(get(COL.birthMonth)),
        maritalStatus: mapMaritalStatus(get(COL.marital)),
        ageGroupReported: get(COL.ageGroup) || null,
        ageGroupReportedAt: joinedAt,
        phoneE164: phone.ok ? phone.e164 : null,
        phoneRaw: phoneRawValue || null,
        whatsappE164: whatsapp.ok ? whatsapp.e164 : null,
        residentialAddress: get(COL.address) || null,
        digitalAddress: get(COL.digitalAddress) || null,
        primaryCellId: unassigned.id,
        membershipStage: mapStage(get(COL.firstTime), get(COL.currentStatus)),
        status: 'active',
        invitedByText: get(COL.invitedBy) || null,
        profileExtra,
        joinedAt,
        source: 'spreadsheet_import',
      },
    })
  })

  console.info(`Parsed ${staged.length} rows.`)
  for (const [problem, count] of [...problemCounts].toSorted((a, b) => b[1] - a[1])) {
    console.info(`  ${String(count).padStart(5)}  ${problem}`)
  }

  if (dryRun) {
    console.info('\n--dry-run: nothing written.')
    return
  }

  const [batch] = await db
    .insert(importBatches)
    .values({
      source: 'spreadsheet_import',
      filename: file,
      rowCount: staged.length,
      notes: 'Initial load of the GHLC membership submission sheet.',
    })
    .returning()
  if (!batch) throw new Error('Could not create import batch.')

  const inserted = await db
    .insert(members)
    .values(staged.map((s) => s.values))
    .returning({
      id: members.id,
      displayName: members.displayName,
      phoneE164: members.phoneE164,
      gender: members.gender,
      birthMonth: members.birthMonth,
      residentialAddress: members.residentialAddress,
    })

  await db.insert(importRows).values(
    staged.map((s, i) => ({
      batchId: batch.id,
      sourceRowNumber: s.sourceRowNumber,
      raw: s.raw,
      memberId: inserted[i]?.id ?? null,
      error: s.problems.length > 0 ? s.problems.join('; ') : null,
    })),
  )

  await db
    .update(importBatches)
    .set({ insertedCount: inserted.length, finishedAt: new Date() })
    .where(eq(importBatches.id, batch.id))

  console.info(`\nInserted ${inserted.length} members.`)

  // ---------------------------------------------------------------------
  // Duplicate detection. Candidates only — a human decides.
  // ---------------------------------------------------------------------
  type Row = (typeof inserted)[number]
  const byPhone = new Map<string, Row[]>()
  const byKey = new Map<string, Row[]>()
  const byBlock = new Map<string, Row[]>()

  const push = (map: Map<string, Row[]>, key: string, row: Row) => {
    const list = map.get(key)
    if (list) list.push(row)
    else map.set(key, [row])
  }

  for (const row of inserted) {
    if (row.phoneE164) push(byPhone, row.phoneE164, row)
    const key = nameMatchKey(row.displayName)
    if (key) push(byKey, key, row)
    for (const token of key.split(' ')) {
      if (token.length >= 4) push(byBlock, token.slice(0, 4), row)
    }
  }

  const pairs = new Map<string, { a: Row; b: Row }>()
  const addPair = (a: Row, b: Row) => {
    const [x, y] = a.id < b.id ? [a, b] : [b, a]
    pairs.set(`${x.id}:${y.id}`, { a: x, b: y })
  }
  const combine = (map: Map<string, Row[]>, maxBucket = 60) => {
    for (const list of map.values()) {
      if (list.length < 2 || list.length > maxBucket) continue
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) addPair(list[i] as Row, list[j] as Row)
      }
    }
  }
  combine(byPhone)
  combine(byKey)
  combine(byBlock)

  const candidates: (typeof mergeCandidates.$inferInsert)[] = []

  for (const { a, b } of pairs.values()) {
    let score = 0
    const reasons: string[] = []

    if (a.phoneE164 && a.phoneE164 === b.phoneE164) {
      score += 0.45
      reasons.push('same phone number')
    }

    const keyA = nameMatchKey(a.displayName)
    const keyB = nameMatchKey(b.displayName)
    if (keyA && keyA === keyB) {
      score += 0.4
      reasons.push(
        a.displayName.toLowerCase() === b.displayName.toLowerCase()
          ? 'identical name'
          : 'same name parts in a different order',
      )
    } else {
      const similarity = nameSimilarity(a.displayName, b.displayName)
      if (similarity > 0.86) {
        score += 0.25 + (0.1 * (similarity - 0.86)) / 0.14
        reasons.push(`names ${(similarity * 100).toFixed(0)}% similar`)
      }
    }

    if (a.gender && b.gender) {
      if (a.gender === b.gender) {
        score += 0.05
      } else {
        score -= 0.35
        reasons.push('DIFFERENT gender')
      }
    }

    if (a.birthMonth && b.birthMonth) {
      if (a.birthMonth === b.birthMonth) {
        score += 0.12
        reasons.push('same birth month')
      } else {
        score -= 0.3
        reasons.push('DIFFERENT birth month')
      }
    }

    if (
      a.residentialAddress &&
      b.residentialAddress &&
      a.residentialAddress.trim().toLowerCase() === b.residentialAddress.trim().toLowerCase()
    ) {
      score += 0.08
      reasons.push('same address')
    }

    const clamped = Math.max(0, Math.min(1, score))
    if (clamped >= 0.45) {
      candidates.push({
        memberAId: a.id,
        memberBId: b.id,
        score: clamped.toFixed(3),
        reasons,
      })
    }
  }

  if (candidates.length > 0) {
    await db.insert(mergeCandidates).values(candidates).onConflictDoNothing()
  }

  const likely = candidates.filter((c) => Number(c.score) >= 0.8).length
  const probable = candidates.filter((c) => Number(c.score) >= 0.62 && Number(c.score) < 0.8).length

  console.info(`\nDuplicate review queue: ${candidates.length} pairs`)
  console.info(`  ${likely} likely the same person`)
  console.info(`  ${probable} probable`)
  console.info(`  ${candidates.length - likely - probable} possible`)
  console.info('\nNothing was merged. Review them in the app before building on the roster.')
}

main()
  .catch((error: unknown) => {
    console.error('\nImport failed:', error)
    process.exitCode = 1
  })
  .finally(() => pool.end())
