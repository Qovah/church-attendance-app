/*
 * Finish translating the old `service:manage` capability.
 *
 * 0012 split it into `services.*` and `service_types.*` but only carried the
 * read/create/update half onto the roles that held it, so the Pastor and
 * Secretary roles silently lost the ability to delete a gathering or a kind of
 * gathering, and the Cell Leader role silently GAINED the ability to list the
 * kinds — which it never had, since listing was gated on `service:manage` too.
 *
 * check-services caught all four. Recorded as its own migration rather than an
 * edit to 0012 and 0013, which have already run: migrations are append-only or
 * the local, preview and production databases drift apart.
 */
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission"
FROM "roles" r
CROSS JOIN (VALUES
  ('services.delete'),
  ('service_types.create'),
  ('service_types.update'),
  ('service_types.delete')
) AS p("permission")
WHERE r."slug" IN ('pastor', 'secretary')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
DELETE FROM "role_permissions"
WHERE "permission" = 'service_types.read'
  AND "role_id" = (SELECT "id" FROM "roles" WHERE "slug" = 'group_leader');
