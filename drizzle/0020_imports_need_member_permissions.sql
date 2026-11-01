-- An import creates members, so it needs the permissions that create them.
--
-- 0019 backfilled prerequisites as they stood then, when imports.create only
-- implied imports.read. Importing from the app also inserts members and reads
-- the roster to build the duplicate queue, so a role that may import and may
-- not create members is one that fails partway. Same shape as 0019: additive,
-- idempotent, and it only ever grants a row a role was already missing.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT DISTINCT rp."role_id", d."requires"
FROM "role_permissions" rp
JOIN (VALUES
    ('imports.create','imports.read'),
    ('imports.create','members.read'),
    ('imports.create','members.create')
) AS d("permission", "requires") ON d."permission" = rp."permission"
ON CONFLICT ("role_id", "permission") DO NOTHING;
