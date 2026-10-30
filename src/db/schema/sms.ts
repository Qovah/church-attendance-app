/**
 * SMS tables. Built in phase 3, defined now so phase 3 needs no migration.
 *
 * The shape here is dictated by a hard SimplySend limitation: delivery
 * tracking is campaign-level only, with no per-message IDs. `/api-report`
 * returns {total, delivered, pending, failed} and nothing more. So if 200
 * absentees are texted and 12 fail, the API cannot say which 12.
 *
 * Mitigation, visible in the schema below: one logical campaign fans out into
 * several small cell-scoped batches, each mapping to one provider campaign,
 * and we keep our own recipient roster. A failure then narrows to ~20 known
 * people instead of 200 unknown ones.
 */
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { user } from './auth'
import { smsBatchStatusEnum, smsCampaignStatusEnum } from './enums'
import { members } from './members'

/**
 * A named filter, evaluated at send time — not a frozen list.
 *
 * "Married", "single", "youth", "absent three weeks" must never go stale, so
 * they are stored as a predicate and re-evaluated on every send. This is also
 * what replaces the twelve hand-maintained birthday tabs in the old
 * spreadsheet: "birthdays in March" is just `birthMonth = 3`.
 */
export const savedSegments = pgTable('saved_segments', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  description: text('description'),
  definition: jsonb('definition').notNull(),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const smsCampaigns = pgTable(
  'sms_campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    /** May contain {firstname} / {lastname}, which SimplySend substitutes. */
    messageTemplate: text('message_template').notNull(),
    senderId: text('sender_id').notNull(),
    segmentId: uuid('segment_id').references(() => savedSegments.id, { onDelete: 'set null' }),
    status: smsCampaignStatusEnum('status').notNull().default('draft'),

    recipientsCount: integer('recipients_count').notNull().default(0),
    /** Billing is in SMS units, not money: 160 chars per part, one unit per part. */
    unitsUsed: integer('units_used').notNull().default(0),

    /**
     * True when this ran against the dry-run provider — no texts left the
     * building and no credits were spent.
     *
     * Stored rather than inferred, because without it the campaign history
     * would claim "sent to 198 people" for a local test and nobody reading it
     * six months later could tell the difference. A report that cannot
     * distinguish a rehearsal from a send is worse than no report.
     */
    dryRun: boolean('dry_run').notNull().default(false),

    requestedBy: text('requested_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [index('sms_campaigns_status_idx').on(t.status)],
)

/** One provider API call. Capped at 1,000 recipients, kept far smaller on purpose. */
export const smsBatches = pgTable(
  'sms_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => smsCampaigns.id, { onDelete: 'cascade' }),
    batchIndex: integer('batch_index').notNull(),

    /** SimplySend's `campaign_id`. The only handle they give us. */
    providerCampaignId: text('provider_campaign_id'),

    recipientsCount: integer('recipients_count').notNull().default(0),
    unitsUsed: integer('units_used'),
    pagesPerMessage: integer('pages_per_message'),

    status: smsBatchStatusEnum('status').notNull().default('pending'),
    summaryTotal: integer('summary_total'),
    summaryDelivered: integer('summary_delivered'),
    summaryFailed: integer('summary_failed'),
    summaryPending: integer('summary_pending'),

    /** Drives the reconciliation poller — SimplySend never retries webhooks. */
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /*
     * Makes a resumed send idempotent. `sendCampaign` can be re-run after a
     * crash or a mid-campaign credit failure, and it inserts each batch with
     * ON CONFLICT DO NOTHING against this index. Without it, a retry would
     * create a second row for batch 3 and text those twenty-five people
     * twice — real money, and the kind of mistake a congregation remembers.
     */
    uniqueIndex('sms_batches_campaign_index_unique').on(t.campaignId, t.batchIndex),
    index('sms_batches_campaign_idx').on(t.campaignId),
    index('sms_batches_provider_idx').on(t.providerCampaignId),
    index('sms_batches_status_idx').on(t.status),
  ],
)

/** Our own roster, because the provider gives no per-message IDs. */
export const smsRecipients = pgTable(
  'sms_recipients',
  {
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => smsCampaigns.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    batchId: uuid('batch_id').references(() => smsBatches.id, { onDelete: 'set null' }),
    phoneE164: text('phone_e164').notNull(),
    renderedMessage: text('rendered_message').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.memberId] }),
    index('sms_recipients_batch_idx').on(t.batchId),
  ],
)

/**
 * Inbound provider webhooks, written and acknowledged immediately.
 *
 * SimplySend never retries a failed webhook delivery and requires HTTP 200
 * even on internal error, so the endpoint must do no real work: insert here,
 * return 200, process asynchronously.
 */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull().default('simplysend'),
    event: text('event'),
    providerCampaignId: text('provider_campaign_id'),
    payload: jsonb('payload').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
  },
  (t) => [
    index('webhook_events_unprocessed_idx').on(t.processedAt),
    index('webhook_events_provider_campaign_idx').on(t.providerCampaignId),
  ],
)

/**
 * One birthday greeting, sent once, ever.
 *
 * This table exists to make the daily job safe to retry. A cron that fires
 * twice, a deploy mid-run, a timeout after the provider accepted the message —
 * all of them would otherwise text the same person twice on their birthday,
 * which is the one failure a birthday feature cannot be allowed to have.
 *
 * The primary key IS the idempotency: `(member_id, year)`. The row is written
 * in the same transaction as the send attempt, so a retry collides on insert
 * instead of sending again. Keyed on year rather than on the full date so that
 * a 29 February birthday greeted on the 28th in a non-leap year still counts
 * as greeted for that year.
 *
 * `status` records what happened. A failed attempt keeps its row — on purpose.
 * Deleting it to allow a retry would mean a provider timeout (where the text
 * may well have arrived) becomes a second text; a failure that needs chasing
 * is visible here and can be re-sent by hand.
 */
export const birthdayGreetings = pgTable(
  'birthday_greetings',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    /** Calendar year of the greeting, e.g. 2026. */
    year: integer('year').notNull(),
    /** The date it was sent for, which may differ from `sentAt` on a late run. */
    birthdayOn: date('birthday_on').notNull(),
    phoneE164: text('phone_e164'),
    renderedMessage: text('rendered_message'),
    /** 'sent' | 'failed' | 'skipped' — skipped covers no phone number. */
    status: text('status').notNull().default('sent'),
    error: text('error'),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.memberId, t.year] }),
    index('birthday_greetings_year_idx').on(t.year, t.sentAt),
  ],
)

export type SavedSegment = typeof savedSegments.$inferSelect
export type BirthdayGreeting = typeof birthdayGreetings.$inferSelect
export type SmsCampaign = typeof smsCampaigns.$inferSelect
export type SmsBatch = typeof smsBatches.$inferSelect
