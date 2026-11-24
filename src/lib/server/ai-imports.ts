/**
 * Server functions for the AI bulk member importer.
 *
 * Server functions only (CLAUDE.md §1) — the model call, the prompt and the
 * analysis live in `./member-ai-import.ts`, and the shared types the review
 * dialog also needs live in `@/lib/member-intake.ts`. Nothing else may be
 * exported from this file or the whole module ships to the browser, taking
 * the drizzle schema with it.
 *
 * Every one of these is a publicly POST-able endpoint, so each carries its
 * own capability check in `.middleware`. The button being hidden is UX.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import {
  aiImportDrafts,
  attendance,
  groups,
  importBatches,
  importRows,
  memberRegistrations,
  members,
  mergeCandidates,
  services,
} from '@/db/schema'
import { findDuplicatePairs } from '@/lib/duplicate-match'
import {
  type DraftRow,
  EMPTY_PLAN,
  type ExtractedPerson,
  MEMBERSHIP_STAGES,
  type MembershipStage,
  ROW_BY_ROW_LIMIT,
  type StructurePlan,
  extractedPersonSchema,
  isBlocked,
  planCreatesGroups,
} from '@/lib/member-intake'
import { parseFullName } from '@/lib/names'
import { type PermissionSet, can } from '@/lib/permission-catalog'
import { recordAudit } from './audit'
import { ensureRegionBucketCell, requireUnassignedRegionId } from './group-tree'
import {
  type ExtractionResult,
  analyseRows,
  extractPeople,
  loadGroupTree,
  loadRoster,
  resolveStructure,
} from './member-ai-import'
import {
  type ParsedSheet,
  csvToTable,
  looksLikeMemberTable,
  parseMemberTable,
  requireUnassignedCell,
  workbookToTable,
} from './member-import'
import { ForbiddenError, requirePermission } from './middleware'

/**
 * Caps on what one request may make the Worker read.
 *
 * Base64 is 4 bytes per 3, so 6 MB encoded is ~4.5 MB of image — several
 * phone photos. The text cap is generous enough for a long WhatsApp export
 * and small enough that it cannot be used to run up a bill on the church's
 * API key, which is the thing an authenticated-but-bored user could otherwise
 * do here.
 */
const MAX_TEXT_CHARS = 60_000
const MAX_ENCODED_BYTES = 6 * 1024 * 1024
const MAX_FILES = 8

/**
 * What the model is allowed to be handed.
 *
 * An allowlist, not a block list: the media type is passed straight to the
 * provider, and "whatever the browser said this file is" is not something to
 * forward unexamined. These four are what both models actually read.
 */
const ALLOWED_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  /* Spreadsheets. These take the template path and never reach a model. */
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
] as const

const SPREADSHEET_TYPES: readonly string[] = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
]

const ingestInput = z
  .object({
    text: z
      .string()
      .max(MAX_TEXT_CHARS, 'That is more text than this can read at once.')
      .nullable()
      .default(null),
    files: z
      .array(
        z.object({
          filename: z.string().trim().min(1).max(260),
          mediaType: z.enum(ALLOWED_MEDIA_TYPES),
          /** base64, because a server function argument is JSON. */
          content: z.string().min(1).max(MAX_ENCODED_BYTES, 'That file is too large.'),
        }),
      )
      .max(MAX_FILES)
      .default([]),
  })
  .refine(
    (d) => (d.text !== null && d.text.trim().length > 0) || d.files.length > 0,
    'Paste a list or attach a file.',
  )

/** What the provenance column says when no model was involved. */
const SPREADSHEET_SOURCE = 'Spreadsheet template (no AI used)'

/** Read an uploaded spreadsheet into a table, whichever container it is in. */
async function tableFrom(file: {
  mediaType: string
  data: Uint8Array
}): Promise<string[][] | null> {
  try {
    if (file.mediaType === 'text/csv') {
      return csvToTable(new TextDecoder().decode(file.data))
    }
    return await workbookToTable(Buffer.from(file.data))
  } catch {
    /* Unreadable as a sheet is not an error — it falls through to the AI. */
    return null
  }
}

function decodeBase64(content: string): Uint8Array {
  const cleaned = content.includes(',') ? (content.split(',').pop() ?? '') : content
  const buffer = Buffer.from(cleaned, 'base64')
  if (buffer.length === 0) throw new Error('That file came through empty.')
  return new Uint8Array(buffer)
}

/**
 * Turn a parsed spreadsheet into the same draft rows the model produces.
 *
 * The point of funnelling both sources into one shape is that there is then
 * one review screen, one set of flags and one commit path. A spreadsheet is
 * not more trustworthy than a photo — it is just more *structured* — so it
 * earns a skipped model call, not a skipped review.
 *
 * The stage comes across per row, which a model is never asked for: the form
 * actually asks "is this your first time", so the sheet knows the answer and
 * the reviewer should not have to retype it for 300 people.
 */
