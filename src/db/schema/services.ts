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
import { serviceCadenceEnum } from './enums'
import { groups } from './groups'

/**
 * The kinds of gathering we track — admin-editable on the Services screen.
 *
 * Seeded with First Service, Second Service, Midweek Service and Prayer
 * Meeting, but none of those are fixed: a church can rename them, reorder
 * them, add a monthly thanksgiving service, or archive what it no longer
 * holds.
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
     * How often this comes round. Without it, `dayOfWeek` silently means
     * "every week", which is wrong for a monthly thanksgiving service.
     */
    cadence: serviceCadenceEnum('cadence').notNull().default('weekly'),

    /**
     * Which occurrence of `dayOfWeek` within the month, when `cadence` is
     * `monthly`: 1-4 for first through fourth, and **-1 for last**.
     *
     * -1 rather than 5 because "last Sunday" and "fifth Sunday" are different
     * promises — most months have no fifth Sunday, so a service stored as 5
     * would simply not be suggested in those months, which is exactly the
     * silent gap this field exists to prevent. Null means "monthly, on that
     * day, but nobody has pinned down which one".
     */
    weekOfMonth: integer('week_of_month'),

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

    /**
     * Null until someone presses "Done — close attendance". This is what makes
     * absence derivable (ARCHITECTURE.md §4.1): without it, "no attendance row"
     * is ambiguous between *didn't come* and *nobody marked anyone*.
     *
     * This lives on the service rather than only on `group_rolls` because
     * membership of a cell is optional — most of this roster belongs to none —
     * so a per-cell close can never account for everybody. The service is the
     * only unit every member is in scope for.
     */
    rollClosedAt: timestamp('roll_closed_at', { withTimezone: true }),
    rollClosedBy: text('roll_closed_by').references(() => user.id, { onDelete: 'set null' }),

    /**
     * Submitted for approval, and not yet approved. The middle state.
     *
     * A roll now has three states, not two, and they are distinguished by
     * these columns rather than by a status enum so that every existing query
     * for "is it closed?" keeps meaning what it meant:
     *
     *   open       closureRequestedAt null, rollClosedAt null
     *   submitted  closureRequestedAt set,  rollClosedAt null   <- locked
     *   closed     rollClosedAt set
     *
     * While submitted the roll is LOCKED: marking is refused. That is the
     * whole point of approval — the approver has to be approving the figures
     * they were shown, not whatever the roll drifted to while they read it.
     * The submitter can withdraw, which clears these three columns and
     * reopens marking; anyone else must approve or send it back.
     */
    closureRequestedAt: timestamp('closure_requested_at', { withTimezone: true }),
    closureRequestedBy: text('closure_requested_by').references(() => user.id, {
      onDelete: 'set null',
    }),

    /**
     * The door headcount as submitted, held separately from `doorHeadcount`.
     *
     * It moves to `doorHeadcount` on approval and is dropped on withdrawal. A
     * number the approver never agreed to must not be able to reach a report
     * by way of a rejected or abandoned request.
     */
    closureRequestedHeadcount: integer('closure_requested_headcount'),

    /**
     * How many members were active when the roll closed, so a historical
     * attendance rate stays honest as the roster grows.
     */
    rosterSizeAtClose: integer('roster_size_at_close'),

    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('services_type_date_unique').on(t.serviceTypeId, t.serviceDate),
    index('services_date_idx').on(t.serviceDate),
    index('services_roll_closed_idx').on(t.rollClosedAt),
    /* The dashboard's pending-approval queue reads this on every load. */
    index('services_closure_requested_idx').on(t.closureRequestedAt),
  ],
)

/**
 * Did this *cell* get worked through for this service?
 *
 * Optional bookkeeping, not the source of truth. Absence is derived from
 * `services.roll_closed_at` (above), because members need not belong to a cell.
 * What this table adds is per-cell completeness — "Grace cell was walked
 * through, Zion cell was not" — which is what tells a pastor whether a cell's
 * zero is real or just unmarked. A cell leader closing their own section is a
 * progress marker; the service close is the one that makes absence count.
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
