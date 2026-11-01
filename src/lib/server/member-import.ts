/**
 * Reading the membership spreadsheet, and turning it into members.
 *
 * Extracted from `scripts/import-members.ts` so the CLI and the Imports button
 * run the same code. Two implementations of "what does column K mean" is how
 * an import done from the app quietly produces a different roster from one
 * done at a terminal.
 *
 * Server-only, and NOT a `createServerFn` module: nothing in `src/routes`
 * imports it. The server functions that call it live in
 * `src/lib/server/imports.ts`, which exports server functions and nothing else
 * (CLAUDE.md §1).
 *
 * The rules that matter, unchanged from the original load:
 *
 *   - Every source row is kept verbatim in `import_rows`. Normalisation is
 *     lossy and dedupe decisions are judgement calls, so the original stays.
 *   - A row is never rejected for bad data. Somebody with an unparseable phone
 *     number is still a real person; the problem is recorded, not the person
 *     discarded.
 *   - NOTHING is ever auto-merged. Suspected duplicates go to
 *     `merge_candidates` for somebody who knows the congregation to decide.
 */
// Load the document API without ExcelJS's Node-only streaming/archive entry.
import type ExcelJS from 'exceljs'
import Workbook from 'exceljs/lib/doc/workbook.js'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '@/db'
import { groups, importBatches, importRows, members, mergeCandidates } from '@/db/schema'
import { nameMatchKey, nameSimilarity, parseFullName } from '@/lib/names'
import { parseGhanaPhone } from '@/lib/phone'

/** The tab Google Forms writes its responses to. */
export const SHEET_NAME = 'Form Responses 1'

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
  /* Excel serial fallback (1900 date system, with the usual 2-day offset). */
  if (typeof value === 'number' && value > 20000 && value < 90000) {
    const ms = Math.round((value - 25569) * 86_400_000)
    const d = new Date(ms)
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10)
  }
  return null
}

export type StagedMember = {
  sourceRowNumber: number
  raw: Record<string, string>
  values: typeof members.$inferInsert
  problems: string[]
}

export type ParsedSheet = {
  staged: StagedMember[]
  /** Counts by problem, for telling somebody what the sheet was like. */
  problems: { problem: string; count: number }[]
  skippedBlankNames: number
}

/**
 * Read a workbook and turn its rows into members we could insert.
 *
 * Takes the bytes rather than a path so the same function serves an upload and
 * a file on disk. Nothing is written here — the caller decides.
 */
export async function parseMemberSheet(
  file: ArrayBuffer | Buffer,
  unassignedCellId: string,
): Promise<ParsedSheet> {
  const workbook = new Workbook()
  const buffer = file instanceof ArrayBuffer ? Buffer.from(file) : file
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer)

  const sheet = workbook.getWorksheet(SHEET_NAME) ?? workbook.worksheets[0]
  if (!sheet) throw new Error('That file has no sheets in it.')

  const headerRow = sheet.getRow(1)
  const headers: string[] = []
  headerRow.eachCell({ includeEmpty: true }, (cell, col) => {
    headers[col] = cellText(cell.value)
  })

  const colOf = (needle: string): number => {
    const i = headers.findIndex((h) => h?.toLowerCase().includes(needle.toLowerCase()))
    if (i === -1) {
      throw new Error(
        `This does not look like the membership sheet: no column matching "${needle}".`,
      )
    }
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
  let skippedBlankNames = 0

  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return

    const get = (col: number) => cellText(row.getCell(col).value)
    const displayName = get(COL.name)
    if (!displayName) {
      skippedBlankNames += 1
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
    /* Second number found in a shared cell, e.g. "0268855759/0558126267". */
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
        primaryCellId: unassignedCellId,
        membershipStage: mapStage(get(COL.firstTime), get(COL.currentStatus)),
        status: 'active',
        invitedByText: get(COL.invitedBy) || null,
        profileExtra,
        joinedAt,
        source: 'spreadsheet_import',
      },
    })
  })

  return {
    staged,
    problems: [...problemCounts]
      .toSorted((a, b) => b[1] - a[1])
      .map(([problem, count]) => ({ problem, count })),
    skippedBlankNames,
  }
}

/** The shape duplicate scoring needs. Both new and existing members fit it. */
type Candidate = {
  id: string
  displayName: string
  phoneE164: string | null
  gender: string | null
  birthMonth: number | null
  residentialAddress: string | null
}

/**
 * Score a pair, and say why.
 *
 * Positive evidence adds, contradictions subtract hard: a different gender or
 * a different birth month is the strongest signal available that two similar
 * names are two different people, and this roster has many shared names.
 */
function scorePair(a: Candidate, b: Candidate): { score: number; reasons: string[] } {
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

  return { score: Math.max(0, Math.min(1, score)), reasons }
}

/**
 * Find pairs worth a human looking at, between the rows just imported and the
 * whole live roster.
 *
 * Compared against everybody, not just within the batch: importing a second
 * sheet into an existing roster is exactly when a duplicate appears, and a
 * batch-only comparison is blind to it. At least one side of every pair is
 * newly imported, so re-importing does not re-raise pairs already decided
 * between two older records.
 */
