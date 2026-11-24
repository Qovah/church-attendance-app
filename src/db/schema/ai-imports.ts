/**
 * Drafts from the "paste a rough list and let the AI read it" importer.
 *
 * ## Why this is a table and not component state
 *
 * Three reasons, in order of how much they cost when the table is absent:
 *
 *  1. **A reading is paid for.** Every ingest is a call to Anthropic or
 *     OpenAI that costs money and several seconds. Losing it to a refresh, a
 *     flat battery or a misclick means paying again, and the person doing
 *     this is usually in the middle of a Sunday.
 *  2. **Review is not one sitting.** The whole point of the review step is
 *     that somebody who knows the congregation decides. That person may need
 *     to go and ask. "Save for later" has to mean something.
 *  3. **Provenance.** `import_rows` already keeps every spreadsheet row
 *     verbatim forever, for exactly the reason given in its own comment:
 *     normalisation is lossy and the decisions are judgement calls. A model
 *     reading a blurry photo of a sign-up sheet is *considerably* more lossy
 *     than a column mapping, so the same rule applies with more force. What
 *     the model was given and what it answered both stay.
 *
 * ## What is deliberately NOT stored
 *
 * The uploaded bytes. A photo of a sign-up sheet is a page of other people's
 * names, numbers and handwriting, and a screenshot of a WhatsApp group is a
 * conversation. Keeping those indefinitely in the database would quietly turn
 * this table into a second, unmanaged store of personal data — one that no
 * screen displays, nothing ever deletes, and the Data Protection Act would
 * still count. Only the filename, media type and size are kept, which is
 * enough to answer "where did this record come from" without hoarding the
 * source.
 *
 * Pasted *text* is kept, because it is the thing a reviewer needs to check the
 * model against ("it says Kwabena, the model wrote Kwabena Owusu — where did
 * Owusu come from?") and because it is already small, already text, and
 * already in the database the moment the members are created from it.
 */
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { type DraftRow, EMPTY_PLAN, type StructurePlan } from '@/lib/member-intake'
import { user } from './auth'
import { aiImportStatusEnum } from './enums'
import { importBatches } from './system'

/**
 * One row as the model read it, plus everything the server worked out about
 * it afterwards.
 *
 * Stored as JSON rather than as columns because this is a *draft*: the shape
 * is the review screen's, not the roster's, it changes as the reviewer edits,
 * and it is thrown away once the members exist. A draft row is not a member
 * and should not be shaped like one — `members` is the table with the
 * constraints, and these rows have not earned them yet.
 *
 * The authoritative definition of this shape, including the Zod schema the
 * model's output is validated against, is `src/lib/member-intake.ts`. It lives
 * there rather than here because the review dialog needs it too, and a module
 * under `src/db/` must never reach the browser (CLAUDE.md §1).
 */
export type AiImportDraftRow = DraftRow

/** What the model was given, minus the bytes. See the note above. */
export type AiImportSourceFile = {
  filename: string
  mediaType: string
  bytes: number
}

export const aiImportDrafts = pgTable(
  'ai_import_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),

    status: aiImportStatusEnum('status').notNull().default('draft'),

    /** The pasted text, verbatim. Null when the input was files only. */
    sourceText: text('source_text'),
    /** Filenames and media types of anything uploaded. Never the bytes. */
    sourceFiles: jsonb('source_files').$type<AiImportSourceFile[]>().notNull().default([]),

    /**
     * Which model actually answered.
     *
     * Recorded because there are two and they fall back to one another: when
     * a draft turns out to be full of nonsense, the first question is which
     * model read it, and an answer of "one of them" is no answer.
     */
    model: text('model').notNull(),

    rows: jsonb('rows').$type<AiImportDraftRow[]>().notNull().default([]),

    /**
     * The regions and cells this list implies, and whether to create them.
     *
     * Beside the rows rather than inside them because several rows share one
     * planned cell, and because "this region does not exist yet" is a
     * statement about the church rather than about a person. Nothing here is
     * acted on until the draft is committed, and committing it needs
     * `groups.create` on top of `members.import_ai` — reshaping the church is
     * a different authority from adding people to it.
     *
     * jsonb for the same reason `rows` is: this is the review screen's shape,
     * it changes as the reviewer toggles things, and it is thrown away once
     * the groups exist. `groups` is the table with the constraints.
     */
    structure: jsonb('structure').$type<StructurePlan>().notNull().default(EMPTY_PLAN),

    /**
     * What the model could not do, in its own words — the amber panel at the
     * top of the review dialog.
     *
     * Kept separate from per-row problems because it is a different kind of
     * statement: "the third column was cut off in the photo" is about the
     * reading, not about a person.
     */
    notes: jsonb('notes').$type<string[]>().notNull().default([]),

    /** Set when the draft is imported: the batch the members landed in. */
    importBatchId: uuid('import_batch_id').references(() => importBatches.id, {
      onDelete: 'set null',
    }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('ai_import_drafts_created_by_idx').on(t.createdBy),
    index('ai_import_drafts_status_idx').on(t.status),
  ],
)

export type AiImportDraft = typeof aiImportDrafts.$inferSelect
