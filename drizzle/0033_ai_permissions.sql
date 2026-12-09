-- Move the AI features onto their own `ai.*` permissions.
--
-- `members.import_ai` was doing two jobs. It gated the bulk member import it
-- is named after, and it also gated Attendance assist -- a feature about
-- attendance, not about members. There was no way to let a secretary read a
-- cell leader's attendance list without also letting them create members in
-- bulk, and no way to see on the Roles screen that attendance had an AI route
-- at all.
--
-- The catalogue now has an "AI assistance" group, because what these features
-- share is the thing worth deciding once: they are the only ones that send
-- this congregation's details to a provider outside Ghana. That is a
-- cross-border transfer decision, and it belongs on one screen.
--
-- THIS MIGRATION CHANGES NOBODY'S ACCESS. Every role holding
-- `members.import_ai` today can already use both features, so it receives both
-- new permissions. Anything else would be a silent revocation -- somebody
-- arriving on a Sunday to find Attendance assist gone, with nothing to say
-- why.
--
-- Prerequisites are backfilled for the same reason 0028 and 0020 did it: a
-- role holding the permission without them fails partway through the review,
-- which is worse than not holding it. `attendance.read` and
-- `attendance.create` are what turn a confirmed match into somebody marked
-- present.
--
-- Additive first, then the old id is dropped. Idempotent, and safe to re-run.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT DISTINCT rp."role_id", v."permission"
FROM "role_permissions" rp
CROSS JOIN (VALUES
    ('ai.members_import'),
    ('ai.attendance'),
    ('members.read'),
    ('members.create'),
    ('attendance.read'),
    ('attendance.create')
) AS v("permission")
WHERE rp."permission" = 'members.import_ai'
ON CONFLICT ("role_id", "permission") DO NOTHING;
--> statement-breakpoint
-- The old id is gone from the catalogue, so a row holding it grants nothing
-- and would show as an unknown permission on the Roles screen.
DELETE FROM "role_permissions" WHERE "permission" = 'members.import_ai';
