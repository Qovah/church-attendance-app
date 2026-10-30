import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { groupTypeEnum } from './enums'
/*
 * `groups` and `members` now reference each other — a member points at their
 * primary cell, and a cell points at the member who leads it. That is a real
 * mutual foreign key in the domain, not an accident of file layout, so the
 * import cycle is declared rather than worked around.
 *
 * It is inert at runtime: both directions go through drizzle's lazy
 * `(): AnyPgColumn =>` thunk, so neither module needs the other's binding
 * while it is still evaluating. The same thunk already handles the self
 * references on `groups.parentId` and `members.mergedIntoId`.
 */
// oxlint-disable-next-line import/no-cycle
import { members } from './members'

/**
 * Cells and ministries both live here, distinguished by `type`.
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

    /**
     * Who marks this group's roll. Null means nobody is named for it.
     *
     * A **member**, not a user, and that is the whole point: of ~910 people on
     * the roll only a handful have logins, so pointing this at `user.id` meant
     * the leader picker could offer two names and the other 908 cell leaders
     * were unnameable. Leading a cell is a fact about the church; having an
     * account is a fact about the app, and the two are deliberately not the
     * same thing — app access reaches member data including ~302 minors, so it
     * is granted by an explicit "Give access" action on the member record
     * (`grantMemberAccess`), never as a side effect of being named here.
     *
     * `members.userId` is the link when a leader does also have a login.
     */
    leaderMemberId: uuid('leader_member_id').references((): AnyPgColumn => members.id, {
      onDelete: 'set null',
    }),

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
    index('groups_leader_idx').on(t.leaderMemberId),
  ],
)

export type Group = typeof groups.$inferSelect
export type NewGroup = typeof groups.$inferInsert
