/**
 * Regions, cells and ministries — CRUD.
 *
 * The asymmetry here is the whole point (ARCHITECTURE.md §4.3): a **cell** owns
 * attendance, because `members.primaryCellId` names the one group whose leader
 * marks that member present. A **region** holds cells and never members, so its
 * leader's accountability is whether the cells under them reported. A
 * **ministry** is overlapping segmentation — choir, ushers, media — and never
 * marks a roll.
 *
 * Hence three rules this module enforces and nothing else may bypass:
 *   - a cell always has a region, defaulting to the seeded "Unassigned" one;
 *   - a region and a ministry never have a parent;
 *   - a region always has exactly one "Unassigned" cell of its own.
 *
 * That makes deleting a cell dangerous in a way deleting a ministry is not.
 * `members.primaryCellId` is `ON DELETE SET NULL`, so dropping a cell that
 * still has members silently leaves them with nobody responsible for marking
 * them — and a member nobody marks is a member who reads as *absent* every
 * single week, forever, with no error anywhere to explain why. So deletes are
 * refused while members remain, and the caller is told to reassign first.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, count, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import { db } from '@/db'
import { groupMembers, groups, members } from '@/db/schema'
import { GROUP_TYPES, GROUP_TYPE_LABELS, canHaveRegion } from '@/lib/groups'
import type { GroupType } from '@/lib/groups'
import { recordAudit } from './audit'
import { countUnfiledCells, ensureRegionBucketCell, requireUnassignedRegionId } from './group-tree'
import { requirePermission } from './middleware'
import { notMerged } from './roster-filters'

/*
 * Aliases, because both of these tables appear twice in one statement now that
 * a leader is a member: `members` is joined once as the group's leader and
 * once as the people the group holds, and `groups` is joined as a member's own
 * primary cell while `groups` is also the row being selected.
 */
const leaderMember = alias(members, 'leader_member')
const leaderCell = alias(groups, 'leader_cell')
/** A cell seen from its region, for counting a region's cells and members. */
const regionCell = alias(groups, 'region_cell')
/** The region a cell sits under, joined for its name. */
const parentRegion = alias(groups, 'parent_region')

export type GroupRow = {
  id: string
  name: string
  type: GroupType
  description: string | null
  isActive: boolean
  isUnassignedBucket: boolean
  /** A member, not a user — see the column comment on `groups.leaderMemberId`. */
  leaderMemberId: string | null
  leaderName: string | null
  /**
   * For cells: members who belong to it. For regions: members in every cell
   * under it. For ministries: segmentation members.
   */
  memberCount: number
  /** A cell's region. Null on a region and on a ministry, always. */
  regionId: string | null
  regionName: string | null
  /** Regions only: how many cells sit under them. Zero for other types. */
  cellCount: number
}

/**
 * One row of the leader picker.
 *
 * `cellName` and `membershipStage` are carried for disambiguation, not
 * decoration: this roster has real duplicate names, so a bare list of 910
 * names cannot be chosen from correctly. Deliberately no phone number — about
 * 70 members have none and must still be selectable, so a phone can never be
 * what identifies a row.
 */
export type LeaderOption = {
  id: string
  name: string
  cellName: string | null
  membershipStage: string
}

export type GroupsPayload = {
  groups: GroupRow[]
  /**
   * Every member who could lead a group — all ~910 of them, not the two with
   * logins. Leading a cell is a fact about the church; having an account is a
   * fact about the app (DECISIONS.md §2).
   */
  leaderOptions: LeaderOption[]
  /**
   * Members nobody is responsible for marking — the gap that makes people
   * invisible. Counts both a null `primaryCellId` and the "Unassigned" bucket,
   * because those are the same situation wearing different clothes: the
   * importer parks everyone in the bucket, so a null is actually the rarer of
   * the two and counting only nulls reported a reassuring zero while all 910
   * members sat unmarked.
   */
  unassignedCount: number
  /**
   * Cells with no region at all, which migration 0029 left at zero and which
   * should stay there. Surfaced rather than repaired: a number that climbs
   * means something is creating cells without a region, and that is worth
   * seeing rather than quietly patching on every page load.
   */
  unfiledCellCount: number
}

