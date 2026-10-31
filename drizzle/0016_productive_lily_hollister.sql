/*
 * The protected role: one superuser the app refuses to break.
 *
 * Roles are editable data, which is what the church asked for — but it meant
 * an administrator could remove their own ability to manage roles and leave
 * nobody able to restore it. This is the floor under that: a role that cannot
 * be edited, cannot be deleted, and cannot be left with nobody holding it.
 *
 * It is a SEPARATE role rather than a lock on Administrator, so day-to-day
 * admin stays tunable without touching the safety net.
 *
 * Granted here to everyone who currently holds Administrator. A protected
 * role nobody holds would protect nothing, and on this database that is the
 * two real administrator accounts.
 */
--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "is_protected" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
INSERT INTO "roles" ("slug", "name", "description", "is_seeded", "is_protected")
VALUES (
  'superuser',
  'System Administrator',
  'Always has every permission. Cannot be edited, deleted, or left with nobody holding it.',
  true,
  true
)
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission") VALUES
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'members.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'members.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'members.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'members.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'members.read.phone'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'members.read.address'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'groups.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'groups.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'groups.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'groups.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'services.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'services.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'services.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'services.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'service_types.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'service_types.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'service_types.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'service_types.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'attendance.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'attendance.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'attendance.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'attendance.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'attendance.approve'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'reports.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'reports.export'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'sms.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'sms.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'sms.send'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'segments.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'segments.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'segments.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'segments.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'duplicates.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'duplicates.resolve'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'users.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'users.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'users.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'users.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'roles.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'roles.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'roles.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'roles.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'settings.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'settings.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'audit.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'imports.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'superuser'), 'imports.create')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "user_roles" ("user_id", "role_id")
SELECT ur."user_id", (SELECT "id" FROM "roles" WHERE "slug" = 'superuser')
FROM "user_roles" ur
INNER JOIN "roles" r ON r."id" = ur."role_id"
WHERE r."slug" = 'admin'
ON CONFLICT DO NOTHING;
