/**
 * Roles, as data rather than code.
 *
 * Until now a role was one of four strings in `src/lib/permissions.ts` with a
 * hardcoded capability list. An administrator can now create roles and attach
 * permissions to them, which means three tables: the role, the permissions on
 * it, and which roles each login holds.
 *
 * Three decisions shape this:
 *
 * **1. A permission is a plain string, not a foreign key.** There is no
 * `permissions` table, because the set of permissions is defined by the code
 * that enforces them (`src/lib/permission-catalog.ts`) — not by rows an
 * administrator can add. A row here naming a permission the code no longer has
 * is simply ignored, which is what should happen when a feature is removed.
 *
 * **2. Several roles per login, and permissions combine.** So the join table
 * is a many-to-many, and a resolved permission set is a union: adding a role
 * must never take access away.
 *
 * **3. There is no per-role scope column.** One existed briefly — "their own
 * cell" vs "the whole church" — and was dropped because it narrowed nothing:
 * every query returned the whole church regardless, so the roles screen
 * promised what the server did not keep (DECISIONS.md §5). Per-cell limiting,
 * if ever wanted, belongs in a permission that each query actually enforces.
 */
import { boolean, index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { user } from './auth'

export const roles = pgTable(
  'roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * Stable machine name. Set once at creation and never edited, so a
     * renamed role keeps working: the seeded roles are found by slug by the
     * check harnesses and the import scripts, and renaming "Pastor" to
     * "Leadership" must not break them.
     */
    slug: text('slug').notNull().unique(),

    /** What the role is called on screen. Editable. */
    name: text('name').notNull(),
    description: text('description'),

    /**
     * Marks the four roles that existed before roles were data.
     *
     * Informational only: they are fully editable and deletable, by explicit
     * decision. It exists so the roles screen can say "this one came with the
     * app", which is useful context when deciding whether deleting it is
     * safe, and so a reinstall can tell seeded rows from hand-made ones.
     */
    isSeeded: boolean('is_seeded').notNull().default(false),

    /**
     * The one role the app refuses to break.
     *
     * A protected role cannot be edited, cannot be deleted, and cannot be
     * left with nobody holding it. It also always carries EVERY permission in
     * the catalogue — resolved at request time rather than read from
     * `role_permissions` — so a permission added in a later release is
     * included automatically and no row can drift out of sync.
     *
     * Exactly one such role is expected. Nothing enforces "only one", because
     * a second one would be harmless: two unbreakable superusers lock nobody
     * out.
     */
    isProtected: boolean('is_protected').notNull().default(false),

    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('roles_name_idx').on(t.name)],
)

/**
 * One granted permission on one role.
 *
 * A row's presence is the grant; there is no `granted` boolean. A tri-state
 * (granted / denied / unset) would raise the question of what a deny on one
 * role means when another role grants it, and the answer people expect from
 * "roles combine" is a union — so deny simply does not exist.
 */
export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    /** A `Permission` id from the catalogue. Unknown values are ignored. */
    permission: text('permission').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permission] })],
)

/**
 * Which roles a login holds.
 *
 * `onDelete: 'cascade'` on both sides: deleting a role removes the
 * assignments rather than leaving a login pointing at nothing. That means
 * deleting a role silently reduces what its holders can do, which is why the
 * roles screen warns with a count before deleting one.
 */
export const userRoles = pgTable(
  'user_roles',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    assignedBy: text('assigned_by').references(() => user.id, { onDelete: 'set null' }),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.roleId] }),
    /* Resolving a session reads by user; the roles screen counts by role. */
    index('user_roles_role_idx').on(t.roleId),
  ],
)

export type RoleRow = typeof roles.$inferSelect
export type NewRoleRow = typeof roles.$inferInsert
export type RolePermission = typeof rolePermissions.$inferSelect
export type UserRole = typeof userRoles.$inferSelect
