import {
  boolean,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import { members } from './members'
import { services } from './services'

/** State starts when observed; a migration baseline never claims to describe the past. */
export const memberReportingHistory = pgTable(
  'member_reporting_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull().defaultNow(),
    membershipStage: text('membership_stage').notNull(),
    status: text('status').notNull(),
    primaryCellId: uuid('primary_cell_id'),
    cellName: text('cell_name'),
    gender: text('gender'),
    birthYear: integer('birth_year'),
    joinedAt: date('joined_at'),
    mergedIntoId: uuid('merged_into_id'),
    baseline: boolean('baseline').notNull().default(false),
  },
  (t) => [index('member_reporting_history_member_time_idx').on(t.memberId, t.effectiveAt)],
)

/** A marker is needed even when a service closes with an empty roster. */
export const serviceReportingCaptures = pgTable('service_reporting_captures', {
  serviceId: uuid('service_id')
    .primaryKey()
    .references(() => services.id, { onDelete: 'cascade' }),
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  historyComplete: boolean('history_complete').notNull().default(false),
})

/** Profile/eligibility frozen at first close; authorised amendments change presence only. */
export const serviceRosterSnapshots = pgTable(
  'service_roster_snapshots',
  {
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    eligible: boolean('eligible').notNull(),
    present: boolean('present').notNull(),
    membershipStage: text('membership_stage').notNull(),
    status: text('status').notNull(),
    cellId: uuid('cell_id'),
    cellName: text('cell_name'),
    gender: text('gender'),
    birthYear: integer('birth_year'),
    historyKnown: boolean('history_known').notNull().default(false),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.serviceId, t.memberId] }),
    index('service_roster_snapshots_member_idx').on(t.memberId),
  ],
)

/** Registrations are distinct from attendance; null service means no attribution was supplied. */
export const memberRegistrations = pgTable(
  'member_registrations',
  {
    memberId: uuid('member_id')
      .primaryKey()
      .references(() => members.id, { onDelete: 'cascade' }),
    serviceId: uuid('service_id').references(() => services.id, { onDelete: 'set null' }),
    registeredAt: timestamp('registered_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('member_registrations_service_idx').on(t.serviceId),
    index('member_registrations_date_idx').on(t.registeredAt),
  ],
)
