CREATE TYPE "public"."education_level" AS ENUM('primary', 'jhs', 'shs', 'diploma', 'hnd', 'professional', 'degree', 'masters', 'phd');--> statement-breakpoint
CREATE TYPE "public"."employment_status" AS ENUM('student', 'employed', 'self_employed', 'unemployed', 'other');--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "employment_status" "employment_status";--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "education_level" "education_level";--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "job_title" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "industry" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "business_type" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "skills" text;