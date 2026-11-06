CREATE TABLE "automation_effects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"node_run_id" uuid NOT NULL,
	"recipient_key" text NOT NULL,
	"status" text NOT NULL,
	"provider_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_enrollments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"automation_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"matches" boolean DEFAULT false NOT NULL,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"member_id" uuid,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"origin_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_node_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"initial_facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"wait_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"node_id" text NOT NULL,
	"path" text NOT NULL,
	"iterations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" text
);
--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"automation_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"occurrence_key" text NOT NULL,
	"member_id" uuid,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "automation_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"automation_id" uuid NOT NULL,
	"snapshots" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer NOT NULL,
	"graph" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"graph" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"activated_at" timestamp with time zone,
	"event_cursor_id" uuid,
	"event_cursor" timestamp with time zone DEFAULT now() NOT NULL,
	"next_scheduled_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "follow_up_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"effect_key" text,
	"member_id" uuid,
	"assignee_user_id" text,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"due_at" timestamp with time zone,
	"status" text DEFAULT 'open' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "staff_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"effect_key" text,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"member_id" uuid,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automation_effects" ADD CONSTRAINT "automation_effects_node_run_id_automation_node_runs_id_fk" FOREIGN KEY ("node_run_id") REFERENCES "public"."automation_node_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_enrollments" ADD CONSTRAINT "automation_enrollments_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_enrollments" ADD CONSTRAINT "automation_enrollments_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_events" ADD CONSTRAINT "automation_events_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_node_runs" ADD CONSTRAINT "automation_node_runs_run_id_automation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."automation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_versions" ADD CONSTRAINT "automation_versions_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_tasks" ADD CONSTRAINT "follow_up_tasks_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_tasks" ADD CONSTRAINT "follow_up_tasks_assignee_user_id_user_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_tasks" ADD CONSTRAINT "follow_up_tasks_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_notifications" ADD CONSTRAINT "staff_notifications_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_notifications" ADD CONSTRAINT "staff_notifications_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_effect_unique" ON "automation_effects" USING btree ("node_run_id","recipient_key");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_enrollment_unique" ON "automation_enrollments" USING btree ("automation_id","member_id");--> statement-breakpoint
