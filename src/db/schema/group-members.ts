import { date, index, pgTable, primaryKey, uuid } from 'drizzle-orm/pg-core'
import { groupMemberRoleEnum } from './enums'
import { groups } from './groups'
import { members } from './members'

/**
 * Overlapping group membership — choir, ushers, media, protocol.
 *
 * This is for segmentation, NOT for attendance. A member's attendance owner is
 * `members.primaryCellId`, exactly one cell. Lives in its own file purely to
 * keep the foreign-key import graph acyclic.
 */
export const groupMembers = pgTable(
  'group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    role: groupMemberRoleEnum('role').notNull().default('member'),
    joinedAt: date('joined_at'),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.memberId] }),
    index('group_members_member_idx').on(t.memberId),
  ],
)

export type GroupMember = typeof groupMembers.$inferSelect
