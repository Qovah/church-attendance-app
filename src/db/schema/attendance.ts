import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { attendanceMethodEnum, attendanceStatusEnum } from './enums'
import { groups } from './groups'
import { members } from './members'
import { services } from './services'

/**
 * Presence only. Absence is derived, never stored (ARCHITECTURE.md §4.1):
 *
 *   A member is absent from a service if they were active on that date, their
 *   cell's roll was closed for that service, and no row exists here.
 *
 * Writes are therefore proportional to people present (~500/service) rather
 * than the whole roster, and fixing a roster retroactively fixes history too.
 */
export const attendance = pgTable(
  'attendance',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),

    /** v1 only ever writes 'present'. See enums.ts. */
    status: attendanceStatusEnum('status').notNull().default('present'),

    /** Provenance: which cell's roll recorded this. */
    viaGroupId: uuid('via_group_id').references(() => groups.id, { onDelete: 'set null' }),

    method: attendanceMethodEnum('method').notNull().default('group_leader'),

    recordedBy: text('recorded_by').references(() => user.id, { onDelete: 'set null' }),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * The single most important constraint in the schema. A member counts once
     * per service no matter how many groups they belong to or how many leaders
     * tap their name.
     */
    uniqueIndex('attendance_service_member_unique').on(t.serviceId, t.memberId),
    index('attendance_member_idx').on(t.memberId),
    index('attendance_service_idx').on(t.serviceId),
    index('attendance_via_group_idx').on(t.viaGroupId),
  ],
)

export type Attendance = typeof attendance.$inferSelect
export type NewAttendance = typeof attendance.$inferInsert
