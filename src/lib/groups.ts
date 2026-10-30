/**
 * Group kinds and their human labels.
 *
 * Client-safe on purpose. These are UI strings and a `z.enum` source, needed
 * by both the group screens and the server functions that validate input; if
 * they lived in `src/lib/server/groups.ts` that module would no longer be
 * all-`createServerFn`, so a route importing a label would pull the database
 * schema into the browser bundle (CLAUDE.md §1).
 *
 * The asymmetry behind the two values is documented where it is enforced, in
 * `src/lib/server/groups.ts`: a **cell** owns attendance, a **ministry** is
 * overlapping segmentation and never marks a roll.
 */
export const GROUP_TYPES = ['cell', 'ministry'] as const
export type GroupType = (typeof GROUP_TYPES)[number]

export const GROUP_TYPE_LABELS: Record<GroupType, string> = {
  cell: 'Cell',
  ministry: 'Ministry',
}

export const GROUP_TYPE_PLURALS: Record<GroupType, string> = {
  cell: 'Cells',
  ministry: 'Ministries',
}
