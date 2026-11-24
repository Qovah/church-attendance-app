/**
 * Group kinds, their human labels, and the hierarchy rules.
 *
 * Client-safe on purpose. These are UI strings and a `z.enum` source, needed
 * by both the group screens and the server functions that validate input; if
 * they lived in `src/lib/server/groups.ts` that module would no longer be
 * all-`createServerFn`, so a route importing a label would pull the database
 * schema into the browser bundle (CLAUDE.md §1).
 *
 * The asymmetry behind the three values is documented where it is enforced, in
 * `src/lib/server/groups.ts`: a **region** holds cells, a **cell** owns
 * attendance, a **ministry** is overlapping segmentation and never marks a
 * roll.
 */
export const GROUP_TYPES = ['region', 'cell', 'ministry'] as const
export type GroupType = (typeof GROUP_TYPES)[number]

export const GROUP_TYPE_LABELS: Record<GroupType, string> = {
  region: 'Region',
  cell: 'Cell',
  ministry: 'Ministry',
}

export const GROUP_TYPE_PLURALS: Record<GroupType, string> = {
  region: 'Regions',
  cell: 'Cells',
  ministry: 'Ministries',
}

/**
 * The name the app gives every built-in catch-all, for both the Unassigned
 * region and the one Unassigned cell inside each region.
 *
 * Shared so the seed, the migration check and the UI agree on the spelling.
 * Finding a bucket is always done by `isUnassignedBucket`, never by matching
 * this string — the flag is the contract, this is just what it is called.
 */
export const UNASSIGNED_NAME = 'Unassigned'

/**
 * Which types may sit under a region.
 *
 * Exactly one, and that is the design: a ministry is church-wide because a
 * choir spans regions, and a region under a region would be the Zone layer
 * nobody has asked for yet.
 */
export function canHaveRegion(type: GroupType): boolean {
  return type === 'cell'
}

/**
 * How a cell is named when it is shown outside its region's card — a member's
 * record, a leader picker, an export column.
 *
 * Needed because every region has a cell called "Unassigned": on its own that
 * string cannot say *whose* unassigned, and three rows reading "Unassigned" in
 * one dropdown is how somebody files a member under the wrong region.
 */
export function qualifiedCellName(cellName: string, regionName: string | null | undefined): string {
  return regionName ? `${regionName} › ${cellName}` : cellName
}
