/**
 * Plain helpers for the region → cell hierarchy.
 *
 * **Why this file exists at all**: these are not `createServerFn`s, and
 * `src/lib/server/groups.ts` is imported by `/groups`. A plain export beside
 * those server functions would stop TanStack Start stubbing that module and
 * ship `@/db/schema` to the browser (CLAUDE.md §1). No component imports this
 * module, so it is free to be ordinary functions — the same arrangement as
 * `roster-filters.ts` and `absence.ts`.
 *
 * The invariants everything here maintains:
 *
 *   - every cell has a region (`parentId`), never null;
 *   - every region has exactly one cell flagged `isUnassignedBucket`;
 *   - exactly one region is itself flagged `isUnassignedBucket`, and it is the
 *     church-wide fallback for a cell nobody has filed yet;
 *   - a region's `parentId` is always null. Two levels, no deeper.
 */
import { and, asc, eq, isNull } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from '@/db'
import { groups } from '@/db/schema'
import { UNASSIGNED_NAME, qualifiedCellName } from '@/lib/groups'

type Db = typeof db
/** Accepts a transaction as readily as the pool, so callers can compose. */
type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * The seeded catch-all region, created by migration 0029 and ensured by the
 * seed script.
 *
 * Throws rather than returning null: a database without it is misconfigured in
 * a way that makes "which region is this cell in" unanswerable, and silently
 * carrying on is how a null spreads into every report.
 */
export async function requireUnassignedRegionId(exec: Executor = db): Promise<string> {
  const region = await exec.query.groups.findFirst({
    where: and(eq(groups.type, 'region'), eq(groups.isUnassignedBucket, true)),
    columns: { id: true },
  })
  if (!region) {
    throw new Error(
      'There is no "Unassigned" region. Run `pnpm db:migrate` and then `pnpm db:seed`.',
    )
  }
  return region.id
}

/**
 * The cell a member lands in when nothing better is known — the Unassigned
 * bucket of the Unassigned region.
 *
 * Deliberately *not* "the first row with `isUnassignedBucket`": every region
 * has one of those now, so that query returns whichever row Postgres felt like
 * and would scatter imported members across regions at random.
 */
export async function unassignedFallbackCellId(exec: Executor = db): Promise<string> {
  const regionId = await requireUnassignedRegionId(exec)
  const cell = await exec.query.groups.findFirst({
    where: and(
      eq(groups.type, 'cell'),
      eq(groups.isUnassignedBucket, true),
      eq(groups.parentId, regionId),
    ),
    columns: { id: true },
  })
  if (!cell) {
    throw new Error(
      'The "Unassigned" region has no "Unassigned" cell to put members in. Run `pnpm db:seed`.',
    )
  }
  return cell.id
}

/**
 * Give a region its Unassigned cell if it has none, and return that cell's id.
 *
 * Called when a region is created, so a region leader always has somewhere to
 * park a member of their region who is not yet in a cell. Idempotent, so it is
 * safe from the seed script and from a repaired database alike.
 */
export async function ensureRegionBucketCell(exec: Executor, regionId: string): Promise<string> {
  const existing = await exec.query.groups.findFirst({
    where: and(
      eq(groups.type, 'cell'),
      eq(groups.isUnassignedBucket, true),
      eq(groups.parentId, regionId),
    ),
    columns: { id: true },
  })
  if (existing) return existing.id

  const [created] = await exec
    .insert(groups)
    .values({
      name: UNASSIGNED_NAME,
      type: 'cell',
      parentId: regionId,
      isUnassignedBucket: true,
      description: 'Members in this region who are not in a cell yet.',
    })
    .returning({ id: groups.id })

  if (!created) throw new Error('Could not create that region’s "Unassigned" cell.')
  return created.id
}

/**
 * Every cell as a pickable option, named so a human can tell two apart.
 *
 * Shared by the segment builder, the campaign audience summary and the segment
 * preview, all of which show a flat list of cells outside any region card. In
 * such a list a bare name is not enough: every region has a cell called
 * "Unassigned", so three identical rows would appear and picking the wrong one
 * targets the wrong region's people with real SMS.
 *
 * `activeOnly` because the builder offers live cells while a summary must
 * still be able to name an archived one a saved segment refers to.
 */
export async function listCellOptions(
  options: { activeOnly?: boolean } = {},
): Promise<{ id: string; name: string }[]> {
  const region = alias(groups, 'cell_region_opt')
  const rows = await db
    .select({ id: groups.id, name: groups.name, regionName: region.name })
    .from(groups)
    .leftJoin(region, eq(region.id, groups.parentId))
    .where(
      options.activeOnly
        ? and(eq(groups.type, 'cell'), eq(groups.isActive, true))
        : eq(groups.type, 'cell'),
    )
    .orderBy(asc(region.name), asc(groups.name))

  return rows.map((r) => ({ id: r.id, name: qualifiedCellName(r.name, r.regionName) }))
}

/**
 * Cells with no region, which migration 0029 should have left at zero.
 *
 * Reported rather than auto-repaired: a count that will not go down is a
 * signal that something is writing cells without a region, and quietly fixing
 * it every page load would hide that.
 */
export async function countUnfiledCells(exec: Executor = db): Promise<number> {
  const rows = await exec
    .select({ id: groups.id })
    .from(groups)
    .where(and(eq(groups.type, 'cell'), isNull(groups.parentId)))
  return rows.length
}
