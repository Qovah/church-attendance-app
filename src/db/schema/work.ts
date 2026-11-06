import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { members } from './members'

export const followUpTasks = pgTable(
  'follow_up_tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    effectKey: text('effect_key'),
    memberId: uuid('member_id').references(() => members.id, { onDelete: 'set null' }),
    assigneeUserId: text('assignee_user_id').references(() => user.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    dueAt: timestamp('due_at', { withTimezone: true }),
    status: text('status', { enum: ['open', 'completed'] })
      .notNull()
      .default('open'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('follow_up_tasks_effect_unique').on(t.effectKey),
    index('follow_up_tasks_assignee_status_due_idx').on(t.assigneeUserId, t.status, t.dueAt),
    index('follow_up_tasks_creator_idx').on(t.createdBy),
  ],
)

export const staffNotifications = pgTable(
  'staff_notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    effectKey: text('effect_key'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    memberId: uuid('member_id').references(() => members.id, { onDelete: 'set null' }),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('staff_notifications_effect_unique').on(t.effectKey),
    index('staff_notifications_user_created_idx').on(t.userId, t.createdAt),
    index('staff_notifications_user_read_idx').on(t.userId, t.readAt),
  ],
)