function stagedToPeople(parsed: ParsedSheet): {
  people: ExtractedPerson[]
  stages: (MembershipStage | null)[]
} {
  const people: ExtractedPerson[] = []
  const stages: (MembershipStage | null)[] = []

  for (const row of parsed.staged) {
    const v = row.values
    people.push({
      name: v.displayName,
      phone: v.phoneRaw ?? null,
      gender: v.gender ?? null,
      birthDay: v.birthDay ?? null,
      birthMonth: v.birthMonth ?? null,
      birthYear: v.birthYear ?? null,
      maritalStatus: v.maritalStatus ?? null,
      email: v.email ?? null,
      residentialAddress: v.residentialAddress ?? null,
      note: v.invitedByText ? `Invited by ${v.invitedByText}` : null,
      /*
       * The template has no region or cell column, so a sheet says nothing
       * about structure and must not be made to. Everyone lands in the cell
       * chosen in the review toolbar, exactly as before.
       */
      regionName: null,
      cellName: null,
      /* The provenance line, same role as the model's quoted fragment. */
      sourceText: `Row ${row.sourceRowNumber}: ${[v.displayName, v.phoneRaw].filter(Boolean).join(' — ')}`,
    })
    stages.push((v.membershipStage as MembershipStage | undefined) ?? null)
  }

  return { people, stages }
}

/** The draft as the review dialog needs it. */
export type DraftView = {
  id: string
  status: 'draft' | 'imported' | 'discarded'
  model: string
  rows: DraftRow[]
  notes: string[]
  /** The regions and cells this list implies. Empty when it implies none. */
  structure: StructurePlan
  /** Whether this reviewer may act on the structure half of the plan. */
  canChangeStructure: boolean
  sourceText: string | null
  sourceFiles: { filename: string; mediaType: string; bytes: number }[]
  createdAt: string
  updatedAt: string
}

/**
 * Fill in fields a draft saved by an older build does not have.
 *
 * `rows` is jsonb, so a draft written before `stage`/`present` existed comes
 * back missing them — and then `z.enum(...)` rejects the save with a
 * validation error that reads like a bug in the dialog. Defaulting here is
 * cheaper and kinder than a data migration over a table of transient
 * drafts, and it is exactly what the fields mean when absent.
 */
function normaliseRows(rows: DraftRow[]): DraftRow[] {
  return rows.map((row) => ({
    ...row,
    stage: row.stage ?? 'first_timer',
    present: row.present ?? false,
    cellId: row.cellId ?? null,
    plannedCellKey: row.plannedCellKey ?? null,
    person: {
      ...row.person,
      regionName: row.person.regionName ?? null,
      cellName: row.person.cellName ?? null,
    },
  }))
}

/** Same job as `normaliseRows`, for a draft saved before plans existed. */
function normalisePlan(plan: StructurePlan | null | undefined): StructurePlan {
  if (!plan) return EMPTY_PLAN
  return { regions: plan.regions ?? [], cells: plan.cells ?? [] }
}

