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
import { importBatches, importRows, members, mergeCandidates } from '@/db/schema'
import { type MatchCandidate, findDuplicatePairs } from '@/lib/duplicate-match'
import { parseFullName } from '@/lib/names'
import { parsePhone } from '@/lib/phone'
import { unassignedFallbackCellId } from './group-tree'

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

/**
 * A date out of a cell that has already been flattened to text.
 *
 * Everything arrives as a string now that both xlsx and CSV go through one
 * table (see `parseMemberTable`), so the three shapes a timestamp turns up
 * in all have to be read from text: an ISO string (what `cellText` makes of
 * a real Date), an Excel serial number, and anything else `Date` can parse.
 */
function toDateOnly(value: string): string | null {
  const text = value.trim()
  if (!text) return null

  /* Excel serial (1900 date system, with the usual 2-day offset). */
  if (/^\d+(\.\d+)?$/.test(text)) {
    const serial = Number(text)
    if (serial > 20_000 && serial < 90_000) {
      const d = new Date(Math.round((serial - 25_569) * 86_400_000))
      if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10)
    }
    return null
  }

  const parsed = new Date(text)
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10)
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
 * A sheet flattened to text: row 0 is the header, every cell trimmed.
 *
 * One shape for both file types. `.xlsx` and `.csv` carry the same list in
 * different containers, and the thing that must not be duplicated is the
 * part that decides what a column *means* — two answers to "which column is
 * the phone number" is how an import done one way quietly produces a
 * different roster from one done the other.
 */
export type MemberTable = string[][]

/** Header text we accept for each field. First match wins. */
const HEADER_ALIASES = {
  timestamp: ['Timestamp', 'Date', 'Submitted'],
  name: ['Full Name', 'Name'],
  phone: ['Phone number', 'Phone', 'Mobile', 'Contact'],
  whatsapp: ['WhatsApp'],
  gender: ['Gender', 'Sex'],
  birthMonth: ['Month of birth', 'Birth month'],
  ageGroup: ['age group'],
  address: ['Residential address', 'Address'],
  digitalAddress: ['Digital Address', 'GhanaPost'],
  marital: ['Marital Status'],
  employment: ['employment or academic', 'Employment'],
  education: ['Level of education', 'Education'],
  fieldOfStudy: ['field of study'],
  jobTitle: ['job title'],
  industry: ['industry'],
  business: ['business or services'],
  skills: ['skills that you have', 'Skills'],
  invitedBy: ['invited you to the church', 'Invited by'],
  currentStatus: ['current status'],
  firstTime: ['first time coming', 'First time'],
} as const

type Field = keyof typeof HEADER_ALIASES

function findColumn(headers: string[], aliases: readonly string[]): number {
  for (const alias of aliases) {
    const i = headers.findIndex((h) => h?.toLowerCase().includes(alias.toLowerCase()))
    if (i !== -1) return i
  }
  return -1
}

/**
 * Is this table a member list we can read without asking a model?
 *
 * Deliberately lenient: a name column and at least one data row. Everything
 * else is optional, which is the difference between "the Google Forms export
 * only" and "any spreadsheet somebody keeps members in". A file that fails
 * this falls through to the AI, which is the right place for a shape we do
 * not recognise — so being wrong here costs a model call, not an error.
 */
export function looksLikeMemberTable(table: MemberTable): boolean {
  const headers = table[0] ?? []
  return findColumn(headers, HEADER_ALIASES.name) !== -1 && table.length > 1
}

/**
 * Turn a flattened sheet into members we could insert.
 *
 * The rules that matter, unchanged from the original load:
 *
 *   - Every source row is kept verbatim in `raw`.
 *   - A row is never rejected for bad data. Somebody with an unparseable
 *     phone number is still a real person.
 *   - Nothing is written here. The caller decides.
 *
 * Only the name column is required. A column that is absent simply yields
 * empty values, which is how a three-column CSV of names and numbers reads
 * correctly rather than being refused for lacking "field of study".
 */
