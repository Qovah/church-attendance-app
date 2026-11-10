CREATE TABLE "member_registrations" (
	"member_id" uuid PRIMARY KEY NOT NULL,
	"service_id" uuid,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_reporting_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"effective_at" timestamp with time zone DEFAULT now() NOT NULL,
	"membership_stage" text NOT NULL,
	"status" text NOT NULL,
	"primary_cell_id" uuid,
	"cell_name" text,
	"gender" text,
	"birth_year" integer,
	"joined_at" date,
	"merged_into_id" uuid,
	"baseline" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_reporting_captures" (
	"service_id" uuid PRIMARY KEY NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"history_complete" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_roster_snapshots" (
	"service_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"eligible" boolean NOT NULL,
	"present" boolean NOT NULL,
	"membership_stage" text NOT NULL,
	"status" text NOT NULL,
	"cell_id" uuid,
	"cell_name" text,
	"gender" text,
	"birth_year" integer,
	"history_known" boolean DEFAULT false NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_roster_snapshots_service_id_member_id_pk" PRIMARY KEY("service_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "church_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"event_date" date NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_registrations" (
	"event_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"status" text DEFAULT 'registered' NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attended_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_registrations_event_id_member_id_pk" PRIMARY KEY("event_id","member_id")
);
--> statement-breakpoint
ALTER TABLE "member_registrations" ADD CONSTRAINT "member_registrations_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_registrations" ADD CONSTRAINT "member_registrations_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_reporting_history" ADD CONSTRAINT "member_reporting_history_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reporting_captures" ADD CONSTRAINT "service_reporting_captures_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_roster_snapshots" ADD CONSTRAINT "service_roster_snapshots_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_roster_snapshots" ADD CONSTRAINT "service_roster_snapshots_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "church_events" ADD CONSTRAINT "church_events_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_registrations" ADD CONSTRAINT "event_registrations_event_id_church_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."church_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_registrations" ADD CONSTRAINT "event_registrations_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_registrations_service_idx" ON "member_registrations" USING btree ("service_id");--> statement-breakpoint
CREATE INDEX "member_registrations_date_idx" ON "member_registrations" USING btree ("registered_at");--> statement-breakpoint
CREATE INDEX "member_reporting_history_member_time_idx" ON "member_reporting_history" USING btree ("member_id","effective_at");--> statement-breakpoint
CREATE INDEX "service_roster_snapshots_member_idx" ON "service_roster_snapshots" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "church_events_date_idx" ON "church_events" USING btree ("event_date");--> statement-breakpoint
CREATE INDEX "event_registrations_member_idx" ON "event_registrations" USING btree ("member_id");
--> statement-breakpoint
-- Append after the generated reporting-table DDL. Additive capture only: no
-- historical registrations or closed-service snapshots are fabricated.
CREATE OR REPLACE FUNCTION capture_member_reporting_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR ROW(NEW.membership_stage, NEW.status, NEW.primary_cell_id,
      NEW.gender, NEW.birth_year, NEW.joined_at, NEW.merged_into_id)
    IS DISTINCT FROM ROW(OLD.membership_stage, OLD.status, OLD.primary_cell_id,
      OLD.gender, OLD.birth_year, OLD.joined_at, OLD.merged_into_id) THEN
    INSERT INTO member_reporting_history
      (member_id, effective_at, membership_stage, status, primary_cell_id, cell_name,
       gender, birth_year, joined_at, merged_into_id, baseline)
    VALUES (NEW.id, clock_timestamp(), NEW.membership_stage, NEW.status,
      NEW.primary_cell_id, (SELECT name FROM groups WHERE id = NEW.primary_cell_id),
      NEW.gender, NEW.birth_year, NEW.joined_at, NEW.merged_into_id, false);
  END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO member_registrations (member_id, registered_at)
      VALUES (NEW.id, NEW.created_at) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
INSERT INTO member_reporting_history
  (member_id, effective_at, membership_stage, status, primary_cell_id, cell_name,
   gender, birth_year, joined_at, merged_into_id, baseline)
SELECT m.id, transaction_timestamp(), m.membership_stage, m.status, m.primary_cell_id,
  g.name, m.gender, m.birth_year, m.joined_at, m.merged_into_id, true
FROM members m LEFT JOIN groups g ON g.id = m.primary_cell_id;
--> statement-breakpoint
CREATE TRIGGER members_reporting_history AFTER INSERT OR UPDATE ON members
FOR EACH ROW EXECUTE FUNCTION capture_member_reporting_history();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION capture_service_reporting_roster() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.roll_closed_at IS NULL OR OLD.roll_closed_at IS NOT NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM service_reporting_captures WHERE service_id = NEW.id) THEN
    -- Reopening and closing again reconciles attendance, not profile history.
    UPDATE service_roster_snapshots r SET present = EXISTS
      (SELECT 1 FROM attendance a WHERE a.service_id = NEW.id AND a.member_id = r.member_id)
      WHERE r.service_id = NEW.id;
    INSERT INTO service_roster_snapshots
      (service_id, member_id, eligible, present, membership_stage, status, cell_id,
       cell_name, gender, birth_year, history_known)
    SELECT NEW.id, m.id, false, true, m.membership_stage, m.status, m.primary_cell_id,
      g.name, m.gender, m.birth_year, false
    FROM attendance a JOIN members m ON m.id = a.member_id
    LEFT JOIN groups g ON g.id = m.primary_cell_id
    WHERE a.service_id = NEW.id ON CONFLICT DO NOTHING;
    UPDATE service_reporting_captures SET history_complete = NOT EXISTS
      (SELECT 1 FROM service_roster_snapshots WHERE service_id = NEW.id AND NOT history_known)
      WHERE service_id = NEW.id;
    RETURN NEW;
  END IF;
  INSERT INTO service_roster_snapshots
    (service_id, member_id, eligible, present, membership_stage, status, cell_id,
     cell_name, gender, birth_year, history_known)
  SELECT NEW.id, p.id, p.eligible, p.present, p.membership_stage, p.status,
    p.cell_id, p.cell_name, p.gender, p.birth_year, p.history_known
  FROM (
    SELECT m.id,
      COALESCE(h.status, m.status::text) = 'active'
        AND CASE WHEN h.id IS NOT NULL THEN COALESCE(h.joined_at, m.created_at::date)
          ELSE COALESCE(m.joined_at, m.created_at::date) END <= NEW.service_date
        AND CASE WHEN h.id IS NOT NULL THEN h.merged_into_id ELSE m.merged_into_id END IS NULL AS eligible,
      EXISTS (SELECT 1 FROM attendance a WHERE a.service_id = NEW.id AND a.member_id = m.id) AS present,
      COALESCE(h.membership_stage, m.membership_stage::text) AS membership_stage,
      COALESCE(h.status, m.status::text) AS status,
      CASE WHEN h.id IS NOT NULL THEN h.primary_cell_id ELSE m.primary_cell_id END AS cell_id,
      CASE WHEN h.id IS NOT NULL THEN h.cell_name ELSE g.name END AS cell_name,
      CASE WHEN h.id IS NOT NULL THEN h.gender ELSE m.gender::text END AS gender,
      CASE WHEN h.id IS NOT NULL THEN h.birth_year ELSE m.birth_year END AS birth_year,
      h.id IS NOT NULL AS history_known
    FROM members m LEFT JOIN groups g ON g.id = m.primary_cell_id
    LEFT JOIN LATERAL (
      SELECT * FROM member_reporting_history h WHERE h.member_id = m.id
        AND h.effective_at < ((NEW.service_date + 1)::timestamp AT TIME ZONE 'Africa/Accra')
      ORDER BY h.effective_at DESC, h.id DESC LIMIT 1
    ) h ON true
  ) p WHERE p.eligible OR p.present;
  INSERT INTO service_reporting_captures (service_id, history_complete)
    SELECT NEW.id, NEW.service_date >= COALESCE((SELECT min(effective_at)::date FROM member_reporting_history), CURRENT_DATE) AND NOT EXISTS
      (SELECT 1 FROM service_roster_snapshots WHERE service_id = NEW.id AND NOT history_known);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER services_reporting_capture AFTER UPDATE OF roll_closed_at ON services
