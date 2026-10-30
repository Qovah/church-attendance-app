/*
 * Let the seeded Cell Leader role open a gathering.
 *
 * Missed when 0012 translated the old hardcoded roles: `openService` used to
 * be gated on `attendance:record`, which every role held, so a cell leader
 * arriving first on a Sunday could start the morning themselves. The new
 * `services.create` permission was granted to everybody who had the old
 * `service:manage` — which the cell leader did not — so the translation
 * quietly took that away. check-attendance caught it.
 *
 * Separate migration rather than an edit to 0012, because 0012 has already
 * run: migrations are append-only or the two databases drift apart.
 */
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT "id", 'services.create' FROM "roles" WHERE "slug" = 'group_leader'
ON CONFLICT DO NOTHING;