export function parseMemberTable(table: MemberTable, unassignedCellId: string): ParsedSheet {
  const headers = table[0] ?? []
  const COL = Object.fromEntries(
    (Object.keys(HEADER_ALIASES) as Field[]).map((f) => [
      f,
      findColumn(headers, HEADER_ALIASES[f]),
    ]),
  ) as Record<Field, number>

  if (COL.name === -1) {
    throw new Error('This does not look like a member list: no column of names.')
  }

  const staged: StagedMember[] = []
  const problemCounts = new Map<string, number>()
  const note = (p: string) => problemCounts.set(p, (problemCounts.get(p) ?? 0) + 1)
  let skippedBlankNames = 0

  for (let r = 1; r < table.length; r++) {
    const row = table[r] ?? []
    /* -1 means the column is absent, which reads as empty rather than throwing. */
    const get = (col: number) => (col === -1 ? '' : (row[col] ?? '').trim())

    const displayName = get(COL.name)
    if (!displayName) {
      skippedBlankNames += 1
      note('blank name (row skipped)')
      continue
    }

    const raw: Record<string, string> = {}
    for (const field of Object.keys(COL) as Field[]) raw[field] = get(COL[field])

    const problems: string[] = []
    const parsedName = parseFullName(displayName)
    if (parsedName.ambiguous) problems.push('name split needs review')

    const phoneRawValue = get(COL.phone)
    const phone = parsePhone(phoneRawValue)
    if (!phone.ok) {
      if (phone.reason !== 'empty') problems.push(`phone unparseable: ${phone.reason}`)
      note(`phone: ${phone.reason}`)
    } else if (phone.suspicious) {
      problems.push('phone has an unusual prefix')
      note('phone: suspicious prefix')
    }

    const whatsapp = parsePhone(get(COL.whatsapp))
    const joinedAt = toDateOnly(get(COL.timestamp))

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
      /* 1-based including the header, so it matches what the user sees. */
      sourceRowNumber: r + 1,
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
  }

  return {
    staged,
    problems: [...problemCounts]
      .toSorted((a, b) => b[1] - a[1])
      .map(([problem, count]) => ({ problem, count })),
    skippedBlankNames,
  }
}

/** Flatten a workbook's first (or named) sheet into a table of text. */
export async function workbookToTable(file: ArrayBuffer | Buffer): Promise<MemberTable> {
  const workbook = new Workbook()
  const buffer = file instanceof ArrayBuffer ? Buffer.from(file) : file
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer)

  const sheet = workbook.getWorksheet(SHEET_NAME) ?? workbook.worksheets[0]
  if (!sheet) throw new Error('That file has no sheets in it.')

  const table: MemberTable = []
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells: string[] = []
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cells[col] = cellText(cell.value)
    })
    /* ExcelJS columns are 1-based; drop the empty slot 0. */
    table[rowNumber - 1] = cells.slice(1).map((c) => c ?? '')
  })
  return table.map((r) => r ?? [])
}

/**
 * Read a CSV into a table.
 *
 * Hand-rolled rather than a dependency because the grammar that matters here
 * is small and entirely about quoting: a member list has commas inside
 * addresses ("House 12, Adenta") and the occasional quoted name, and getting
 * those wrong shifts every later column by one — which is the kind of error
 * that imports silently and looks like bad data later.
 */
export function csvToTable(text: string): MemberTable {
  const rows: MemberTable = []
  let row: string[] = []
  let field = ''
  let quoted = false

  /* Strip a UTF-8 BOM; Excel writes one and it corrupts the first header. */
  const input = text.replace(/^\uFEFF/, '')

  for (let i = 0; i < input.length; i++) {
    const ch = input[i] as string
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += ch
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      /* Treat CRLF as one break. */
      if (ch === '\r' && input[i + 1] === '\n') i++
      row.push(field)
      field = ''
      rows.push(row)
      row = []
    } else field += ch
  }
  row.push(field)
  rows.push(row)

  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''))
}

/**
 * Read a workbook and turn its rows into members we could insert.
 *
 * Kept as the CLI's entry point (`pnpm import:members`) so a sheet imported
 * at a terminal and one imported from the app produce the same roster.
 */
export async function parseMemberSheet(
  file: ArrayBuffer | Buffer,
  unassignedCellId: string,
): Promise<ParsedSheet> {
  return parseMemberTable(await workbookToTable(file), unassignedCellId)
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
 *
 * The blocking and the queueing rule now live in `@/lib/duplicate-match` and
 * are shared with the rescan on the Duplicates screen, so the two cannot
 * disagree about what counts as a duplicate.
 */
function findCandidates(
  fresh: MatchCandidate[],
  all: MatchCandidate[],
): (typeof mergeCandidates.$inferInsert)[] {
  const freshIds = new Set(fresh.map((f) => f.id))
  return findDuplicatePairs(all, freshIds).map(({ a, b, verdict }) => ({
    memberAId: a.id,
    memberBId: b.id,
    score: verdict.score.toFixed(3),
    reasons: verdict.reasons,
  }))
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

/**
 * The cell every imported member lands in until somebody assigns them.
 *
 * Delegates, because since regions arrived there is one "Unassigned" cell per
 * region and `findFirst` on the flag alone would scatter an import across
 * regions at random. The one that means "region unknown too" is the bucket of
 * the Unassigned region.
 */
export async function requireUnassignedCell(): Promise<string> {
  return await unassignedFallbackCellId()
}