function toView(row: typeof aiImportDrafts.$inferSelect, permissions: PermissionSet): DraftView {
  return {
    id: row.id,
    status: row.status,
    model: row.model,
    rows: normaliseRows(row.rows),
    notes: row.notes,
    structure: normalisePlan(row.structure),
    /*
     * Sent so the dialog can say *why* the structure switches are off, rather
     * than silently rendering dead controls. It is not the check — the check
     * is in `commitMemberDraft`, because this is a POST-able endpoint and a
     * flag in a response is a suggestion.
     */
    canChangeStructure: can(permissions, 'groups.create'),
    sourceText: row.sourceText,
    sourceFiles: row.sourceFiles,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * Read a pasted list or an uploaded photo, and save the result as a draft.
 *
 * Nothing is written to `members` here. This creates a draft for somebody to
 * go through, which is the entire design: the model is a fast way to type,
 * not a decision-maker.
 */
export const ingestMemberList = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.import_ai')])
  .validator((data: unknown) => ingestInput.parse(data))
  .handler(async ({ data, context }): Promise<DraftView> => {
    const files = data.files.map((f) => ({
      filename: f.filename,
      mediaType: f.mediaType,
      data: decodeBase64(f.content),
    }))

    const text = data.text?.trim() ? data.text.trim() : null

    /*
     * A spreadsheet that we recognise is read directly, with no model
     * involved: it is already a table, so asking a model to retype it would
     * add cost, latency and a chance of being wrong, in exchange for
     * nothing. Only a file we cannot make sense of falls through to the AI.
     */
    const spreadsheet = files.find((f) => SPREADSHEET_TYPES.includes(f.mediaType))
    let people: ExtractedPerson[]
    let stages: (MembershipStage | null)[] | undefined
    let notes: string[]
    let readBy: string
    /** Leaders the list stated for a cell. A spreadsheet never states any. */
    let cellLeaders: ExtractionResult['cellLeaders'] = []

    const parsedTable = spreadsheet ? await tableFrom(spreadsheet) : null

    if (parsedTable && looksLikeMemberTable(parsedTable)) {
      const unassigned = await requireUnassignedCell()
      const parsed = parseMemberTable(parsedTable, unassigned)
      const converted = stagedToPeople(parsed)
      people = converted.people
      stages = converted.stages
      readBy = SPREADSHEET_SOURCE
      notes = parsed.problems.map((p) => `${p.count} × ${p.problem}`)
      if (parsed.skippedBlankNames > 0) {
        notes.unshift(
          `${parsed.skippedBlankNames} row${parsed.skippedBlankNames === 1 ? '' : 's'} had no name and ${parsed.skippedBlankNames === 1 ? 'was' : 'were'} skipped.`,
        )
      }
      if (people.length === 0) throw new Error('That sheet has no rows with a name in them.')
    } else {
      /*
       * A spreadsheet we could not recognise still goes to the model — it is
       * a list of people in an unfamiliar shape, which is what the model is
       * for. But it goes as TEXT, not as the file.
       *
       * This matters and is easy to get wrong: neither provider accepts an
       * .xlsx as a file part, so forwarding the bytes fails the whole
       * request. We already have the cells — `tableFrom` parsed them, we
       * just did not recognise the headers — so the rows are handed over as
       * plain text and the unreadable container is dropped.
       */
      const sheetAsText =
        spreadsheet && parsedTable
          ? `Spreadsheet "${spreadsheet.filename}" (rows are tab-separated, first row is the header):\n\n${parsedTable
              .slice(0, 400)
              .map((r) => r.join('\t'))
              .join('\n')}`
          : null

      if (spreadsheet && !parsedTable) {
        throw new Error(
          `"${spreadsheet.filename}" could not be opened as a spreadsheet. Re-save it as .xlsx or .csv, or paste the list as text.`,
        )
      }

      const extraction = await extractPeople({
        text: [text, sheetAsText].filter(Boolean).join('\n\n') || null,
        /* The sheet went as text, so do not also send the bytes. */
        files: files.filter((f) => !SPREADSHEET_TYPES.includes(f.mediaType)),
      })
      if (extraction.people.length === 0) {
        throw new Error(
          extraction.notes.length > 0
            ? `No people could be read from that. ${extraction.notes.join(' ')}`
            : 'No people could be read from that. Check that the list has names in it.',
        )
      }
      people = extraction.people
      notes = extraction.notes
      cellLeaders = extraction.cellLeaders
      readBy = extraction.model
      if (spreadsheet) {
        notes = [
          'That spreadsheet was not in a layout we recognise, so it was read by AI instead. Check it closely.',
          ...notes,
        ]
      }
    }

    /*
     * Roster matching is skipped for a big sheet; see `analyseRows`. Those
     * duplicates are queued after the insert, exactly as the spreadsheet
     * importer has always done.
     */
    const rowByRow = people.length <= ROW_BY_ROW_LIMIT
    const roster = rowByRow ? await loadRoster() : []
    const canSeePhones = can(context.permissions, 'members.read.phone')

    /*
     * What the headings mean, worked out against the real group tree.
     *
     * Skipped entirely when nobody was read with a region or a cell, which is
     * the common case for a pasted list of names — there is then no plan, the
     * Structure tab does not appear, and the dialog is exactly what it was.
     */
    const mentionsStructure = people.some((p) => p.regionName || p.cellName)
    const resolved = mentionsStructure
      ? resolveStructure(people, cellLeaders, await loadGroupTree(), roster, { canSeePhones })
      : null

    const rows = analyseRows(people, roster, {
      canSeePhones,
      matchRoster: rowByRow,
      stages,
      placements: resolved?.placements,
    })

    const [draft] = await db
      .insert(aiImportDrafts)
      .values({
        createdBy: context.user.id,
        status: 'draft',
        sourceText: text,
        /* Metadata only. The bytes are deliberately not kept — see the schema. */
        sourceFiles: files.map((f) => ({
          filename: f.filename,
          mediaType: f.mediaType,
          bytes: f.data.byteLength,
        })),
        model: readBy,
        rows,
        notes,
        structure: resolved?.plan ?? EMPTY_PLAN,
      })
      .returning()

    if (!draft) throw new Error('Could not save that reading. Try again.')

    /*
     * Audited at ingest, not only at import, because sending member details
     * to a third party is itself the act worth recording — it happened
     * whether or not anybody presses Import afterwards. Counts and the model,
     * never the people: the draft row already holds those, and copying names
     * into the audit log would duplicate personal data somewhere nothing
     * ever prunes.
     */
    await recordAudit({
      actorUserId: context.user.id,
      action: 'ai_import.ingested',
      entityType: 'ai_import_draft',
      entityId: draft.id,
      after: {
        model: readBy,
        peopleRead: people.length,
        notes: notes.length,
        textChars: text?.length ?? 0,
        files: files.map((f) => ({ mediaType: f.mediaType, bytes: f.data.byteLength })),
      },
    })

    return toView(draft, context.permissions)
  })

/**
 * Open drafts, newest first.
 *
 * Scoped to the caller. A half-reviewed draft is somebody's working state,
 * not a shared queue, and two people editing the same one would overwrite
 * each other with no warning — the rows are saved wholesale.
 */
export const fetchMemberDrafts = createServerFn({ method: 'GET' })
  .middleware([requirePermission('members.import_ai')])
  .handler(async ({ context }) => {
    const rows = await db
      .select({
        id: aiImportDrafts.id,
        model: aiImportDrafts.model,
        rows: aiImportDrafts.rows,
        createdAt: aiImportDrafts.createdAt,
        updatedAt: aiImportDrafts.updatedAt,
      })
      .from(aiImportDrafts)
      .where(and(eq(aiImportDrafts.status, 'draft'), eq(aiImportDrafts.createdBy, context.user.id)))
      .orderBy(desc(aiImportDrafts.updatedAt))
      .limit(10)

    return rows.map((r) => ({
      id: r.id,
      model: r.model,
      pending: r.rows.filter((row) => !row.dropped).length,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }))
  })

const draftIdInput = z.object({ draftId: z.string().uuid() })

export const fetchMemberDraft = createServerFn({ method: 'GET' })
  .middleware([requirePermission('members.import_ai')])
  .validator((data: unknown) => draftIdInput.parse(data))
  .handler(async ({ data, context }): Promise<DraftView> => {
    const draft = await db.query.aiImportDrafts.findFirst({
      where: eq(aiImportDrafts.id, data.draftId),
    })
    if (!draft) throw new Error('That draft no longer exists.')
    if (draft.createdBy !== context.user.id) {
      throw new Error('That draft belongs to somebody else.')
    }
    return toView(draft, context.permissions)
  })

/**
 * Save the reviewer's edits and re-check them.
 *
 * The rows come back from the client, so everything about them is re-derived
 * here rather than trusted: the phone is re-parsed, the flags are recomputed,
 * and the roster is re-matched. A client that posts `flags: []` does not get
 * to skip the checks — which matters, because the flags decide what the
 * import refuses to write.
 */
const saveDraftInput = z.object({
  draftId: z.string().uuid(),
  rows: z
    .array(
      z.object({
        person: extractedPersonSchema,
        dropped: z.boolean(),
        keepDespiteMatch: z.boolean(),
        stage: z.enum(MEMBERSHIP_STAGES),
        present: z.boolean(),
        /** A cell the reviewer moved this person to. Validated on commit. */
        cellId: z.string().uuid().nullable().default(null),
        plannedCellKey: z.string().max(200).nullable().default(null),
      }),
    )
    .max(1200),

  /*
   * Only the DECISIONS come from the client — which plan rows are on, and
   * which candidate was picked as leader. The names, the matched cells and
   * the candidate lists stay as the server resolved them: a client that
   * posted its own `matchedCellId` could otherwise make the import write a
   * leader onto any group it liked.
   */
  structure: z
    .object({
      regions: z.array(z.object({ key: z.string().max(200), create: z.boolean() })).max(60),
      cells: z
        .array(
          z.object({
            key: z.string().max(200),
            create: z.boolean(),
            leaderMemberId: z.string().uuid().nullable().default(null),
          }),
        )
        .max(200),
    })
    .optional(),
})

export const saveMemberDraft = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.import_ai')])
  .validator((data: unknown) => saveDraftInput.parse(data))
  .handler(async ({ data, context }): Promise<DraftView> => {
    const draft = await db.query.aiImportDrafts.findFirst({
      where: eq(aiImportDrafts.id, data.draftId),
    })
    if (!draft) throw new Error('That draft no longer exists.')
    if (draft.createdBy !== context.user.id) {
      throw new Error('That draft belongs to somebody else.')
    }
    if (draft.status !== 'draft') {
      throw new Error('That draft has already been dealt with.')
    }
    if (data.rows.length !== draft.rows.length) {
      /*
       * Positional alignment is what carries the row ids forward, so a
       * mismatch is a bug rather than a thing to paper over — papering over
       * it would silently reassign reviewers' decisions to other people.
       */
      throw new Error('That draft changed while you were editing it. Reopen it and try again.')
    }

    const roster = data.rows.length <= ROW_BY_ROW_LIMIT ? await loadRoster() : []
    const previous: DraftRow[] = draft.rows.map((row, i) => ({
      ...row,
      dropped: data.rows[i]?.dropped ?? row.dropped,
      keepDespiteMatch: data.rows[i]?.keepDespiteMatch ?? row.keepDespiteMatch,
      stage: data.rows[i]?.stage ?? row.stage,
      present: data.rows[i]?.present ?? row.present,
      cellId: data.rows[i]?.cellId ?? null,
      plannedCellKey: data.rows[i]?.plannedCellKey ?? null,
    }))

    const rows = analyseRows(
      data.rows.map((r) => r.person),
      roster,
      {
        canSeePhones: can(context.permissions, 'members.read.phone'),
        previous,
        matchRoster: data.rows.length <= ROW_BY_ROW_LIMIT,
      },
    )

    /*
     * The plan, with the reviewer's switches folded in and everything else
     * taken from what is already stored. A key the client invented simply
     * matches nothing and is ignored, which is the behaviour we want.
     */
    const stored = normalisePlan(draft.structure)
    const regionChoice = new Map(data.structure?.regions.map((r) => [r.key, r]) ?? [])
    const cellChoice = new Map(data.structure?.cells.map((c) => [c.key, c]) ?? [])
    const structure: StructurePlan = {
      regions: stored.regions.map((r) => ({
        ...r,
        create: regionChoice.get(r.key)?.create ?? r.create,
      })),
      cells: stored.cells.map((c) => {
        const choice = cellChoice.get(c.key)
        return {
          ...c,
          create: choice?.create ?? c.create,
          /* Only ever one of the candidates the server itself offered. */
          leaderMemberId:
            choice && c.leaderCandidates.some((x) => x.memberId === choice.leaderMemberId)
              ? choice.leaderMemberId
              : choice && choice.leaderMemberId === null
                ? null
                : c.leaderMemberId,
        }
      }),
    }

    const [updated] = await db
      .update(aiImportDrafts)
      .set({ rows, structure, updatedAt: new Date() })
      .where(eq(aiImportDrafts.id, data.draftId))
      .returning()

    if (!updated) throw new Error('Could not save those changes.')
    return toView(updated, context.permissions)
  })

export const discardMemberDraft = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.import_ai')])
  .validator((data: unknown) => draftIdInput.parse(data))
  .handler(async ({ data, context }) => {
    const draft = await db.query.aiImportDrafts.findFirst({
      where: eq(aiImportDrafts.id, data.draftId),
    })
    if (!draft) throw new Error('That draft no longer exists.')
    if (draft.createdBy !== context.user.id) {
      throw new Error('That draft belongs to somebody else.')
    }

    await db
      .update(aiImportDrafts)
      .set({ status: 'discarded', updatedAt: new Date() })
      .where(eq(aiImportDrafts.id, data.draftId))

    await recordAudit({
      actorUserId: context.user.id,
      action: 'ai_import.discarded',
      entityType: 'ai_import_draft',
      entityId: data.draftId,
      after: { rows: draft.rows.length },
    })

    return { ok: true as const }
  })

/* ------------------------------------------------------------------ */
/* Committing                                                         */
/* ------------------------------------------------------------------ */

const commitInput = z.object({
  draftId: z.string().uuid(),
  /** Null means the Unassigned bucket, as with the spreadsheet importer. */
  cellId: z.string().uuid().nullable().default(null),

  /**
   * The gathering these people turned up at, if any.
   *
   * Recorded as where they registered, exactly as the single-member form
   * does with `registrationServiceId` — a list from a Sunday is a list of
   * people who were in the room.
   */
  serviceId: z.string().uuid().nullable().default(null),
})

/*
 * Note what is NOT here: a batch membership stage, and a batch "mark
 * everyone present". Both live on the row now and are edited in bulk from
 * the review toolbar. A single batch value was the original design and it
 * was wrong in the same way twice — a mixed list is the normal case, and one
 * value silently overwrote what the sheet or the reviewer already knew.
 *
 * `serviceId` stays here because it genuinely is one per import: a list
 * comes from one gathering.
 */

export type CommitOutcome = {
  inserted: number
  skipped: number
  duplicatesQueued: number
  markedPresent: number
  batchId: string
  /** Regions and cells created from the structure plan. */
  regionsCreated: number
  cellsCreated: number
  leadersSet: number
}

/**
 * Create the members.
 *
 * Follows the spreadsheet importer's rules, for the same reasons given in
 * `member-import.ts`: one transaction, every source fragment kept verbatim in
 * `import_rows`, and NOTHING auto-merged — anything that looks like somebody
 * already on the roll goes to the duplicate queue for a human.
 *
 * A blocked row is refused rather than imported-with-a-note. That differs
 * from the spreadsheet importer deliberately: a spreadsheet is the church's
 * own record and a bad cell in it is still a real person who should be on the
 * roll, whereas a blocked row here is a value the database cannot hold, read
 * off a photo, which the reviewer has been shown and has had every chance to
 * fix.
 */
export const commitMemberDraft = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.import_ai')])
  .validator((data: unknown) => commitInput.parse(data))
  .handler(async ({ data, context }): Promise<CommitOutcome> => {
    const draft = await db.query.aiImportDrafts.findFirst({
      where: eq(aiImportDrafts.id, data.draftId),
    })
    if (!draft) throw new Error('That draft no longer exists.')
    if (draft.createdBy !== context.user.id) {
      throw new Error('That draft belongs to somebody else.')
    }
    if (draft.status !== 'draft') {
      throw new Error('That draft has already been imported.')
    }

    const keep = normaliseRows(draft.rows).filter((r) => !r.dropped)
    const blocked = keep.filter(isBlocked)
    if (blocked.length > 0) {
      throw new Error(
        `${blocked.length} ${blocked.length === 1 ? 'record still needs' : 'records still need'} fixing before this can be imported.`,
      )
    }
    if (keep.length === 0) {
      throw new Error('Every record in this draft was dropped. There is nothing to import.')
    }

    /* Where they land. Same fallback as every other way of adding a member. */
    let cellId = data.cellId
    if (cellId) {
      const cell = await db.query.groups.findFirst({ where: eq(groups.id, cellId) })
      if (!cell || cell.type !== 'cell') throw new Error('Pick a valid cell.')
      if (!cell.isActive) throw new Error(`${cell.name} is archived. Restore it first.`)
    } else {
      const bucket = await db.query.groups.findFirst({
        where: eq(groups.isUnassignedBucket, true),
        columns: { id: true },
      })
      cellId = bucket?.id ?? null
    }

    /*
     * Creating a region or a cell is a change to the shape of the church, and
     * that is a different authority from adding people to it. Checked here,
     * inside the server function, because this is a publicly POST-able
     * endpoint and the dialog hiding the switches is UX (CLAUDE.md §2).
     */
    const plan = normalisePlan(draft.structure)
    if (planCreatesGroups(plan) && !can(context.permissions, 'groups.create')) {
      throw new ForbiddenError('groups.create')
    }

    /**
     * One member's columns, given where they land.
     *
     * A function rather than a precomputed array because the cell may not
     * exist yet: planned cells are created inside the transaction below, and
     * their ids only become known there.
     */
    const valuesFor = (row: DraftRow, landsIn: string | null) => {
      const parsedName = parseFullName(row.person.name)
      return {
        displayName: parsedName.displayName,
        givenName: parsedName.givenName,
        familyName: parsedName.familyName,
        gender: row.person.gender,
        birthDay: row.person.birthDay,
        birthMonth: row.person.birthMonth,
        birthYear: row.person.birthMonth === null ? null : row.person.birthYear,
        maritalStatus: row.person.maritalStatus,
        phoneE164: row.phoneE164,
        phoneRaw: row.person.phone,
        email: row.person.email?.trim().toLowerCase() || null,
        residentialAddress: row.person.residentialAddress,
        primaryCellId: landsIn,
        membershipStage: row.stage,
        status: 'active' as const,
        notes: row.person.note,
        source: 'ai_import' as const,
      }
    }

    const { batchId, insertedIds, markedPresent, created } = await db.transaction(async (tx) => {
      /*
       * Marking the roll is a separate permission from creating members, and
       * it is checked here rather than trusted from the dialog: this is a
       * publicly POST-able endpoint, and attendance figures get disputed.
       *
       * The service is locked FOR UPDATE and re-read inside the transaction,
       * exactly as `createMember` does. Without the lock, a roll being closed
       * while a forty-person import is in flight would let attendance land
       * against a closed service — which silently changes a published figure
       * after it was signed off.
       */
      let presentCount = 0
      /*
       * Any row wanting to be present — from the footer switch or its own
       * override — means this import writes attendance, so the permission
       * and the open-roll check both apply.
       */
      const wantsAttendance = keep.some((r) => r.present)
      if (wantsAttendance) {
        if (!can(context.permissions, 'attendance.create')) {
          throw new ForbiddenError('attendance.create')
        }
        if (!data.serviceId) {
          throw new Error('Choose an open gathering to mark these people present at.')
        }
        const [service] = await tx
          .select()
          .from(services)
          .where(eq(services.id, data.serviceId))
          .for('update')
        if (!service) throw new Error('That gathering no longer exists.')
        if (service.rollClosedAt || service.closureRequestedAt) {
          throw new Error(
            'That gathering is no longer open. Clear the attendance option, or choose another.',
          )
        }
      } else if (data.serviceId) {
        const service = await tx.query.services.findFirst({
          where: eq(services.id, data.serviceId),
          columns: { id: true },
        })
        if (!service) throw new Error('That gathering no longer exists.')
      }

      const [batch] = await tx
        .insert(importBatches)
        .values({
          source: 'ai_import',
          filename: draft.sourceFiles.map((f) => f.filename).join(', ') || 'Pasted list',
          rowCount: draft.rows.length,
          startedBy: context.user.id,
          notes: `Read by ${draft.model} and reviewed by ${context.user.name}. ${draft.rows.length - keep.length} dropped during review.`,
        })
        .returning({ id: importBatches.id })
      if (!batch) throw new Error('Could not create the import batch.')

      /*
       * The structure, before the people, because the people need somewhere
       * to go. All inside the one transaction: a half-created region with no
       * cell and forty members filed nowhere is not a state anybody should
       * have to repair by hand.
       */
      const created = { regions: 0, cells: 0, leaders: 0 }
      /** Planned key -> the id it ended up as. */
      const regionIds = new Map<string, string>()
      const cellIds = new Map<string, string>()

      for (const planned of plan.regions) {
        if (!planned.create) continue
        const [row] = await tx
          .insert(groups)
          .values({ name: planned.name, type: 'region' })
          .returning({ id: groups.id })
        if (!row) throw new Error(`Could not create the region “${planned.name}”.`)
        regionIds.set(planned.key, row.id)
        /* A region without its bucket cannot hold a member who has no cell. */
        await ensureRegionBucketCell(tx, row.id)
        created.regions += 1
      }

      for (const planned of plan.cells) {
        if (!planned.create) continue

        /*
         * A plan row with a matched cell means "use that one". It is not a
         * creation, and it must not become one: two cells a letter apart is
         * precisely what the match was offered to prevent.
         */
        if (planned.matchedCellId) {
          cellIds.set(planned.key, planned.matchedCellId)
        } else {
          const regionId =
            planned.regionId ?? (planned.regionKey ? regionIds.get(planned.regionKey) : null)
          /*
           * A cell whose region was declined falls back to the Unassigned
           * region rather than being created parentless — `parentId` null is
           * the state migration 0029 exists to have eliminated.
           */
          const parentId = regionId ?? (await requireUnassignedRegionId(tx))
          const [row] = await tx
            .insert(groups)
            .values({
              name: planned.name,
              type: 'cell',
              parentId,
              description: `Created from an AI import on ${new Date().toISOString().slice(0, 10)}.`,
            })
            .returning({ id: groups.id })
          if (!row) throw new Error(`Could not create the cell “${planned.name}”.`)
          cellIds.set(planned.key, row.id)
          created.cells += 1
        }

        /*
         * The leader, only onto a cell that has none. A list is not authority
         * to replace a leader somebody chose in the app, and the resolver
         * already declined to offer one in that case — this is the backstop
         * for a draft that was resolved before the leader was set.
         */
        if (planned.leaderMemberId) {
          const target = cellIds.get(planned.key)
          if (target) {
            const existing = await tx.query.groups.findFirst({
              where: eq(groups.id, target),
              columns: { leaderMemberId: true },
            })
            if (!existing?.leaderMemberId) {
              const member = await tx.query.members.findFirst({
                where: eq(members.id, planned.leaderMemberId),
                columns: { id: true },
              })
              if (member) {
                await tx
                  .update(groups)
                  .set({ leaderMemberId: planned.leaderMemberId, updatedAt: new Date() })
                  .where(eq(groups.id, target))
                created.leaders += 1
              }
            }
          }
        }
      }

      /**
       * Where one person actually lands, in order of how specific the answer
       * is: a cell the reviewer chose, then the cell their heading named,
       * then their region's own Unassigned bucket — which is the point of
       * having one per region — then the batch cell from the toolbar.
       */
      const bucketCache = new Map<string, string>()
      async function landingCell(row: DraftRow): Promise<string | null> {
        if (row.cellId) return row.cellId
        if (row.plannedCellKey) {
          const direct = cellIds.get(row.plannedCellKey)
          if (direct) return direct
          /* The plan row was switched off: their region's bucket, not limbo. */
          const planned = plan.cells.find((c) => c.key === row.plannedCellKey)
          const regionId =
            planned?.regionId ?? (planned?.regionKey ? regionIds.get(planned.regionKey) : null)
          if (regionId) {
            const cached = bucketCache.get(regionId)
            if (cached) return cached
            const bucket = await ensureRegionBucketCell(tx, regionId)
            bucketCache.set(regionId, bucket)
            return bucket
          }
        }
        return cellId
      }

      const values: Awaited<ReturnType<typeof valuesFor>>[] = []
      for (const row of keep) values.push(valuesFor(row, await landingCell(row)))

      const inserted = await tx.insert(members).values(values).returning({ id: members.id })

      /*
       * Provenance, same contract as the spreadsheet importer: the fragment
       * the model read each person from, kept verbatim and forever, so a
       * misread digit is traceable to what was actually on the page.
       */
      await tx.insert(importRows).values(
        keep.map((row, i) => ({
          batchId: batch.id,
          sourceRowNumber: i + 1,
          raw: {
            sourceText: row.person.sourceText,
            readAs: JSON.stringify(row.person),
            model: draft.model,
          },
          memberId: inserted[i]?.id ?? null,
          error: row.flags.length > 0 ? row.flags.join('; ') : null,
        })),
      )

      await tx
        .update(importBatches)
        .set({
          insertedCount: inserted.length,
          skippedCount: draft.rows.length - keep.length,
          finishedAt: new Date(),
        })
        .where(eq(importBatches.id, batch.id))

      /*
       * Where they registered. The members insert trigger creates the
       * `member_registrations` row, so this updates rather than inserts —
       * same as `createMember`.
       */
      if (data.serviceId && inserted.length > 0) {
        await tx
          .update(memberRegistrations)
          .set({ serviceId: data.serviceId })
          .where(
            inArray(
              memberRegistrations.memberId,
              inserted.map((r) => r.id),
            ),
          )
      }

      if (data.serviceId && inserted.length > 0) {
        /*
         * Per person, not per batch. `effectivePresent` folds the row's own
         * answer over the footer switch, so a list where most people were in
         * the room and two were only mentioned imports correctly in one go.
         */
        const toMark = inserted
          .map((row, i) => ({ row, present: (keep[i] as DraftRow).present }))
          .filter((x) => x.present)

        if (toMark.length > 0) {
          /*
           * `onConflictDoNothing` against the unique (service, member) index:
           * re-marking somebody already present is not an error, it is the
           * same fact arriving twice.
           */
          const marked = await tx
            .insert(attendance)
            .values(
              toMark.map(({ row }) => ({
                serviceId: data.serviceId as string,
                memberId: row.id,
                recordedBy: context.user.id,
                method: 'import' as const,
              })),
            )
            .onConflictDoNothing()
            .returning({ id: attendance.id })
          presentCount = marked.length
        }
      }

      await tx
        .update(aiImportDrafts)
        .set({ status: 'imported', importBatchId: batch.id, updatedAt: new Date() })
        .where(eq(aiImportDrafts.id, draft.id))

      return {
        batchId: batch.id,
        insertedIds: inserted.map((r) => r.id),
        markedPresent: presentCount,
        created,
      }
    })

    /*
     * Duplicate detection after the insert and outside the transaction, for
     * the reason `writeImport` gives: it only ever adds review rows, and
     * holding a roster-wide scan inside the write lengthens a lock nothing is
     * waiting on.
     */
    const roster = await loadRoster()
    const fresh = new Set(insertedIds)
    const pairs = findDuplicatePairs(roster, fresh)
    let duplicatesQueued = 0
    if (pairs.length > 0) {
      const queued = await db
        .insert(mergeCandidates)
        .values(
          pairs.map(({ a, b, verdict }) => ({
            memberAId: a.id,
            memberBId: b.id,
            score: verdict.score.toFixed(3),
            reasons: verdict.reasons,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: mergeCandidates.id })
      duplicatesQueued = queued.length
    }

    await recordAudit({
      actorUserId: context.user.id,
      action: 'ai_import.committed',
      entityType: 'import_batch',
      entityId: batchId,
      after: {
        draftId: draft.id,
        model: draft.model,
        inserted: insertedIds.length,
        dropped: draft.rows.length - keep.length,
        duplicatesQueued,
        serviceId: data.serviceId,
        markedPresent,
        regionsCreated: created.regions,
        cellsCreated: created.cells,
        leadersSet: created.leaders,
      },
    })

    return {
      inserted: insertedIds.length,
      skipped: draft.rows.length - keep.length,
      duplicatesQueued,
      markedPresent,
      batchId,
      regionsCreated: created.regions,
      cellsCreated: created.cells,
      leadersSet: created.leaders,
    }
  })
