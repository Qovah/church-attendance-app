import {
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { user } from './auth'
import { mergeStatusEnum } from './enums'
import { members } from './members'

/** Admin-editable configuration, e.g. the absence threshold. No deploy needed. */
export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  description: text('description'),
  updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Who changed what. Matters for a church: attendance figures get disputed, and
 * member merges need to be reversible.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    ipAddress: text('ip_address'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_entity_idx').on(t.entityType, t.entityId),
    index('audit_actor_idx').on(t.actorUserId),
    index('audit_at_idx').on(t.at),
  ],
)

/** One run of the spreadsheet import or a Google Form sync. */
export const importBatches = pgTable('import_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  source: text('source').notNull(),
  filename: text('filename'),
  rowCount: integer('row_count').notNull().default(0),
  insertedCount: integer('inserted_count').notNull().default(0),
  skippedCount: integer('skipped_count').notNull().default(0),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  startedBy: text('started_by').references(() => user.id, { onDelete: 'set null' }),
  notes: text('notes'),
})

/**
 * Every original spreadsheet row, verbatim, forever.
 *
 * Normalisation is lossy and dedupe decisions are judgement calls, so the raw
 * input stays queryable. One source row was already destroyed by Excel into
 * `2.72651E+18` before it reached us — provenance is the only way to spot that
 * class of damage later.
 */
export const importRows = pgTable(
  'import_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => importBatches.id, { onDelete: 'cascade' }),
    sourceRowNumber: integer('source_row_number'),
    raw: jsonb('raw').notNull(),
    /** Null when the row was rejected; see `error`. */
    memberId: uuid('member_id').references(() => members.id, { onDelete: 'set null' }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('import_rows_batch_idx').on(t.batchId),
    index('import_rows_member_idx').on(t.memberId),
  ],
)

/**
 * The dedupe review queue. Nothing is ever auto-merged: the source data mixes
 * genuine families sharing a handset with the same person entered twice under
 * a reversed name, and guessing wrong either erases a real person or fuses two.
 */
export const mergeCandidates = pgTable(
  'merge_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberAId: uuid('member_a_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    memberBId: uuid('member_b_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    score: numeric('score', { precision: 4, scale: 3 }).notNull(),
    reasons: jsonb('reasons').$type<string[]>().notNull().default([]),
    status: mergeStatusEnum('status').notNull().default('pending'),
    decidedBy: text('decided_by').references(() => user.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    /** Set when merged: the member that survived. */
    mergedIntoId: uuid('merged_into_id').references(() => members.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('merge_candidates_pair_unique').on(t.memberAId, t.memberBId),
    index('merge_candidates_status_idx').on(t.status),
  ],
)

export type AppSetting = typeof appSettings.$inferSelect
export type AuditLogEntry = typeof auditLog.$inferSelect
export type MergeCandidate = typeof mergeCandidates.$inferSelect
export type ImportBatch = typeof importBatches.$inferSelect
