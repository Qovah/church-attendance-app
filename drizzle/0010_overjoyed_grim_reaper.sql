CREATE TABLE "birthday_greetings" (
	"member_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"birthday_on" date NOT NULL,
	"phone_e164" text,
	"rendered_message" text,
	"status" text DEFAULT 'sent' NOT NULL,
	"error" text,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "birthday_greetings_member_id_year_pk" PRIMARY KEY("member_id","year")
);
--> statement-breakpoint
ALTER TABLE "birthday_greetings" ADD CONSTRAINT "birthday_greetings_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "birthday_greetings_year_idx" ON "birthday_greetings" USING btree ("year","sent_at");