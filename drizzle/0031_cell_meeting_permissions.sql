-- Give the cell-meeting permissions to roles that already run the app.
--
-- Same reasoning and same narrow rule as 0028: a new permission in the
-- catalogue is granted to nobody, which is the right default, but it leaves an
-- administrator looking at a menu item that 403s with no obvious reason why.
-- The rule is "a role that can edit roles" — such a role can already grant
-- itself anything in two clicks, so this escalates nothing and only saves the
-- trip.
--
-- The seeded role definitions in `src/lib/permission-catalog.ts` give the
-- cell leader, the secretary and leadership their own sensible grants, but
-- those only apply to a database being seeded for the first time. This is for
-- the one that already exists.
--
-- `cell_meetings.read.offering` is included here, and only here, deliberately.
-- An administrator holding every other permission already has the database;
-- withholding one figure from them would be theatre. Every other role gets it
-- from the Roles screen, on purpose, by somebody who has read what it means --
-- which is the point of splitting money out from attendance in the first
-- place.
--
-- Additive, idempotent, and it only ever grants a row a role was missing.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT DISTINCT rp."role_id", v."permission"
FROM "role_permissions" rp
CROSS JOIN (VALUES
    ('cell_meetings.read'),
    ('cell_meetings.create'),
    ('cell_meetings.update'),
    ('cell_meetings.delete'),
    ('cell_meetings.read.offering'),
    -- Prerequisites, for the reason 0020 and 0028 backfilled theirs: the
    -- screen picks a cell and then its members, so a role holding the feature
    -- without these opens it to empty pickers and reads as broken.
    ('groups.read'),
    ('members.read')
) AS v("permission")
WHERE rp."permission" = 'roles.update'
ON CONFLICT ("role_id", "permission") DO NOTHING;