export const fetchGroups = createServerFn({ method: 'GET' })
  .middleware([requirePermission('groups.read')])
  .handler(async (): Promise<GroupsPayload> => {
    /*
     * Two different notions of "member count", because the two kinds of group
     * mean different things. A cell's count is how many people it is
     * responsible for marking; a ministry's is how many people are in it.
     * Counted as correlated subqueries so one query returns the whole page.
     */
    const cellCount = sql<number>`(
      select count(*) from ${members}
      where ${members.primaryCellId} = ${groups.id}
        and ${members.mergedIntoId} is null
    )`

    const segmentCount = sql<number>`(
      select count(*) from ${groupMembers}
      inner join ${members} on ${members.id} = ${groupMembers.memberId}
      where ${groupMembers.groupId} = ${groups.id}
        and ${members.mergedIntoId} is null
    )`

    /*
     * A region's two numbers — its cells, and the members in those cells —
     * come from their own grouped queries rather than correlated subqueries
     * inside the big select.
     *
     * The subquery version does not work, and fails in a way worth recording.
     * Both would need `groups` a second time under an alias, and interpolating
     * a drizzle alias into a `sql` template emits only the alias name: the
     * `from` clause came out as `from "region_cell"`, a relation that does not
     * exist, and the whole page 500s. (The neighbouring trap, where an
     * *unaliased* self-reference silently resolves both sides to the same
     * table and returns 0 with no error at all, is ARCHITECTURE.md §3.5 item
     * 12.) Two small grouped queries are legible and cannot do either.
     */
    const [cellsPerRegion, membersPerRegion] = await Promise.all([
      db
        .select({ regionId: groups.parentId, value: count() })
        .from(groups)
        .where(eq(groups.type, 'cell'))
        .groupBy(groups.parentId),
      db
        .select({ regionId: regionCell.parentId, value: count() })
        .from(members)
        .innerJoin(regionCell, eq(regionCell.id, members.primaryCellId))
        .where(notMerged)
        .groupBy(regionCell.parentId),
    ])

    const cellCountByRegion = new Map(
      cellsPerRegion.map((r) => [r.regionId, Number(r.value)] as const),
    )
    const memberCountByRegion = new Map(
      membersPerRegion.map((r) => [r.regionId, Number(r.value)] as const),
    )

    const rows = await db
      .select({
        id: groups.id,
        name: groups.name,
        type: groups.type,
        description: groups.description,
        isActive: groups.isActive,
        isUnassignedBucket: groups.isUnassignedBucket,
        leaderMemberId: groups.leaderMemberId,
        leaderName: leaderMember.displayName,
        /* Regions get theirs from the grouped queries above, not from here. */
        memberCount: sql<number>`case when ${groups.type} = 'cell' then ${cellCount} else ${segmentCount} end`,
        regionId: groups.parentId,
        regionName: parentRegion.name,
      })
      .from(groups)
      .leftJoin(leaderMember, eq(leaderMember.id, groups.leaderMemberId))
      .leftJoin(parentRegion, eq(parentRegion.id, groups.parentId))
      /* Enum order is region, cell, ministry — the hierarchy, deliberately. */
      .orderBy(asc(groups.type), asc(groups.name))

    const [leaderOptions, unassigned] = [
      /*
       * Every live member, ordered by name. Not filtered to those with a
       * phone number: ~70 have none and a cell leader without a mobile is an
       * ordinary thing here, so filtering on one would quietly make those
       * people unleadable.
       */
      await db
        .select({
          id: members.id,
          name: members.displayName,
          cellName: leaderCell.name,
          membershipStage: members.membershipStage,
        })
        .from(members)
        .leftJoin(leaderCell, eq(leaderCell.id, members.primaryCellId))
        .where(and(notMerged, ne(members.status, 'deceased')))
        .orderBy(asc(members.displayName)),

      await db
        .select({ value: count() })
        .from(members)
        .leftJoin(groups, eq(groups.id, members.primaryCellId))
        .where(
          and(or(isNull(members.primaryCellId), eq(groups.isUnassignedBucket, true)), notMerged),
        ),
    ]

    return {
      groups: rows.map((r) => {
        const type = r.type as GroupType
        return {
          ...r,
          type,
          memberCount:
            type === 'region' ? (memberCountByRegion.get(r.id) ?? 0) : Number(r.memberCount),
          cellCount: type === 'region' ? (cellCountByRegion.get(r.id) ?? 0) : 0,
        }
      }),
      leaderOptions,
      unassignedCount: Number(unassigned[0]?.value ?? 0),
      unfiledCellCount: await countUnfiledCells(),
    }
  })