CREATE INDEX "automation_events_time_idx" ON "automation_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "automation_events_subject_idx" ON "automation_events" USING btree ("member_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_node_path_unique" ON "automation_node_runs" USING btree ("run_id","path");--> statement-breakpoint
CREATE INDEX "automation_node_due_idx" ON "automation_node_runs" USING btree ("status","due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_run_occurrence_unique" ON "automation_runs" USING btree ("automation_id","occurrence_key");--> statement-breakpoint
CREATE INDEX "automation_run_status_idx" ON "automation_runs" USING btree ("status","automation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_version_unique" ON "automation_versions" USING btree ("automation_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "follow_up_tasks_effect_unique" ON "follow_up_tasks" USING btree ("effect_key");--> statement-breakpoint
CREATE INDEX "follow_up_tasks_assignee_status_due_idx" ON "follow_up_tasks" USING btree ("assignee_user_id","status","due_at");--> statement-breakpoint
CREATE INDEX "follow_up_tasks_creator_idx" ON "follow_up_tasks" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_notifications_effect_unique" ON "staff_notifications" USING btree ("effect_key");--> statement-breakpoint
CREATE INDEX "staff_notifications_user_created_idx" ON "staff_notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "staff_notifications_user_read_idx" ON "staff_notifications" USING btree ("user_id","read_at");--> statement-breakpoint
-- Capture source events in the mutation's own transaction, including non-UI writers.
CREATE FUNCTION capture_automation_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 payload jsonb := '{}'::jsonb;
 event_name text;
 subject uuid;
 emitted boolean := false;
 changed record;
 field_name text;
 origin uuid := nullif(current_setting('automation.origin_run',true),'')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(819725);
 IF TG_TABLE_NAME = 'members' THEN
  IF TG_OP = 'INSERT' AND NEW.source <> 'app' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'updated_at') = (to_jsonb(OLD) - 'updated_at') THEN RETURN NEW; END IF;
  subject := NEW.id;
  event_name := CASE WHEN TG_OP = 'INSERT' THEN 'member.created' ELSE 'member.updated' END;
  payload := jsonb_build_object('event.membershipStage',NEW.membership_stage,'member.membershipStage',NEW.membership_stage,'member.id',NEW.id::text,'member.status',NEW.status,'member.displayName',NEW.display_name);
  IF TG_OP = 'UPDATE' THEN
   FOR changed IN SELECT key FROM jsonb_each(to_jsonb(NEW)) WHERE key IN ('membership_stage','status','gender','marital_status','primary_cell_id','display_name','birth_month') AND (to_jsonb(NEW)->key) IS DISTINCT FROM (to_jsonb(OLD)->key) LOOP
    emitted := true;
    field_name := CASE changed.key WHEN 'membership_stage' THEN 'membershipStage' WHEN 'display_name' THEN 'displayName' WHEN 'primary_cell_id' THEN 'primaryCellId' WHEN 'marital_status' THEN 'maritalStatus' ELSE changed.key END;
    INSERT INTO automation_events(type,member_id,facts,origin_run_id,created_at) VALUES(event_name,subject,payload || jsonb_build_object('event.type',event_name,'event.field',field_name,'event.oldValue',to_jsonb(OLD)->>changed.key,'event.newValue',to_jsonb(NEW)->>changed.key),origin,clock_timestamp());
   END LOOP;
   IF emitted THEN RETURN NULL; END IF;
  END IF;

 ELSIF TG_TABLE_NAME = 'group_members' THEN
  IF TG_OP = 'DELETE' THEN subject := OLD.member_id; payload := jsonb_build_object('event.groupId',OLD.group_id::text); event_name := 'ministry.left';
  ELSE subject := NEW.member_id; payload := jsonb_build_object('event.groupId',NEW.group_id::text); event_name := 'ministry.joined'; END IF;
  IF NOT EXISTS (SELECT 1 FROM groups WHERE id = (payload->>'event.groupId')::uuid AND type = 'ministry') THEN RETURN NULL; END IF;
 ELSIF TG_TABLE_NAME = 'services' THEN
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'updated_at') = (to_jsonb(OLD) - 'updated_at') THEN RETURN NEW; END IF;
  event_name := CASE WHEN TG_OP = 'INSERT' THEN 'service.created' WHEN NEW.roll_closed_at IS DISTINCT FROM OLD.roll_closed_at AND NEW.roll_closed_at IS NOT NULL THEN 'attendance.closed' ELSE 'service.updated' END;
  payload := jsonb_build_object('service.id',NEW.id::text,'service.typeId',NEW.service_type_id::text,'service.title',NEW.title,'service.date',NEW.service_date::text,'service.cadence',(SELECT cadence FROM service_types WHERE id=NEW.service_type_id));
 ELSIF TG_TABLE_NAME = 'attendance' THEN
  subject := NEW.member_id;event_name := 'attendance.recorded';
  payload := jsonb_build_object('service.id',NEW.service_id::text);
 ELSIF TG_TABLE_NAME = 'follow_up_tasks' THEN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  subject := NEW.member_id;
  event_name := CASE WHEN TG_OP = 'INSERT' THEN 'task.created' WHEN NEW.status = 'completed' THEN 'task.completed' ELSE NULL END;
  payload := jsonb_build_object('task.status',NEW.status,'task.id',NEW.id::text);
 END IF;
 IF subject IS NOT NULL AND NOT EXISTS (SELECT 1 FROM members WHERE id=subject) THEN RETURN NULL; END IF;
 IF event_name IS NOT NULL THEN
  INSERT INTO automation_events(type,member_id,facts,origin_run_id,created_at) VALUES(event_name,subject,payload || jsonb_build_object('event.type',event_name),origin,clock_timestamp());
 END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER automation_member_event AFTER INSERT OR UPDATE ON members FOR EACH ROW EXECUTE FUNCTION capture_automation_event();
--> statement-breakpoint
CREATE TRIGGER automation_ministry_event AFTER INSERT OR DELETE ON group_members FOR EACH ROW EXECUTE FUNCTION capture_automation_event();
--> statement-breakpoint
CREATE TRIGGER automation_service_event AFTER INSERT OR UPDATE ON services FOR EACH ROW EXECUTE FUNCTION capture_automation_event();
--> statement-breakpoint
CREATE TRIGGER automation_attendance_event AFTER INSERT ON attendance FOR EACH ROW EXECUTE FUNCTION capture_automation_event();
--> statement-breakpoint
CREATE TRIGGER automation_task_event AFTER INSERT OR UPDATE ON follow_up_tasks FOR EACH ROW EXECUTE FUNCTION capture_automation_event();
