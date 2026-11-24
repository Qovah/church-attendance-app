import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { boolean, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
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
 * Regions, cells and ministries all live here, distinguished by `type`.
 *
 * The distinction matters (ARCHITECTURE.md §4.3):
 *   - type 'region'   -> holds cells, never members. Its leader is accountable
 *                        for whether the cells under them reported.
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

    /**
     * The hierarchy: a cell's parent is its **region**.
     *
     * Null means different things per type, all of them legitimate:
     *   - on a region  -> always null; a region is the top of the tree.
     *   - on a ministry -> always null; ministries are church-wide, because a
     *                      choir spans regions and filing it under one would
     *                      make the other regions' singers invisible to it.
     *   - on a cell    -> not yet filed under a region. Migration 0029 parents
     *                      every existing cell to the seeded "Unassigned"
     *                      region rather than leaving nulls, so this should be
     *                      empty in practice and is worth a health flag.
     *
     * `onDelete: 'set null'` rather than cascade: deleting a region must never
     * take its cells — and with them `members.primaryCellId` — down with it.
     * `deleteGroup` refuses while children remain anyway; this is the backstop.
     */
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
     * Marks a built-in catch-all: the app created it, looks it up by this flag,
     * and refuses to let it be renamed, archived or deleted.
     *
     * Members with no real cell land in one so the gap is *visible* rather than
     * silently rendering them absent every week forever.
     *
     * There are now several, because regions arrived:
     *   - one **region**, the seeded "Unassigned" region, for cells nobody has
     *     filed yet. It is the only region with this flag.
     *   - one **cell** per region, also named "Unassigned" — so a region leader
     *     can see and chase the people in their region who are in no cell. The
     *     unique index below is what permits the repeated name.
     *
     * So this flag answers "is this a built-in bucket", not "is this *the*
     * bucket". Code wanting the church-wide fallback — the import, and a new
     * member created with no cell — wants the bucket of the Unassigned region
     * specifically, which is what `unassignedFallbackCellId()` resolves.
     */
    isUnassignedBucket: boolean('is_unassigned_bucket').notNull().default(false),

    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /*
     * Unique per parent, not per type — two regions may each have a cell
     * called "Grace", and every region has its own cell called "Unassigned".
     * A church that reuses cell names across towns is normal; forbidding it
     * would push someone into "Grace 2".
     *
     * `nullsNotDistinct` is load-bearing. Postgres treats NULLs as distinct by
     * default, so without it the parentless rows — every ministry, every
     * region — would lose uniqueness entirely and the church could end up with
     * two choirs. Requires PG15+, which Neon is well past.
     */
    unique('groups_parent_name_type_unique').on(t.parentId, t.name, t.type).nullsNotDistinct(),
    index('groups_type_idx').on(t.type),
    index('groups_leader_idx').on(t.leaderMemberId),
    /* Listing a region's cells, and counting unfiled ones. */
    index('groups_parent_idx').on(t.parentId),
  ],
)

export type Group = typeof groups.$inferSelect
export type NewGroup = typeof groups.$inferInsert