const nameSchema = z
  .string()
  .trim()
  .min(2, 'Give the group a name.')
  .max(80, 'That name is too long to fit in the attendance list.')

const createGroupInput = z.object({
  name: nameSchema,
  type: z.enum(GROUP_TYPES),
  leaderMemberId: z.string().uuid().nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  /**
   * The region a new cell goes under. Omitted means the seeded "Unassigned"
   * region — never null in the row, so "every cell has a region" holds even
   * when the caller did not think about it.
   */
  regionId: z.string().uuid().nullable().optional(),
})

/**
 * Resolve and validate the parent for a group of this type.
 *
 * Returns the region id for a cell and null for anything else, so a ministry
 * can never acquire a parent by a stray field in a POST body — and every one
 * of these is publicly POST-able (CLAUDE.md §2).
 */
async function resolveRegionId(
  type: GroupType,
  requested: string | null | undefined,
): Promise<string | null> {
  if (!canHaveRegion(type)) {
    if (requested) {
      throw new Error(
        `A ${GROUP_TYPE_LABELS[type].toLowerCase()} does not sit under a region. ` +
          'Only cells do.',
      )
    }
    return null
  }

  if (!requested) return await requireUnassignedRegionId()

  const region = await db.query.groups.findFirst({
    where: eq(groups.id, requested),
    columns: { id: true, type: true, name: true, isActive: true },
  })
  if (!region) throw new Error('That region no longer exists.')
  if (region.type !== 'region') {
    throw new Error(`${region.name} is not a region, so a cell cannot sit under it.`)
  }
  if (!region.isActive) {
    throw new Error(`${region.name} is archived. Restore it before putting cells in it.`)
  }
  return region.id
}

export const createGroup = createServerFn({ method: 'POST' })
  .middleware([requirePermission('groups.create')])
  .validator((data: unknown) => createGroupInput.parse(data))
  .handler(async ({ data, context }) => {
    const regionId = await resolveRegionId(data.type, data.regionId)

    // `groups_parent_name_type_unique` would catch this, but a Postgres
    // constraint error is not something to show a church secretary. Scoped to
    // the region, because two regions may each have a "Grace" cell.
    const clash = await db.query.groups.findFirst({
      where: and(
        eq(groups.name, data.name),
        eq(groups.type, data.type),
        regionId === null ? isNull(groups.parentId) : eq(groups.parentId, regionId),
      ),
    })
    if (clash) {
      throw new Error(
        `There is already a ${GROUP_TYPE_LABELS[data.type].toLowerCase()} called "${data.name}"${
          data.type === 'cell' ? ' in that region' : ''
        }.`,
      )
    }

    /*
     * One transaction, because a region without its "Unassigned" cell is a
     * region whose leader has nowhere to put a member who is not in a cell —
     * and `unassignedFallbackCellId` would start finding two buckets in one
     * region if a retry created a second.
     */
    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(groups)
        .values({
          name: data.name,
          type: data.type,
          parentId: regionId,
          leaderMemberId: data.leaderMemberId ?? null,
          description: data.description ?? null,
        })
        .returning({ id: groups.id })

      if (!row) throw new Error('Could not create that group.')
      if (data.type === 'region') await ensureRegionBucketCell(tx, row.id)
      return row
    })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'group.created',
      entityType: 'group',
      entityId: created.id,
      after: {
        name: data.name,
        type: data.type,
        regionId,
        leaderMemberId: data.leaderMemberId ?? null,
      },
    })

    return { id: created.id, name: data.name, type: data.type }
  })

