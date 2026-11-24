/**
 * Cell meetings — a cell's own gathering, usually in somebody's home.
 *
 * ## Why this is not a `service`
 *
 * It is tempting to reuse `services`, and it would be wrong. A service is
 * church-wide: **every** member is in scope for it, which is exactly what
 * makes absence derivable from "the roll closed and no attendance row exists"
 * (ARCHITECTURE.md §4.1). A cell meeting is one cell's event, and only that
 * cell's members are in scope. Folding the two together would mean either
 * every member counts as absent from every cell's midweek meeting — nine
 * hundred false absences a week — or the absence rule needs a special case per
 * row, which is how a derivation stops being trustworthy.
 *
 * So cell meetings get their own tables, and they are deliberately **outside
 * the absence machinery**: missing them feeds reports and comparisons, never
 * the 3-consecutive-misses follow-up alarm. That was a decision, not an
 * oversight — the Sunday watchlist is what drives pastoral follow-up and SMS,
 * and diluting it with midweek attendance would flood it with people who are
 * in church every week.
 *
 * ## Money
 *
 * `offering_minor` makes this partly a financial record, which is a different
 * class of data from attendance: cash counted in somebody's living room,
 * attributed to a named host, that will eventually be disputed. Hence
 * integer pesewas rather than a float, its own permission to read it
 * (`cell_meetings.read.offering`) rather than riding along with `groups.read`,
 * and exclusion from exports unless that permission is held.
 */
import {
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import { user } from './auth'
import { groups } from './groups'
import { members } from './members'

export const cellMeetings = pgTable(
  'cell_meetings',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * Whose meeting. `cascade`, unlike most of this schema: a cell meeting has
     * no meaning without its cell, and leaving orphans would put rows in the
     * reports belonging to nobody. `deleteGroup` refuses while a cell has
     * meetings anyway, so this is the backstop rather than the normal path.
     */
    cellId: uuid('cell_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),

    meetingDate: date('meeting_date').notNull(),

    /**
     * When it actually started, which is not the same as when it was meant to.
     * Nullable because somebody entering last week's meeting from a notebook
     * genuinely does not know.
     */
    startedAt: timestamp('started_at', { withTimezone: true }),

    /**
     * Whose house. A **member**, like a cell's leader and for the same reason
     * (§4.3): hosting is a fact about the church, having a login is a fact
     * about the app. `set null` so deleting a member never deletes the record
     * of a meeting that happened.
     */
    hostMemberId: uuid('host_member_id').references(() => members.id, {
      onDelete: 'set null',
    }),

    /** Free text, because "the usual place" and a GhanaPost code both happen. */
    venue: text('venue'),

    /**
     * People who came who are not on the roll, counted but not named.
     *
     * A plain count, separate from the named visitors below, because the
     * honest answer on a Monday evening is often "about six". Forcing names
     * would get zero recorded instead of six.
     */
    visitorCount: integer('visitor_count').notNull().default(0),

    /** The leader's own note. Pastoral, not structured. */
    notes: text('notes'),

    /**
     * Offering in **pesewas**, not cedis, and an integer.
     *
     * A float would accumulate rounding error across a year of sums, and this
     * is money somebody will be asked to account for. Null means "not
     * recorded", which is different from zero — zero is a meeting that
     * collected nothing.
     */
    offeringMinor: integer('offering_minor'),

    /**
     * Set when the leader says the meeting's roll is finished.
     *
     * Same role as `group_rolls.completed_at` for a Sunday: it separates "no
     * attendance recorded because nobody came" from "no attendance recorded
     * because nobody has entered it yet". It does **not** make anybody absent.
     */
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: text('completed_by').references(() => user.id, { onDelete: 'set null' }),
    /** Cell size when the roll finished, so a historical rate stays honest. */
    rosterSizeAtClose: integer('roster_size_at_close'),

    recordedBy: text('recorded_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /*
     * One meeting per cell per day. A cell that genuinely meets twice in a day
     * is not a thing here, and without this a double-tapped "create" leaves
     * two half-marked rolls that both look real in the reports.
     */
    unique('cell_meetings_cell_date_unique').on(t.cellId, t.meetingDate),
    index('cell_meetings_cell_idx').on(t.cellId),
    index('cell_meetings_date_idx').on(t.meetingDate),
  ],
)

/**
 * Who was at a cell meeting. **Presence only**, exactly like `attendance`.
 *
 * There is no status column and no "absent" row: a member of the cell with no
 * row here did not come, provided the meeting's roll was completed. Same
 * reasoning as §4.1, and the reason there is no `status` enum is that this
 * feature deliberately never feeds the absence streak, so an `excused` value
 * would describe nothing.
 */
export const cellMeetingAttendance = pgTable(
  'cell_meeting_attendance',
  {
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => cellMeetings.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    recordedBy: text('recorded_by').references(() => user.id, { onDelete: 'set null' }),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /* The backstop against double counting, as on `attendance`. */
    primaryKey({ columns: [t.meetingId, t.memberId] }),
    index('cell_meeting_attendance_member_idx').on(t.memberId),
  ],
)

/**
 * A visitor named at a cell meeting, before anybody decides they are a member.
 *
 * Separate from `members` on purpose. A cell meeting is where new people most
 * often appear first, and the leader entering it has no business creating roll
 * records — that is `members.create`, held by few, and it would put unreviewed
 * names into the roster the whole duplicate queue exists to protect.
 *
 * So this is a holding pen with a pointer: `convertedMemberId` is filled in
 * when somebody with the right permission turns a visitor into a member, which
 * keeps the history ("they first showed up at Grace cell in March") instead of
 * replacing it.
 */
export const cellMeetingVisitors = pgTable(
  'cell_meeting_visitors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => cellMeetings.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Normalised at entry like every other number in the app. Often absent. */
    phoneE164: text('phone_e164'),
    notes: text('notes'),
    /** Set once this visitor has been made a member. Null until then. */
    convertedMemberId: uuid('converted_member_id').references(() => members.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('cell_meeting_visitors_meeting_idx').on(t.meetingId)],
)

export type CellMeeting = typeof cellMeetings.$inferSelect
export type NewCellMeeting = typeof cellMeetings.$inferInsert
export type CellMeetingAttendanceRow = typeof cellMeetingAttendance.$inferSelect
export type CellMeetingVisitor = typeof cellMeetingVisitors.$inferSelect
