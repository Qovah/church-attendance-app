-- Regions: the layer above cells.
--
-- Hand-edited after `drizzle-kit generate`, for two reasons worth knowing
-- before touching this file.
--
-- 1. `ALTER TYPE ... ADD VALUE` is what the generator emitted, and it cannot
--    work here. Postgres refuses to let a transaction *use* an enum value the
--    same transaction added ("unsafe use of new value of enum type"), and
--    drizzle runs pending migrations inside one transaction. This migration
--    inserts a row with type = 'region', so the type is recreated instead.
--    Recreating also fixes the declaration order, which is what `order by
--    type` sorts on: region, then cell, then ministry.
--
-- 2. The backfill is the point. Leaving `parent_id` null on every existing
--    cell would mean "cells belong to regions" was true of the schema and
--    false of the data, and every region report would quietly start from
--    nothing. Every existing cell is filed under a seeded "Unassigned" region
--    instead — visible, countable, and nothing is guessed.

ALTER TYPE "public"."group_type" RENAME TO "group_type_old";--> statement-breakpoint
CREATE TYPE "public"."group_type" AS ENUM('region', 'cell', 'ministry');--> statement-breakpoint
ALTER TABLE "groups" ALTER COLUMN "type" SET DATA TYPE "public"."group_type" USING "type"::text::"public"."group_type";--> statement-breakpoint
DROP TYPE "public"."group_type_old";--> statement-breakpoint

-- The catch-all region. `is_unassigned_bucket` marks a built-in the app looks
-- up by flag and refuses to rename, archive or delete; this is the only region
-- that carries it.
INSERT INTO "groups" ("name", "type", "is_unassigned_bucket", "description")
SELECT 'Unassigned', 'region', true, 'Cells nobody has filed under a real region yet.'
WHERE NOT EXISTS (
  SELECT 1 FROM "groups" WHERE "type" = 'region' AND "is_unassigned_bucket" = true
);--> statement-breakpoint

-- Only a cell may sit under a region. `parent_id` existed before this release
-- as an unused "zone" idea, so anything already in it on a region or ministry
-- row is cleared rather than trusted.
UPDATE "groups" SET "parent_id" = NULL
WHERE "type" <> 'cell' AND "parent_id" IS NOT NULL;--> statement-breakpoint

-- Every cell lands in the Unassigned region, including any that pointed at
-- something that is not a region.
UPDATE "groups" AS c
SET "parent_id" = r."id", "updated_at" = now()
FROM "groups" AS r
WHERE r."type" = 'region'
  AND r."is_unassigned_bucket" = true
  AND c."type" = 'cell'
  AND (
    c."parent_id" IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM "groups" p WHERE p."id" = c."parent_id" AND p."type" = 'region'
    )
  );--> statement-breakpoint

-- Each region gets exactly one "Unassigned" cell, so a region leader can see
-- the people in their region who are in no cell. On an existing database the
-- old church-wide "Unassigned" cell was just reparented above and already
-- satisfies this, so nothing is inserted.
INSERT INTO "groups" ("name", "type", "parent_id", "is_unassigned_bucket", "description")
SELECT 'Unassigned', 'cell', r."id", true, 'Members in this region who are not in a cell yet.'
FROM "groups" AS r
WHERE r."type" = 'region'
  AND NOT EXISTS (
    SELECT 1 FROM "groups" AS c
    WHERE c."type" = 'cell' AND c."is_unassigned_bucket" = true AND c."parent_id" = r."id"
  );--> statement-breakpoint

-- Uniqueness moves from (name, type) to (parent, name, type): two regions may
-- each have a "Grace" cell, and every region has an "Unassigned" one. NULLS
-- NOT DISTINCT keeps the parentless rows — ministries and regions — unique,
-- which a plain unique index would not, because Postgres counts NULLs as
-- distinct by default.
DROP INDEX "groups_name_type_unique";--> statement-breakpoint
CREATE INDEX "groups_parent_idx" ON "groups" USING btree ("parent_id");--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_parent_name_type_unique" UNIQUE NULLS NOT DISTINCT("parent_id","name","type");