const updateGroupInput = z.object({
  id: z.string().uuid(),
  name: nameSchema,
  leaderMemberId: z.string().uuid().nullable(),
  description: z.string().trim().max(500).nullable(),
  /**
   * Move a cell to another region. Omitted leaves it where it is, so a caller
   * that only wants to rename cannot move a cell by forgetting a field.
   */
  regionId: z.string().uuid().optional(),
})

/**
 * Rename, re-lead or re-describe a group.
 *
 * `type` is deliberately not editable. Flipping a ministry into a cell would
 * make it an attendance owner that no member points at, and flipping a cell
 * into a ministry would strip the attendance owner from everyone in it. Both
 * are destructive in ways a rename dialog should not be able to do quietly —
 * create the right kind of group and reassign instead.
 */
export const updateGroup = createServerFn({ method: 'POST' })
  .middleware([requirePermission('groups.update')])
  .validator((data: unknown) => updateGroupInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.groups.findFirst({ where: eq(groups.id, data.id) })
    if (!existing) throw new Error('That group no longer exists.')

    if (existing.isUnassignedBucket && data.name !== existing.name) {
      throw new Error(
        'The "Unassigned" bucket cannot be renamed — the app looks for it when a member has no cell.',
      )
    }

    const type = existing.type as GroupType

    /*
     * Where it ends up. Unchanged unless a region was actually supplied, and
     * a bucket never moves: it is the region's own catch-all, so moving it
     * would leave that region without one and give another region two.
     */
    let regionId = existing.parentId
    if (data.regionId !== undefined && data.regionId !== existing.parentId) {
      if (existing.isUnassignedBucket) {
        throw new Error(
          'The "Unassigned" cell belongs to its region and cannot be moved. ' +
            'Move its members instead.',
        )
      }
      regionId = await resolveRegionId(type, data.regionId)
    }

    const clash = await db.query.groups.findFirst({
      where: and(
        eq(groups.name, data.name),
        eq(groups.type, existing.type),
        regionId === null ? isNull(groups.parentId) : eq(groups.parentId, regionId),
        ne(groups.id, data.id),
      ),
    })
    if (clash) {
      throw new Error(
        `There is already a ${GROUP_TYPE_LABELS[type].toLowerCase()} called "${data.name}"${
          type === 'cell' ? ' in that region' : ''
        }.`,
      )
    }

    await db
      .update(groups)
      .set({
        name: data.name,
        parentId: regionId,
        leaderMemberId: data.leaderMemberId,
        description: data.description,
        updatedAt: new Date(),
      })
      .where(eq(groups.id, data.id))

    await recordAudit({
      actorUserId: context.user.id,
      action: 'group.updated',
      entityType: 'group',
      entityId: data.id,
      before: {
        name: existing.name,
        regionId: existing.parentId,
        leaderMemberId: existing.leaderMemberId,
        description: existing.description,
      },
      after: {
        name: data.name,
        regionId,
        leaderMemberId: data.leaderMemberId,
        description: data.description,
      },
    })

    return { ok: true as const }
  })

const setActiveInput = z.object({
  id: z.string().uuid(),
  isActive: z.boolean(),
})

/**
 * Archive or restore. This is the safe alternative to deleting: the group stops
 * appearing in pickers but its history, and any attendance recorded against it,
 * stays intact.
 */
