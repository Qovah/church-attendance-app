import {
  boolean,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { user } from './auth'
import { groups } from './groups'

/**
 * The kinds of gathering we track: First Service, Second Service,
 * Midweek Service, Prayer Meeting.
 */
export const serviceTypes = pgTable(
  'service_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull().unique(),
    /** 0 = Sunday, matching JS getDay(). */
    dayOfWeek: integer('day_of_week'),
    defaultStartTime: time('default_start_time'),

    /**
     * Whether missing this gathering counts toward the consecutive-absence
     * streak that flags someone for follow-up (ARCHITECTURE.md §4.4).
     *
     * Defaults to true, but seeded false for midweek and prayer: with four
     * service types a naive streak would flag everyone who simply doesn't
     * attend prayer meetings, burying the people who have actually gone quiet.
     */
    countsTowardAbsenceStreak: boolean('counts_toward_absence_streak').notNull().default(true),

    /** Display order on the attendance screen. */
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('service_types_active_idx').on(t.isActive)],
)

/** One actual gathering on one date. */
export const services = pgTable(
  'services',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    serviceTypeId: uuid('service_type_id')
      .notNull()
      .references(() => serviceTypes.id, { onDelete: 'restrict' }),
    serviceDate: date('service_date').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    title: text('title'),
    notes: text('notes'),

    /**
     * Counted at the door, independent of named marking. Lets leadership
     * compare "how many came" against "how many we have names for" — the gap
     * is a direct measure of how complete the rolls are.
     */
    doorHeadcount: integer('door_headcount'),

    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('services_type_date_unique').on(t.serviceTypeId, t.serviceDate),
    index('services_date_idx').on(t.serviceDate),
  ],
)

/**
 * Did this cell's roll actually get marked for this service?
 *
 * This table is what makes absence derivable. Without it, "no attendance row"
 * is ambiguous between *didn't come* and *nobody marked anyone*. Absence is
 * only ever computed for cells whose roll is closed.
 */
export const groupRolls = pgTable(
  'group_rolls',
  {
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),

    /** Null until the leader presses "Done — close roll". */
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: text('completed_by').references(() => user.id, { onDelete: 'set null' }),

    /** Members in the cell when the roll closed, for honest historical rates. */
    rosterSizeAtClose: integer('roster_size_at_close'),

    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.serviceId, t.groupId] }),
    index('group_rolls_group_idx').on(t.groupId),
    index('group_rolls_completed_idx').on(t.completedAt),
  ],
)

export type ServiceType = typeof serviceTypes.$inferSelect
export type Service = typeof services.$inferSelect
export type NewService = typeof services.$inferInsert
export type GroupRoll = typeof groupRolls.$inferSelect
