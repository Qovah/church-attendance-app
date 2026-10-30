/**
 * Cells and ministries — CRUD.
 *
 * The asymmetry here is the whole point (ARCHITECTURE.md §4.3): a **cell** owns
 * attendance, because `members.primaryCellId` names the one group whose leader
 * marks that member present. A **ministry** is overlapping segmentation —
 * choir, ushers, media — and never marks a roll.
 *
 * That makes deleting a cell dangerous in a way deleting a ministry is not.
 * `members.primaryCellId` is `ON DELETE SET NULL`, so dropping a cell that
 * still has members silently leaves them with nobody responsible for marking
 * them — and a member nobody marks is a member who reads as *absent* every
 * single week, forever, with no error anywhere to explain why. So deletes are
 * refused while members remain, and the caller is told to reassign first.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, count, eq, isNull, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import { db } from '@/db'
import { groupMembers, groups, members } from '@/db/schema'
import { GROUP_TYPES, GROUP_TYPE_LABELS } from '@/lib/groups'
import type { GroupType } from '@/lib/groups'
import { recordAudit } from './audit'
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
  /** For cells: members who belong to it. For others: segmentation members. */
  memberCount: number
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
        memberCount: sql<number>`case when ${groups.type} = 'cell' then ${cellCount} else ${segmentCount} end`,
      })
      .from(groups)
      .leftJoin(leaderMember, eq(leaderMember.id, groups.leaderMemberId))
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
      groups: rows.map((r) => ({
        ...r,
        type: r.type as GroupType,
        memberCount: Number(r.memberCount),
      })),
      leaderOptions,
      unassignedCount: Number(unassigned[0]?.value ?? 0),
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
})

export const createGroup = createServerFn({ method: 'POST' })
  .middleware([requirePermission('groups.create')])
  .validator((data: unknown) => createGroupInput.parse(data))
  .handler(async ({ data, context }) => {
    // `groups_name_type_unique` would catch this, but a Postgres constraint
    // error is not something to show a church secretary.
    const clash = await db.query.groups.findFirst({
      where: and(eq(groups.name, data.name), eq(groups.type, data.type)),
    })
    if (clash) {
      throw new Error(
        `There is already a ${GROUP_TYPE_LABELS[data.type].toLowerCase()} called "${data.name}".`,
      )
    }

    const [created] = await db
      .insert(groups)
      .values({
        name: data.name,
        type: data.type,
        leaderMemberId: data.leaderMemberId ?? null,
        description: data.description ?? null,
      })
      .returning({ id: groups.id })

    if (!created) throw new Error('Could not create that group.')

    await recordAudit({
      actorUserId: context.user.id,
      action: 'group.created',
      entityType: 'group',
      entityId: created.id,
      after: { name: data.name, type: data.type, leaderMemberId: data.leaderMemberId ?? null },
    })

    return { id: created.id, name: data.name, type: data.type }
  })

const updateGroupInput = z.object({
  id: z.string().uuid(),
  name: nameSchema,
  leaderMemberId: z.string().uuid().nullable(),
  description: z.string().trim().max(500).nullable(),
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

    const clash = await db.query.groups.findFirst({
      where: and(
        eq(groups.name, data.name),
        eq(groups.type, existing.type),
        ne(groups.id, data.id),
      ),
    })
    if (clash) {
      throw new Error(
        `There is already a ${GROUP_TYPE_LABELS[existing.type as GroupType].toLowerCase()} called "${data.name}".`,
      )
    }

    await db
      .update(groups)
      .set({
        name: data.name,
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
        leaderMemberId: existing.leaderMemberId,
        description: existing.description,
      },
      after: {
        name: data.name,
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

    const [childCount] = await db
      .select({ value: count() })
      .from(groups)
      .where(eq(groups.parentId, data.id))
    if (Number(childCount?.value ?? 0) > 0) {
      throw new Error(`${existing.name} has groups nested under it. Move those out first.`)
    }

    await db.delete(groups).where(eq(groups.id, data.id))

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
