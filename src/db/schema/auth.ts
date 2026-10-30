/**
 * Better Auth tables.
 *
 * IMPORTANT: the JS property names here must match Better Auth's field names
 * exactly (`emailVerified`, not `email_verified`) because the Drizzle adapter
 * addresses columns by their schema key. The database column names underneath
 * are snake_case, which Drizzle maps for us.
 *
 * Plugin coverage:
 *   - phoneNumber plugin -> user.phoneNumber, user.phoneNumberVerified
 *   - admin plugin       -> user.role, user.banned, user.banReason,
 *                           user.banExpires, session.impersonatedBy
 */
import { boolean, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),

  /**
   * Better Auth requires an email. Many of our users have no email address at
   * all, so phone-only accounts get a synthesised, non-routable address of the
   * form `<phone>@ghlc.invalid` (see src/lib/auth.ts getTempEmail).
   * Never send mail to this column without checking the domain.
   */
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),

  // phoneNumber plugin — the primary login identifier for this project.
  phoneNumber: text('phone_number').unique(),
  phoneNumberVerified: boolean('phone_number_verified').notNull().default(false),

  /**
   * LEGACY. Authorisation no longer reads this: roles live in the `roles`
   * table and a login may hold several (see src/db/schema/roles.ts). It is
   * kept because Better Auth's admin plugin declares it and years of audit
   * rows name it, and it is maintained as a denormalised label only — one of
   * the slugs the user holds, or 'none'. Deliberately `text` rather
   * than a pgEnum: Better Auth's admin plugin writes this column directly, and
   * an enum would reject any value it invents.
   */
  role: text('role').notNull().default('group_leader'),

  /**
   * Set whenever an administrator sets or resets this account's password.
   *
   * An admin has to type a first password and read it out, so for a short
   * window somebody other than the account holder knows a working credential.
   * This flag closes that window: the app refuses to go anywhere except the
   * change-password screen until the user picks their own. It is cleared only
   * by the user changing it themselves, never by an admin.
   *
   * Not a Better Auth field — ours, which is why nothing in the plugin layer
   * reads or writes it.
   */
  mustChangePassword: boolean('must_change_password').notNull().default(false),

  // admin plugin — `banned` is our single source of truth for deactivation.
  banned: boolean('banned').notNull().default(false),
  banReason: text('ban_reason'),
  banExpires: timestamp('ban_expires', { withTimezone: true }),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  token: text('token').notNull().unique(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  impersonatedBy: text('impersonated_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export type User = typeof user.$inferSelect
export type Session = typeof session.$inferSelect
