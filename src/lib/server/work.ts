import { createServerFn } from '@tanstack/react-start'
import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { user, members } from '@/db/schema'
import { auditLog } from '@/db/schema/system'
import { followUpTasks, staffNotifications } from '@/db/schema/work'
import { can } from '@/lib/permission-catalog'
import { requirePermission } from '@/lib/server/middleware'

const pageInput = z.object({ offset: z.number().int().min(0).max(100_000).default(0) })
const taskInput = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).default(''),
  assigneeUserId: z.string().min(1).max(200),
  memberId: z.string().uuid().nullable().default(null),
  dueAt: z.string().datetime().nullable().default(null),
})

export const fetchTasks = createServerFn({ method: 'GET' })
  .middleware([requirePermission('tasks.read')])
  .validator((data: unknown) =>
    pageInput
      .extend({ status: z.enum(['open', 'completed', 'all']).default('open') })
      .parse(data ?? {}),
  )
  .handler(async ({ context, data }) => {
    const scope = can(context.permissions, 'settings.update')
      ? undefined
      : or(
          eq(followUpTasks.assigneeUserId, context.user.id),
          eq(followUpTasks.createdBy, context.user.id),
        )
    const rows = await db
      .select({
        id: followUpTasks.id,
        title: followUpTasks.title,
        description: followUpTasks.description,
        memberId: followUpTasks.memberId,
        memberName: members.displayName,
        assigneeUserId: followUpTasks.assigneeUserId,
        assigneeName: user.name,
        dueAt: followUpTasks.dueAt,
        status: followUpTasks.status,
        createdAt: followUpTasks.createdAt,
        completedAt: followUpTasks.completedAt,
      })
      .from(followUpTasks)
      .leftJoin(members, eq(members.id, followUpTasks.memberId))
      .leftJoin(user, eq(user.id, followUpTasks.assigneeUserId))
      .where(and(scope, data.status === 'all' ? undefined : eq(followUpTasks.status, data.status)))
      .orderBy(asc(followUpTasks.dueAt), desc(followUpTasks.createdAt), asc(followUpTasks.id))
      .limit(51)
      .offset(data.offset)
    return {
      evaluatedAt: new Date().toISOString(),
      rows: rows
        .slice(0, 50)
        .map((row) =>
          can(context.permissions, 'members.read')
            ? row
            : { ...row, memberId: null, memberName: null },
        ),
      hasMore: rows.length > 50,
      canCreate: can(context.permissions, 'tasks.create'),
      canUpdate: can(context.permissions, 'tasks.update'),
    }
  })

export const fetchTaskAssignees = createServerFn({ method: 'GET' })
  .middleware([requirePermission('tasks.create')])
  .handler(async () =>
    db
      .select({ id: user.id, name: user.name })
      .from(user)
      .where(or(eq(user.banned, false), isNull(user.banned)))
      .orderBy(asc(user.name))
      .limit(500),
  )

export const createTask = createServerFn({ method: 'POST' })
  .middleware([requirePermission('tasks.create')])
  .validator((data: unknown) => taskInput.parse(data))
  .handler(async ({ context, data }) =>
    db.transaction(async (tx) => {
      const [assignee] = await tx
        .select({ id: user.id })
        .from(user)
        .where(
          and(eq(user.id, data.assigneeUserId), or(eq(user.banned, false), isNull(user.banned))),
        )
        .limit(1)
      if (!assignee) throw new Error('Choose an active staff account to assign this task.')
      if (data.memberId) {
        if (!can(context.permissions, 'members.read'))
          throw new Error('Member access is required to link a member.')
        const [member] = await tx
          .select({ id: members.id })
          .from(members)
          .where(and(eq(members.id, data.memberId), isNull(members.mergedIntoId)))
          .limit(1)
        if (!member) throw new Error('That member is no longer available.')
      }
      const [task] = await tx
        .insert(followUpTasks)
        .values({
          ...data,
          dueAt: data.dueAt ? new Date(data.dueAt) : null,
          createdBy: context.user.id,
        })
        .returning({ id: followUpTasks.id })
      if (!task) throw new Error('The task could not be created.')
      await tx.insert(auditLog).values({
        actorUserId: context.user.id,
        action: 'task.created',
        entityType: 'task',
        entityId: task.id,
        after: { assigneeUserId: data.assigneeUserId },
      })
      return task
    }),
  )

export const updateTaskStatus = createServerFn({ method: 'POST' })
  .middleware([requirePermission('tasks.update')])
  .validator((data: unknown) =>
    z.object({ id: z.string().uuid(), status: z.enum(['open', 'completed']) }).parse(data),
  )
  .handler(async ({ context, data }) =>
    db.transaction(async (tx) => {
      const scope = can(context.permissions, 'settings.update')
        ? undefined
        : or(
            eq(followUpTasks.assigneeUserId, context.user.id),
            eq(followUpTasks.createdBy, context.user.id),
          )
      const [before] = await tx
        .select()
        .from(followUpTasks)
        .where(and(eq(followUpTasks.id, data.id), scope))
        .for('update')
      if (!before) throw new Error('This task is unavailable or is assigned to someone else.')
      if (before.status === data.status) return { id: before.id }
      await tx
        .update(followUpTasks)
        .set({ status: data.status, completedAt: data.status === 'completed' ? new Date() : null })
        .where(eq(followUpTasks.id, data.id))
      await tx.insert(auditLog).values({
        actorUserId: context.user.id,
        action: 'task.updated',
        entityType: 'task',
        entityId: data.id,
        before: { status: before.status },
        after: { status: data.status },
      })
      return { id: data.id }
    }),
  )

export const fetchNotifications = createServerFn({ method: 'GET' })
  .middleware([requirePermission('notifications.read')])
  .validator((data: unknown) => pageInput.parse(data ?? {}))
  .handler(async ({ context, data }) => {
    const [rows, [count]] = await Promise.all([
      db
        .select()
        .from(staffNotifications)
        .where(eq(staffNotifications.userId, context.user.id))
        .orderBy(desc(staffNotifications.createdAt), asc(staffNotifications.id))
        .limit(51)
        .offset(data.offset),
      db
        .select({ unread: sql<number>`count(*)::int` })
        .from(staffNotifications)
        .where(
          and(eq(staffNotifications.userId, context.user.id), isNull(staffNotifications.readAt)),
        ),
    ])
    return { rows: rows.slice(0, 50), hasMore: rows.length > 50, unread: count?.unread ?? 0 }
  })

export const markNotificationRead = createServerFn({ method: 'POST' })
  .middleware([requirePermission('notifications.read')])
  .validator((data: unknown) => z.object({ id: z.string().uuid(), read: z.boolean() }).parse(data))
  .handler(async ({ context, data }) => {
    const [row] = await db
      .update(staffNotifications)
      .set({ readAt: data.read ? new Date() : null })
      .where(
        and(eq(staffNotifications.id, data.id), eq(staffNotifications.userId, context.user.id)),
      )
      .returning({ id: staffNotifications.id })
    if (!row) throw new Error('This notification is unavailable.')
    return row
  })
