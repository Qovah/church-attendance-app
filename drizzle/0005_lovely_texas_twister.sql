ALTER TABLE "user" ADD COLUMN "must_change_password" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Every account that existed before this migration was created for phone-OTP
-- sign-in and therefore has NO password at all. Sign-in is now password-only,
-- so each of them needs one set by an administrator before it can be used.
--
-- Flagging them here means that the moment an admin sets that first password,
-- the holder is forced to replace it — the same guarantee a newly created
-- account gets, rather than a quieter rule for the accounts that happen to
-- predate the change.
--
-- Note this does not lock anyone out any further than they already are: with
-- no credential account, these logins cannot authenticate either way. The
-- first password has to come from `pnpm auth:set-password`, which is the
-- documented bootstrap for exactly this chicken-and-egg.
UPDATE "user" SET "must_change_password" = true;
