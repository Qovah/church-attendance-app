ALTER TABLE "groups" DROP CONSTRAINT "groups_leader_user_id_user_id_fk";
--> statement-breakpoint
DROP INDEX "groups_leader_idx";--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "leader_member_id" uuid;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_leader_member_id_members_id_fk" FOREIGN KEY ("leader_member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "groups_leader_idx" ON "groups" USING btree ("leader_member_id");--> statement-breakpoint
/*
 * Hand-written backfill, added to the generated migration.
 *
 * A leader stops being a `user` and becomes a `member`, so carry each existing
 * leader across by the link that already joins the two: `members.user_id`.
 * Without this the DROP COLUMN below would silently discard every named
 * leader, and a cell with no leader is a cell whose roll nobody marks.
 *
 * `members.user_id` is unique, so the correlated subquery can return at most
 * one row. Merged tombstones are excluded (README "Things that will bite you"
 * #6) so a leader is never pointed at a record that has been merged away.
 *
 * On this database that resolves one group — Dansoman, led by a user with no
 * member record — to NULL, which is expected and agreed (DECISIONS.md §2): the
 * leader is re-picked from the member list in the UI afterwards. No member is
 * invented for an account that never had one.
 */
UPDATE "groups" SET "leader_member_id" = (
  SELECT "members"."id" FROM "members"
  WHERE "members"."user_id" = "groups"."leader_user_id"
    AND "members"."merged_into_id" IS NULL
)
WHERE "groups"."leader_user_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "groups" DROP COLUMN "leader_user_id";
