CREATE TYPE "public"."ai_import_status" AS ENUM('draft', 'imported', 'discarded');--> statement-breakpoint
ALTER TYPE "public"."member_source" ADD VALUE 'ai_import';--> statement-breakpoint
CREATE TABLE "ai_import_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_by" text,
	"status" "ai_import_status" DEFAULT 'draft' NOT NULL,
	"source_text" text,
	"source_files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"model" text NOT NULL,
	"rows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"import_batch_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_import_drafts" ADD CONSTRAINT "ai_import_drafts_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_import_drafts" ADD CONSTRAINT "ai_import_drafts_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_import_drafts_created_by_idx" ON "ai_import_drafts" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "ai_import_drafts_status_idx" ON "ai_import_drafts" USING btree ("status");