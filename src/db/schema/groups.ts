import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { groupTypeEnum } from './enums'

/**
 * Cells, ministries and departments all live here, distinguished by `type`.
 *
 * The distinction matters (ARCHITECTURE.md §4.3):
 *   - type 'cell'     -> owns attendance. Its leader marks the roll.
 *   - everything else -> segmentation only. Never marks a roll, because two
 *                        leaders marking the same person is how headcounts
 *                        get inflated.
 */
export const groups = pgTable(
  'groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    type: groupTypeEnum('type').notNull(),

    /** Optional hierarchy, e.g. a zone containing several cells. */
    parentId: uuid('parent_id').references((): AnyPgColumn => groups.id, {
      onDelete: 'set null',
    }),

    /** Who marks this group's roll. Null means nobody can — surfaced on the roster-health report. */
    leaderUserId: text('leader_user_id').references(() => user.id, { onDelete: 'set null' }),

    /**
     * Exactly one cell is the seeded "Unassigned" bucket. Members with no real
     * cell land here so the gap is *visible* rather than silently rendering
     * them absent every week forever.
     */
    isUnassignedBucket: boolean('is_unassigned_bucket').notNull().default(false),

    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('groups_name_type_unique').on(t.name, t.type),
    index('groups_type_idx').on(t.type),
    index('groups_leader_idx').on(t.leaderUserId),
  ],
)

export type Group = typeof groups.$inferSelect
export type NewGroup = typeof groups.$inferInsert
