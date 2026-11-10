CREATE TABLE "automation_manual_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"automation_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"requested_by" text,
	"mode" text NOT NULL,
	"matched_count" integer NOT NULL,
	"started_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automation_manual_requests" ADD CONSTRAINT "automation_manual_requests_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_manual_requests" ADD CONSTRAINT "automation_manual_requests_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "automation_manual_requests_workflow_idx" ON "automation_manual_requests" USING btree ("automation_id","created_at");