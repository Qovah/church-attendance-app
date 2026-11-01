/**
 * Importing the membership spreadsheet from inside the app.
 *
 * Server functions only (CLAUDE.md §1) — the parsing, scoring and writing live
 * in `./member-import.ts`, which the CLI script shares so there is one
 * definition of what the sheet means.
 *
 * Every one of these is a publicly POST-able endpoint, so the capability check
 * is here in `.middleware`, not in the screen that offers the button.
 */
import { createServerFn } from '@tanstack/react-start'
import { desc } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { importBatches } from '@/db/schema'
import { recordAudit } from './audit'
import {
  type ImportOutcome,
  parseMemberSheet,
  requireUnassignedCell,
  writeImport,
} from './member-import'
import { requirePermission } from './middleware'

/**
 * A spreadsheet is binary, and a server function argument is JSON, so the file
 * arrives base64-encoded.
 *
 * The cap is on the encoded string: base64 is 4 bytes per 3, so ~8 MB of
 * payload is ~6 MB of workbook. The real sheet is a few hundred kilobytes;
 * this is a bound on what an authenticated caller can make the Worker parse,
 * not a target.
 */
const MAX_ENCODED_BYTES = 8 * 1024 * 1024

const importInput = z.object({
  filename: z.string().trim().min(1).max(260),
  /** The .xlsx, base64-encoded. */
  content: z.string().min(1).max(MAX_ENCODED_BYTES, 'That file is too large to import.'),
  /**
   * Parse and report, write nothing. The screen runs this first so somebody
   * sees what a sheet contains before a thousand rows land on the roster.
   */
  dryRun: z.boolean().default(false),
})

function decode(content: string): Buffer {
  const cleaned = content.includes(',') ? (content.split(',').pop() ?? '') : content
  const buffer = Buffer.from(cleaned, 'base64')
  if (buffer.length === 0) throw new Error('That file came through empty.')
  return buffer
}

/**
 * Import members from the submission sheet.
 *
 * Adds to the roster rather than replacing it: nothing is deleted, nothing is
 * merged, and anything that looks like somebody already on the roll goes to
 * the duplicate queue for a person to decide.
 */
export const importMembers = createServerFn({ method: 'POST' })
  .middleware([requirePermission('imports.create')])
  .validator((data: unknown) => importInput.parse(data))
  .handler(async ({ data, context }): Promise<ImportOutcome> => {
    const unassigned = await requireUnassignedCell()
    const parsed = await parseMemberSheet(decode(data.content), unassigned)

    if (parsed.staged.length === 0) {
      throw new Error('No rows with a name were found in that sheet.')
    }

    if (data.dryRun) {
      return {
        batchId: '',
        parsed: parsed.staged.length,
        inserted: 0,
        skippedBlankNames: parsed.skippedBlankNames,
        problems: parsed.problems,
        duplicates: { total: 0, likely: 0, probable: 0, possible: 0 },
      }
    }

    const outcome = await writeImport(parsed, {
      filename: data.filename,
      notes: `Imported from the app by ${context.user.name}.`,
    })

    /*
     * Audited with counts rather than rows: the import_rows table already
     * holds every original row verbatim, and copying a thousand people's
     * details into the audit log would duplicate the roster somewhere nobody
     * is watching.
     */
    await recordAudit({
      actorUserId: context.user.id,
      action: 'import.ran',
      entityType: 'import_batch',
      entityId: outcome.batchId,
      after: {
        filename: data.filename,
        inserted: outcome.inserted,
        skippedBlankNames: outcome.skippedBlankNames,
        duplicateCandidates: outcome.duplicates.total,
      },
    })

    return outcome
  })

/** Past imports, newest first, for the history panel on the import dialog. */
export const fetchImportBatches = createServerFn({ method: 'GET' })
  .middleware([requirePermission('imports.read')])
  .handler(async () => {
    const rows = await db
      .select({
        id: importBatches.id,
        filename: importBatches.filename,
        rowCount: importBatches.rowCount,
        insertedCount: importBatches.insertedCount,
        startedAt: importBatches.startedAt,
        finishedAt: importBatches.finishedAt,
        notes: importBatches.notes,
      })
      .from(importBatches)
      .orderBy(desc(importBatches.startedAt))
      .limit(10)

    return rows.map((r) => ({
      ...r,
      startedAt: r.startedAt?.toISOString() ?? null,
      finishedAt: r.finishedAt?.toISOString() ?? null,
    }))
  })
