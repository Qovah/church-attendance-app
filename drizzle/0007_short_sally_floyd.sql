ALTER TABLE "services" ADD COLUMN "closure_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "closure_requested_by" text;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "closure_requested_headcount" integer;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_closure_requested_by_user_id_fk" FOREIGN KEY ("closure_requested_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "services_closure_requested_idx" ON "services" USING btree ("closure_requested_at");