export const setGroupActive = createServerFn({ method: 'POST' })
  .middleware([requirePermission('groups.update')])
  .validator((data: unknown) => setActiveInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.groups.findFirst({ where: eq(groups.id, data.id) })
    if (!existing) throw new Error('That group no longer exists.')

    if (existing.isUnassignedBucket && !data.isActive) {
      throw new Error(
        'The "Unassigned" bucket cannot be archived — it is where members with no cell are collected.',
      )
    }

    /*
     * Archiving a region must not strand its cells. A region's own
     * "Unassigned" bucket does not count as a reason to refuse — every region
     * has one by construction — but it must be empty, which the member check
     * below covers for the cells themselves.
     */
    if (!data.isActive && existing.type === 'region') {
      const children = await db
        .select({ id: groups.id, name: groups.name, isUnassignedBucket: groups.isUnassignedBucket })
        .from(groups)
        .where(and(eq(groups.parentId, data.id), eq(groups.type, 'cell')))

      const realCells = children.filter((c) => !c.isUnassignedBucket)
      if (realCells.length > 0) {
        throw new Error(
          `${existing.name} still has ${realCells.length} ${realCells.length === 1 ? 'cell' : 'cells'} in it. ` +
            'Move them to another region first.',
        )
      }

      const [parked] = await db
        .select({ value: count() })
        .from(members)
        .innerJoin(groups, eq(groups.id, members.primaryCellId))
        .where(and(eq(groups.parentId, data.id), notMerged))
      const parkedCount = Number(parked?.value ?? 0)
      if (parkedCount > 0) {
        throw new Error(
          `${existing.name} still has ${parkedCount} ${parkedCount === 1 ? 'member' : 'members'} waiting for a cell. ` +
            'Move them to a cell in another region first, otherwise nobody will be looking after them.',
        )
      }
    }

    if (!data.isActive && existing.type === 'cell') {
      const [held] = await db
        .select({ value: count() })
        .from(members)
        .where(and(eq(members.primaryCellId, data.id), notMerged))

      const heldCount = Number(held?.value ?? 0)
      if (heldCount > 0) {
        throw new Error(
          `${existing.name} still has ${heldCount} ${heldCount === 1 ? 'member' : 'members'}. ` +
            'Move them to another cell first, otherwise nobody will be marking them and they will show as absent every week.',
        )
      }
    }

    await db
      .update(groups)
      .set({ isActive: data.isActive, updatedAt: new Date() })
      .where(eq(groups.id, data.id))

    await recordAudit({
      actorUserId: context.user.id,
      action: data.isActive ? 'group.restored' : 'group.archived',
      entityType: 'group',
      entityId: data.id,
      before: { isActive: existing.isActive },
      after: { isActive: data.isActive },
    })

    return { ok: true as const }
  })

const deleteGroupInput = z.object({ id: z.string().uuid() })

/**
 * Permanent delete, allowed only when nothing depends on the group.
 *
 * Refused while members remain rather than cascading, for the reason in the
 * module comment: the FK is `SET NULL`, so a cascade would quietly produce
 * members nobody is responsible for. Archiving is almost always what the user
 * actually wants; this exists for the group created by a typo.
 */
