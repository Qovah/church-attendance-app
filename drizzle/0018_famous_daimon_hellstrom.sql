ALTER TABLE "members" ADD COLUMN "birth_day" integer;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "birth_year" integer;--> statement-breakpoint
-- Backfill the three columns from the date they replace. `birth_month` is
-- already populated for most of the roster and is left alone where it is; it
-- is only filled in where a date exists and the month somehow does not, which
-- would otherwise hide that member from the monthly report.
UPDATE "members"
SET "birth_day" = EXTRACT(DAY FROM "birth_date")::integer,
    "birth_year" = EXTRACT(YEAR FROM "birth_date")::integer,
    "birth_month" = COALESCE("birth_month", EXTRACT(MONTH FROM "birth_date")::integer)
WHERE "birth_date" IS NOT NULL;
