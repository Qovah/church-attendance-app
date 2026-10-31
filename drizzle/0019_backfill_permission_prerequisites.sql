-- Give existing roles the permissions their permissions cannot work without.
--
-- Until now a role could hold "Mark people present" with no "See gatherings",
-- which is not a reduced permission but a broken one: the attendance screen
-- loads the list of gatherings before it can show anything, so the person was
-- offered the page and then handed an error page.
--
-- New saves close over these prerequisites (withPrerequisites in
-- src/lib/permission-catalog.ts); this does the same for roles already saved.
-- Generated from PERMISSION_REQUIRES, already closed transitively. Additive
-- and idempotent: it only ever inserts a row a role was missing, and grants
-- nothing a permission does not genuinely need — contact details and the
-- admin screens are deliberately absent.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT DISTINCT rp."role_id", d."requires"
FROM "role_permissions" rp
JOIN (VALUES
    ('members.create','members.read'),
    ('members.update','members.read'),
    ('members.delete','members.read'),
    ('groups.create','groups.read'),
    ('groups.update','groups.read'),
    ('groups.delete','groups.read'),
    ('services.create','services.read'),
    ('services.update','services.read'),
    ('services.delete','services.read'),
    ('service_types.create','service_types.read'),
    ('service_types.update','service_types.read'),
    ('service_types.delete','service_types.read'),
    ('attendance.create','members.read'),
    ('attendance.create','services.read'),
    ('attendance.create','attendance.read'),
    ('attendance.read','members.read'),
    ('attendance.read','services.read'),
    ('attendance.update','members.read'),
    ('attendance.update','services.read'),
    ('attendance.update','attendance.read'),
    ('attendance.delete','members.read'),
    ('attendance.delete','services.read'),
    ('attendance.delete','attendance.read'),
    ('attendance.approve','members.read'),
    ('attendance.approve','services.read'),
    ('attendance.approve','attendance.read'),
    ('reports.export','reports.read'),
    ('sms.create','members.read'),
    ('sms.create','sms.read'),
    ('sms.send','members.read'),
    ('sms.send','sms.read'),
    ('segments.create','segments.read'),
    ('segments.update','segments.read'),
    ('segments.delete','segments.read'),
    ('duplicates.read','members.read'),
    ('duplicates.resolve','members.read'),
    ('duplicates.resolve','duplicates.read'),
    ('users.read','roles.read'),
    ('users.read','settings.read'),
    ('users.create','members.read'),
    ('users.create','users.read'),
    ('users.create','roles.read'),
    ('users.create','settings.read'),
    ('users.update','users.read'),
    ('users.update','roles.read'),
    ('users.update','settings.read'),
    ('users.delete','users.read'),
    ('users.delete','roles.read'),
    ('users.delete','settings.read'),
    ('roles.create','roles.read'),
    ('roles.update','roles.read'),
    ('roles.delete','roles.read'),
    ('settings.update','settings.read'),
    ('imports.create','imports.read')
) AS d("permission", "requires") ON d."permission" = rp."permission"
ON CONFLICT ("role_id", "permission") DO NOTHING;
