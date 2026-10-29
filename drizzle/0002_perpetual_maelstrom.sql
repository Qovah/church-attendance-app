ALTER TABLE "services" ADD COLUMN "roll_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "roll_closed_by" text;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "roster_size_at_close" integer;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_roll_closed_by_user_id_fk" FOREIGN KEY ("roll_closed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "services_roll_closed_idx" ON "services" USING btree ("roll_closed_at");--> statement-breakpoint
-- Rename the 'registrar' role to 'secretary'.
--
-- `user.role` is deliberately `text` rather than a pg enum (see schema/auth.ts),
-- so this is a data update and not an enum migration. Capability lookups fail
-- closed on an unknown role, which means any row missed here would lose all
-- access rather than gain any -- but it also means missing one locks a real
-- person out, so this runs over every row unconditionally.
UPDATE "user" SET "role" = 'secretary' WHERE "role" = 'registrar';