FOR EACH ROW EXECUTE FUNCTION capture_service_reporting_roster();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION amend_service_reporting_presence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE sid uuid; mid uuid;
BEGIN
  sid := CASE WHEN TG_OP = 'DELETE' THEN OLD.service_id ELSE NEW.service_id END;
  mid := CASE WHEN TG_OP = 'DELETE' THEN OLD.member_id ELSE NEW.member_id END;
  -- Serialize amendments with service close/reopen, including writes from imports.
  PERFORM 1 FROM services WHERE id = sid FOR UPDATE;
  IF EXISTS (SELECT 1 FROM services WHERE id = sid AND roll_closed_at IS NOT NULL)
    AND EXISTS (SELECT 1 FROM service_reporting_captures WHERE service_id = sid) THEN
    IF TG_OP = 'DELETE' THEN
      UPDATE service_roster_snapshots SET present = false WHERE service_id = sid AND member_id = mid;
    ELSE
      INSERT INTO service_roster_snapshots
        (service_id, member_id, eligible, present, membership_stage, status,
         cell_id, cell_name, gender, birth_year, history_known)
      SELECT sid, m.id, false, true, m.membership_stage, m.status,
        m.primary_cell_id, g.name, m.gender, m.birth_year, false
      FROM members m LEFT JOIN groups g ON g.id = m.primary_cell_id WHERE m.id = mid
      ON CONFLICT (service_id, member_id) DO UPDATE SET present = true;
      UPDATE service_reporting_captures SET history_complete = NOT EXISTS
        (SELECT 1 FROM service_roster_snapshots WHERE service_id = sid AND NOT history_known)
        WHERE service_id = sid;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_reporting_presence AFTER INSERT OR DELETE ON attendance