function findCandidates(
  fresh: Candidate[],
  all: Candidate[],
): (typeof mergeCandidates.$inferInsert)[] {
  const freshIds = new Set(fresh.map((f) => f.id))
  const byPhone = new Map<string, Candidate[]>()
  const byKey = new Map<string, Candidate[]>()
  const byBlock = new Map<string, Candidate[]>()

  const push = (map: Map<string, Candidate[]>, key: string, row: Candidate) => {
    const list = map.get(key)
    if (list) list.push(row)
    else map.set(key, [row])
  }

  for (const row of all) {
    if (row.phoneE164) push(byPhone, row.phoneE164, row)
    const key = nameMatchKey(row.displayName)
    if (key) push(byKey, key, row)
    for (const token of key.split(' ')) {
      if (token.length >= 4) push(byBlock, token.slice(0, 4), row)
    }
  }

  const pairs = new Map<string, { a: Candidate; b: Candidate }>()
  const addPair = (a: Candidate, b: Candidate) => {
    /* Skip pairs where neither side is new: those were judged long ago. */
    if (!freshIds.has(a.id) && !freshIds.has(b.id)) return
    const [x, y] = a.id < b.id ? [a, b] : [b, a]
    pairs.set(`${x.id}:${y.id}`, { a: x, b: y })
  }
  const combine = (map: Map<string, Candidate[]>, maxBucket = 60) => {
    for (const list of map.values()) {
      if (list.length < 2 || list.length > maxBucket) continue
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++)
          addPair(list[i] as Candidate, list[j] as Candidate)
      }
    }
  }
  combine(byPhone)
  combine(byKey)
  combine(byBlock)

  const out: (typeof mergeCandidates.$inferInsert)[] = []
  for (const { a, b } of pairs.values()) {
    const { score, reasons } = scorePair(a, b)
    if (score >= 0.45) {
      out.push({ memberAId: a.id, memberBId: b.id, score: score.toFixed(3), reasons })
    }
  }
  return out
}

export type ImportOutcome = {
  batchId: string
  parsed: number
  inserted: number
  skippedBlankNames: number
  problems: { problem: string; count: number }[]
  duplicates: { total: number; likely: number; probable: number; possible: number }
}

/**
 * Write a parsed sheet: the batch, the members, every original row, and the
 * duplicate review queue.
 *
 * One transaction, so a failure halfway leaves no half-imported roster.
 */
export async function writeImport(
  parsed: ParsedSheet,
  meta: { filename: string; notes: string },
): Promise<ImportOutcome> {
  const { staged } = parsed

  const batchId = await db.transaction(async (tx) => {
    const [batch] = await tx
      .insert(importBatches)
      .values({
        source: 'spreadsheet_import',
        filename: meta.filename,
        rowCount: staged.length,
        notes: meta.notes,
      })
      .returning({ id: importBatches.id })
    if (!batch) throw new Error('Could not create the import batch.')

    if (staged.length > 0) {
      const inserted = await tx
        .insert(members)
        .values(staged.map((s) => s.values))
        .returning({ id: members.id })

      await tx.insert(importRows).values(
        staged.map((s, i) => ({
          batchId: batch.id,
          sourceRowNumber: s.sourceRowNumber,
          raw: s.raw,
          memberId: inserted[i]?.id ?? null,
          error: s.problems.length > 0 ? s.problems.join('; ') : null,
        })),
      )

      await tx
        .update(importBatches)
        .set({ insertedCount: inserted.length, finishedAt: new Date() })
        .where(eq(importBatches.id, batch.id))
    } else {
      await tx
        .update(importBatches)
        .set({ insertedCount: 0, finishedAt: new Date() })
        .where(eq(importBatches.id, batch.id))
    }

    return batch.id
  })

  /*
   * Duplicate detection runs after the insert, against the live roster, and
   * outside the transaction: it only ever adds review rows, and holding a
   * thousand-member scan inside the write would lengthen the lock for work
   * nothing is waiting on.
   */
  const roster = await db
    .select({
      id: members.id,
      displayName: members.displayName,
      phoneE164: members.phoneE164,
      gender: members.gender,
      birthMonth: members.birthMonth,
      residentialAddress: members.residentialAddress,
    })
    .from(members)
    .where(isNull(members.mergedIntoId))

  const freshIds = await db
    .select({ memberId: importRows.memberId })
    .from(importRows)
    .where(and(eq(importRows.batchId, batchId)))
  const fresh = new Set(freshIds.map((r) => r.memberId).filter((id): id is string => id !== null))

  const candidates = findCandidates(
    roster.filter((r) => fresh.has(r.id)),
    roster,
  )
  if (candidates.length > 0) {
    await db.insert(mergeCandidates).values(candidates).onConflictDoNothing()
  }

  const score = (c: (typeof candidates)[number]) => Number(c.score)
  const likely = candidates.filter((c) => score(c) >= 0.8).length
  const probable = candidates.filter((c) => score(c) >= 0.62 && score(c) < 0.8).length

  return {
    batchId,
    parsed: staged.length,
    inserted: staged.length,
    skippedBlankNames: parsed.skippedBlankNames,
    problems: parsed.problems,
    duplicates: {
      total: candidates.length,
      likely,
      probable,
      possible: candidates.length - likely - probable,
    },
  }
}

/** The cell every imported member lands in until somebody assigns them. */
export async function requireUnassignedCell(): Promise<string> {
  const unassigned = await db.query.groups.findFirst({
    where: eq(groups.isUnassignedBucket, true),
  })
  if (!unassigned) {
    throw new Error('There is no "Unassigned" cell to put imported members in.')
  }
  return unassigned.id
}
