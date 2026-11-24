CREATE TABLE "cell_meeting_attendance" (
	"meeting_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"recorded_by" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cell_meeting_attendance_meeting_id_member_id_pk" PRIMARY KEY("meeting_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "cell_meeting_visitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone_e164" text,
	"notes" text,
	"converted_member_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cell_meetings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cell_id" uuid NOT NULL,
	"meeting_date" date NOT NULL,
	"started_at" timestamp with time zone,
	"host_member_id" uuid,
	"venue" text,
	"visitor_count" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"offering_minor" integer,
	"completed_at" timestamp with time zone,
	"completed_by" text,
	"roster_size_at_close" integer,
	"recorded_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cell_meetings_cell_date_unique" UNIQUE("cell_id","meeting_date")
);
--> statement-breakpoint
ALTER TABLE "cell_meeting_attendance" ADD CONSTRAINT "cell_meeting_attendance_meeting_id_cell_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."cell_meetings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_meeting_attendance" ADD CONSTRAINT "cell_meeting_attendance_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_meeting_attendance" ADD CONSTRAINT "cell_meeting_attendance_recorded_by_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_meeting_visitors" ADD CONSTRAINT "cell_meeting_visitors_meeting_id_cell_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."cell_meetings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_meeting_visitors" ADD CONSTRAINT "cell_meeting_visitors_converted_member_id_members_id_fk" FOREIGN KEY ("converted_member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_meetings" ADD CONSTRAINT "cell_meetings_cell_id_groups_id_fk" FOREIGN KEY ("cell_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_meetings" ADD CONSTRAINT "cell_meetings_host_member_id_members_id_fk" FOREIGN KEY ("host_member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_meetings" ADD CONSTRAINT "cell_meetings_completed_by_user_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_meetings" ADD CONSTRAINT "cell_meetings_recorded_by_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cell_meeting_attendance_member_idx" ON "cell_meeting_attendance" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "cell_meeting_visitors_meeting_idx" ON "cell_meeting_visitors" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "cell_meetings_cell_idx" ON "cell_meetings" USING btree ("cell_id");--> statement-breakpoint
CREATE INDEX "cell_meetings_date_idx" ON "cell_meetings" USING btree ("meeting_date");