FOR EACH ROW EXECUTE FUNCTION amend_service_reporting_presence();

--> statement-breakpoint
-- Appended to the additive reporting migration. Prevent a later member merge
-- from duplicating event registrations or losing the surviving attendance.
CREATE OR REPLACE FUNCTION reconcile_merged_event_registrations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.merged_into_id IS NOT NULL AND OLD.merged_into_id IS DISTINCT FROM NEW.merged_into_id THEN
    INSERT INTO event_registrations (event_id, member_id, status, registered_at, attended_at, cancelled_at, updated_at)
    SELECT event_id, NEW.merged_into_id, status, registered_at, attended_at, cancelled_at, now()
      FROM event_registrations WHERE member_id = NEW.id
    ON CONFLICT (event_id, member_id) DO UPDATE SET
      status = CASE
        WHEN event_registrations.status = 'attended' OR EXCLUDED.status = 'attended' THEN 'attended'
        WHEN event_registrations.status = 'registered' OR EXCLUDED.status = 'registered' THEN 'registered'
        ELSE 'cancelled' END,
      registered_at = LEAST(event_registrations.registered_at, EXCLUDED.registered_at),
      attended_at = LEAST(event_registrations.attended_at, EXCLUDED.attended_at),
      cancelled_at = CASE
        WHEN event_registrations.status = 'cancelled' AND EXCLUDED.status = 'cancelled'
        THEN LEAST(event_registrations.cancelled_at, EXCLUDED.cancelled_at) ELSE NULL END,
      updated_at = now();
    DELETE FROM event_registrations WHERE member_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER members_event_merge AFTER UPDATE OF merged_into_id ON members
  FOR EACH ROW EXECUTE FUNCTION reconcile_merged_event_registrations();

--> statement-breakpoint
-- Renaming a cell starts a new observed profile state for its members.
CREATE OR REPLACE FUNCTION capture_group_reporting_name() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    INSERT INTO member_reporting_history (member_id,effective_at,membership_stage,status,primary_cell_id,cell_name,gender,birth_year,joined_at,merged_into_id,baseline)
    SELECT id,clock_timestamp(),membership_stage,status,primary_cell_id,NEW.name,gender,birth_year,joined_at,merged_into_id,false FROM members WHERE primary_cell_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER groups_reporting_name AFTER UPDATE OF name ON groups FOR EACH ROW EXECUTE FUNCTION capture_group_reporting_name();
