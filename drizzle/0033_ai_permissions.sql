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
-- ## This migration grants no authority nobody had
--
-- Two rules, both learned the hard way in review:
--
-- **It never grants `attendance.create`.** The old endpoint required
-- `members.import_ai` AND checked `attendance.create` inside its handler, so
-- a custom import-only role could not use Attendance assist at all. Handing
-- it `attendance.create` to "preserve" that would have granted the ordinary
-- `markAttendance` endpoint to a role that never had it -- somebody who could
-- only ever propose members would have been able to record people present.
--
-- `ai.attendance` alone is safe to hand to every legacy holder, because that
-- same handler check is still there: the id opens the door, `attendance.create`
-- is what gets you through it. A role without it is refused exactly as before.
-- Granting it unconditionally is also what keeps a user working who holds the
-- legacy grant through one role and `attendance.create` through another --
-- effective permissions are the union across a user's roles, and no per-role
-- rule can see that union.
--
-- **It is additive.** Migrations run BEFORE the new Worker is published
-- (scripts/deploy-ci.ts), so between the two the running Worker still asks
-- for `members.import_ai`. Deleting those rows here would take both AI
-- features away from every legacy holder for the length of the deploy, and
-- leave them gone entirely if the upload failed -- reverting a Worker does
-- not revert the database. The legacy rows therefore stay. They grant nothing
-- once the new Worker is live, because the catalogue no longer lists the id
-- and `role-resolution.ts` drops permission strings it does not recognise.
--
-- FOLLOW-UP: delete the `members.import_ai` rows in a later release, once the
-- previous Worker is no longer a rollback target. This is the add-first,
-- remove-later procedure in docs/DEPLOYMENTS.md ("Migrations and rollback").
--
-- Idempotent, and safe to re-run.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT DISTINCT rp."role_id", v."permission"
FROM "role_permissions" rp
CROSS JOIN (VALUES
    ('ai.members_import'),
    ('ai.attendance'),
    -- Prerequisites of the import itself, for the same reason 0028 and 0020
    -- backfilled them: reviewing a draft reads the roster it is compared
    -- against, and committing one creates members. A role holding the
    -- permission without these fails partway through the review.
    ('members.read'),
    ('members.create')
) AS v("permission")
WHERE rp."permission" = 'members.import_ai'
ON CONFLICT ("role_id", "permission") DO NOTHING;
