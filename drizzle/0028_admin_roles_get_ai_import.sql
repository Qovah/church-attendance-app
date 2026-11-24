-- Give `members.import_ai` to roles that already have full control of the app.
--
-- A new permission in the catalogue is granted to nobody. That is the right
-- default for this one — it is the only feature that sends member details to
-- a third party outside Ghana, so it should be handed out on purpose — but it
-- leaves an administrator looking at a button they cannot use and no obvious
-- reason why.
--
-- The rule here is deliberately narrow: a role that can edit roles. Such a
-- role can already grant itself any permission in two clicks (the catalogue
-- says so in as many words: "Can grant any permission, including this one.
-- Effectively full control of the app."), so this escalates nothing. It only
-- saves the trip.
--
-- Every other role — secretary, cell leader, anything custom — gets this
-- deliberately, from the Roles screen, by somebody who has read what it does.
-- That is the intended way in.
--
-- Additive, idempotent, and it only ever grants a row a role was missing.
-- Same shape as 0019 and 0020.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT DISTINCT rp."role_id", v."permission"
FROM "role_permissions" rp
CROSS JOIN (VALUES
    ('members.import_ai'),
    -- Its prerequisites, for the same reason 0020 backfilled imports':
    -- reviewing a draft reads the roster it is compared against, and
    -- committing one creates members. A role holding the permission without
    -- these would fail partway through, which is worse than not having it.
    ('members.read'),
    ('members.create')
) AS v("permission")
WHERE rp."permission" = 'roles.update'
ON CONFLICT ("role_id", "permission") DO NOTHING;
