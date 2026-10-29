ALTER TABLE "groups" ALTER COLUMN "type" SET DATA TYPE text;--> statement-breakpoint
-- Collapse the dropped types before narrowing the enum.
--
-- Without this the cast below fails outright on any surviving
-- 'department' / 'age_band' / 'other' row, and a migration that errors on
-- real data is worse than one that degrades predictably. They all behaved
-- identically to 'ministry' anyway — overlapping membership that never owns
-- attendance — so folding them in loses nothing. Deliberately NOT mapping to
-- 'cell': a cell owns attendance, and inventing that ownership would silently
-- change who is responsible for marking those members present.
UPDATE "groups" SET "type" = 'ministry' WHERE "type" NOT IN ('cell', 'ministry');--> statement-breakpoint
DROP TYPE "public"."group_type";--> statement-breakpoint
CREATE TYPE "public"."group_type" AS ENUM('cell', 'ministry');--> statement-breakpoint
ALTER TABLE "groups" ALTER COLUMN "type" SET DATA TYPE "public"."group_type" USING "type"::"public"."group_type";