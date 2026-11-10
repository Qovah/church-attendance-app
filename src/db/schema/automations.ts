import {
  pgTable,
  text,
  uuid,
  integer,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
  boolean,
} from 'drizzle-orm/pg-core'
import { user } from './auth'
import { members } from './members'
import type { WorkflowGraph, Facts } from '@/lib/automations/types'

export const automations = pgTable('automations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  status: text('status', { enum: ['draft', 'active', 'paused', 'archived'] })
    .notNull()
    .default('draft'),
  graph: jsonb('graph').$type<WorkflowGraph>().notNull(),
  version: integer('version').notNull().default(1),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  activatedAt: timestamp('activated_at', { withTimezone: true }),
  eventCursorId: uuid('event_cursor_id'),
  eventCursor: timestamp('event_cursor', { withTimezone: true }).notNull().defaultNow(),
  nextScheduledAt: timestamp('next_scheduled_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})
export const automationVersions = pgTable(
  'automation_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    automationId: uuid('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    snapshots: jsonb('snapshots').$type<Record<string, unknown>>().notNull().default({}),
    version: integer('version').notNull(),
    graph: jsonb('graph').$type<WorkflowGraph>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('automation_version_unique').on(t.automationId, t.version)],
)
export const automationEvents = pgTable(
  'automation_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull(),
    memberId: uuid('member_id').references(() => members.id, { onDelete: 'set null' }),
    facts: jsonb('facts').$type<Facts>().notNull().default({}),
    originRunId: uuid('origin_run_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('automation_events_time_idx').on(t.createdAt),
    index('automation_events_subject_idx').on(t.memberId, t.createdAt),
  ],
)
export const automationEnrollments = pgTable(
  'automation_enrollments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    automationId: uuid('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    matches: boolean('matches').notNull().default(false),
    facts: jsonb('facts').$type<Facts>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('automation_enrollment_unique').on(t.automationId, t.memberId)],
)
export const automationRuns = pgTable(
  'automation_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    automationId: uuid('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    occurrenceKey: text('occurrence_key').notNull(),
    memberId: uuid('member_id').references(() => members.id, { onDelete: 'set null' }),
    facts: jsonb('facts').$type<Facts>().notNull().default({}),
    status: text('status', { enum: ['running', 'completed', 'canceled', 'failed'] })
      .notNull()
      .default('running'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('automation_run_occurrence_unique').on(t.automationId, t.occurrenceKey),
    index('automation_run_status_idx').on(t.status, t.automationId),
  ],
)
export const automationNodeRuns = pgTable(
  'automation_node_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => automationRuns.id, { onDelete: 'cascade' }),
    initialFacts: jsonb('initial_facts').$type<Facts>().notNull().default({}),
    waitState: jsonb('wait_state').$type<{ armed?: boolean }>().notNull().default({}),
    nodeId: text('node_id').notNull(),
    path: text('path').notNull(),
    iterations: jsonb('iterations').$type<Record<string, number>>().notNull().default({}),
    status: text('status', { enum: ['pending', 'completed', 'failed', 'canceled'] })
      .notNull()
      .default('pending'),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull().defaultNow(),
    enteredAt: timestamp('entered_at', { withTimezone: true }).notNull().defaultNow(),
    result: text('result'),
  },
  (t) => [
    uniqueIndex('automation_node_path_unique').on(t.runId, t.path),
    index('automation_node_due_idx').on(t.status, t.dueAt),
  ],
)
export const automationEffects = pgTable(
  'automation_effects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nodeRunId: uuid('node_run_id')
      .notNull()
      .references(() => automationNodeRuns.id, { onDelete: 'cascade' }),
    recipientKey: text('recipient_key').notNull(),
    status: text('status', {
      enum: ['dispatching', 'accepted', 'delivered', 'failed', 'unknown', 'completed', 'skipped'],
    }).notNull(),
    reportCheckedAt: timestamp('report_checked_at', { withTimezone: true }),
    providerId: text('provider_id'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('automation_effect_unique').on(t.nodeRunId, t.recipientKey)],
)

export const automationEventReceipts = pgTable(
  'automation_event_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    automationId: uuid('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => automationEvents.id, { onDelete: 'cascade' }),
  },
  (t) => [uniqueIndex('automation_event_receipt_unique').on(t.automationId, t.eventId)],
)

/** A durable idempotency receipt, including starts where nobody qualified. */
export const automationManualRequests = pgTable(
  'automation_manual_requests',
  {
    id: uuid('id').primaryKey(),
    automationId: uuid('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    requestedBy: text('requested_by').references(() => user.id, { onDelete: 'set null' }),
    mode: text('mode', { enum: ['per_member', 'audience'] }).notNull(),
    matchedCount: integer('matched_count').notNull(),
    startedCount: integer('started_count').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('automation_manual_requests_workflow_idx').on(table.automationId, table.createdAt),
  ],
)
