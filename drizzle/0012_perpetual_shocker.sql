CREATE TABLE "role_permissions" (
	"role_id" uuid NOT NULL,
	"permission" text NOT NULL,
	CONSTRAINT "role_permissions_role_id_permission_pk" PRIMARY KEY("role_id","permission")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"scope" text DEFAULT 'all' NOT NULL,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roles_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "user_roles" (
	"user_id" text NOT NULL,
	"role_id" uuid NOT NULL,
	"assigned_by" text,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_roles_user_id_role_id_pk" PRIMARY KEY("user_id","role_id")
);
--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_assigned_by_user_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "roles_name_idx" ON "roles" USING btree ("name");--> statement-breakpoint
CREATE INDEX "user_roles_role_idx" ON "user_roles" USING btree ("role_id");
--> statement-breakpoint
/*
 * Seed the four roles that were hardcoded until now, and move every existing
 * login onto them.
 *
 * Generated from SEEDED_ROLES in src/lib/permission-catalog.ts so the seeded
 * grants cannot drift from the list the old code enforced. After this runs the
 * rows are ordinary, editable data: nothing in the app reads SEEDED_ROLES at
 * runtime, because the database is the source of truth for what a role may do.
 *
 * The backfill maps user.role, which until now WAS the authorisation, onto the
 * matching slug. Any login whose role string matches nothing lands on no role
 * at all — deliberately: failing closed is right for authorisation, and an
 * unrecognised role string was already granting nothing under the old
 * capabilitiesFor(), which returned an empty set for unknown roles.
 */
INSERT INTO "roles" ("slug", "name", "description", "scope", "is_seeded") VALUES ('admin', 'Administrator', 'Full access, including logins, roles and imports.', 'all', true) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "roles" ("slug", "name", "description", "scope", "is_seeded") VALUES ('pastor', 'Pastor / Leadership', 'Reads every report and sends SMS. Cannot edit member records.', 'all', true) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "roles" ("slug", "name", "description", "scope", "is_seeded") VALUES ('group_leader', 'Cell Leader', 'Takes attendance and sees their own cell.', 'own_cell', true) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "roles" ("slug", "name", "description", "scope", "is_seeded") VALUES ('secretary', 'Church Secretary', 'Keeps the membership roll and takes attendance.', 'all', true) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission") VALUES
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'members.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'members.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'members.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'members.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'members.read.phone'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'members.read.address'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'groups.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'groups.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'groups.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'groups.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'services.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'services.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'services.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'services.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'service_types.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'service_types.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'service_types.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'service_types.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'attendance.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'attendance.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'attendance.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'attendance.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'attendance.approve'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'reports.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'reports.export'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'sms.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'sms.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'sms.send'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'segments.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'segments.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'segments.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'segments.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'duplicates.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'duplicates.resolve'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'users.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'users.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'users.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'users.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'roles.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'roles.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'roles.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'roles.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'settings.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'settings.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'audit.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'imports.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'admin'), 'imports.create')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission") VALUES
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'members.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'members.read.phone'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'members.read.address'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'groups.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'services.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'services.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'services.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'service_types.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'attendance.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'attendance.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'attendance.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'attendance.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'attendance.approve'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'reports.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'reports.export'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'sms.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'sms.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'sms.send'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'segments.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'segments.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'segments.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'segments.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'duplicates.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'pastor'), 'settings.read')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission") VALUES
  ((SELECT "id" FROM "roles" WHERE "slug" = 'group_leader'), 'members.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'group_leader'), 'members.read.phone'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'group_leader'), 'groups.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'group_leader'), 'services.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'group_leader'), 'service_types.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'group_leader'), 'attendance.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'group_leader'), 'attendance.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'group_leader'), 'attendance.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'group_leader'), 'reports.read')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission") VALUES
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'members.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'members.read.phone'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'members.read.address'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'members.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'members.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'groups.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'services.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'services.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'services.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'service_types.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'service_types.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'service_types.update'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'attendance.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'attendance.create'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'attendance.delete'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'attendance.approve'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'duplicates.read'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'duplicates.resolve'),
  ((SELECT "id" FROM "roles" WHERE "slug" = 'secretary'), 'settings.read')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "user_roles" ("user_id", "role_id")
SELECT u."id", r."id" FROM "user" u JOIN "roles" r ON r."slug" = u."role"
ON CONFLICT DO NOTHING;
