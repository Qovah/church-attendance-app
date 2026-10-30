/*
 * Gives a service type a cadence, so a day of the week stops implying
 * "every week".
 *
 * Existing rows default to 'weekly', which is correct for all four seeded
 * types (both Sunday services, midweek and prayer are genuinely weekly). If
 * any of them is actually monthly, set it on the Services screen — nothing
 * here can tell the difference, and guessing 'occasional' for everything
 * would throw away correct information to avoid a wrong assumption that does
 * not apply.
 *
 * `week_of_month` stays null: it only means anything for a monthly cadence,
 * and null there reads as "monthly on that day, nobody has said which one".
 */
CREATE TYPE "public"."service_cadence" AS ENUM('weekly', 'monthly', 'occasional');--> statement-breakpoint
ALTER TABLE "service_types" ADD COLUMN "cadence" "service_cadence" DEFAULT 'weekly' NOT NULL;--> statement-breakpoint
ALTER TABLE "service_types" ADD COLUMN "week_of_month" integer;