export const deleteGroup = createServerFn({ method: 'POST' })
  .middleware([requirePermission('groups.delete')])
  .validator((data: unknown) => deleteGroupInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.groups.findFirst({ where: eq(groups.id, data.id) })
    if (!existing) throw new Error('That group no longer exists.')

    if (existing.isUnassignedBucket) {
      throw new Error('The "Unassigned" bucket is part of how the app works and cannot be deleted.')
    }

    const [owned] = await db
      .select({ value: count() })
      .from(members)
      .where(and(eq(members.primaryCellId, data.id), notMerged))
    const ownedCount = Number(owned?.value ?? 0)

    const [listed] = await db
      .select({ value: count() })
      .from(groupMembers)
      .where(eq(groupMembers.groupId, data.id))
    const listedCount = Number(listed?.value ?? 0)

    const blocking = existing.type === 'cell' ? ownedCount : listedCount
    if (blocking > 0) {
      throw new Error(
        `${existing.name} still has ${blocking} ${blocking === 1 ? 'member' : 'members'} in it. ` +
          'Move them somewhere else first, or archive the group instead to keep its history.',
      )
    }

    /*
     * Children block a delete, with one exception: a region's own "Unassigned"
     * cell. Every region is created with one, so without the exception no
     * region could ever be deleted — not even one created by a typo a minute
     * earlier. It goes with its region, inside the same transaction, and only
     * once it is known to be empty.
     */
    const children = await db
      .select({ id: groups.id, name: groups.name, isUnassignedBucket: groups.isUnassignedBucket })
      .from(groups)
      .where(eq(groups.parentId, data.id))

    const bucketIds = children.filter((c) => c.isUnassignedBucket).map((c) => c.id)
    const blockingChildren = children.filter((c) => !c.isUnassignedBucket)
    if (blockingChildren.length > 0) {
      throw new Error(
        `${existing.name} still has ${blockingChildren.length} ` +
          `${blockingChildren.length === 1 ? 'cell' : 'cells'} in it. Move those out first.`,
      )
    }

    if (bucketIds.length > 0) {
      const [parked] = await db
        .select({ value: count() })
        .from(members)
        .where(and(inArray(members.primaryCellId, bucketIds), notMerged))
      const parkedCount = Number(parked?.value ?? 0)
      if (parkedCount > 0) {
        throw new Error(
          `${existing.name} still has ${parkedCount} ${parkedCount === 1 ? 'member' : 'members'} ` +
            'waiting for a cell. Move them to a cell in another region first.',
        )
      }
    }

    await db.transaction(async (tx) => {
      if (bucketIds.length > 0) await tx.delete(groups).where(inArray(groups.id, bucketIds))
      await tx.delete(groups).where(eq(groups.id, data.id))
    })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'group.deleted',
      entityType: 'group',
      entityId: data.id,
      before: { name: existing.name, type: existing.type, description: existing.description },
    })

    return { ok: true as const, name: existing.name }
  })

const reassignInput = z.object({
  fromGroupId: z.string().uuid(),
  toGroupId: z.string().uuid(),
})

/**
 * Move every member of one cell into another.
 *
 * The prerequisite for emptying a cell so it can be archived or deleted, and
 * the reason those operations can safely refuse instead of cascading.
 */
export const reassignCellMembers = createServerFn({ method: 'POST' })
  .middleware([requirePermission('groups.update')])
  .validator((data: unknown) => reassignInput.parse(data))
  .handler(async ({ data, context }) => {
    if (data.fromGroupId === data.toGroupId) {
      throw new Error('Pick a different cell to move them into.')
    }

    const [from, to] = [
      await db.query.groups.findFirst({ where: eq(groups.id, data.fromGroupId) }),
      await db.query.groups.findFirst({ where: eq(groups.id, data.toGroupId) }),
    ]
    if (!from || !to) throw new Error('One of those cells no longer exists.')
    if (to.type !== 'cell') {
      throw new Error(
        `${to.name} is a ${GROUP_TYPE_LABELS[to.type as GroupType].toLowerCase()}, not a cell. Only a cell can be responsible for marking attendance.`,
      )
    }
    if (!to.isActive) throw new Error(`${to.name} is archived. Restore it first.`)

    const moved = await db
      .update(members)
      .set({ primaryCellId: data.toGroupId, updatedAt: new Date() })
      .where(and(eq(members.primaryCellId, data.fromGroupId), notMerged))
      .returning({ id: members.id })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'group.members_reassigned',
      entityType: 'group',
      entityId: data.fromGroupId,
      before: { cellId: data.fromGroupId, cellName: from.name, memberCount: moved.length },
      after: { cellId: data.toGroupId, cellName: to.name },
    })

    return { ok: true as const, moved: moved.length, toName: to.name }
  })
