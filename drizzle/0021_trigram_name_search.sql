-- Trigram index on member names, for typo-tolerant search.
--
-- Hand-written: drizzle-kit does not emit CREATE EXTENSION, and this index is
-- deliberately kept outside drizzle's schema model (see the note in
-- src/db/schema/members.ts) so that a future `drizzle-kit generate` neither
-- duplicates nor drops it.
--
-- The index serves the recall half of the search described in
-- ARCHITECTURE.md §13.11: Postgres finds candidates, src/lib/search.ts ranks
-- them. `lower(display_name)` matches the expression the query uses, and the
-- same expression `byName` already sorts by (src/lib/server/roster-filters.ts),
-- whose comment predicted needing exactly this index.
--
-- No `unaccent`: it is STABLE rather than IMMUTABLE and so cannot appear in an
-- index expression without a custom immutable wrapper. Accent folding happens
-- in JS instead, where it costs nothing. This roster's names are effectively
-- all unaccented ASCII.
--
-- Both statements are idempotent, which matters because this runs once per
-- Neon branch (prod, preview, dev).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "members_display_name_trgm_idx"
  ON "members" USING gin (lower("display_name") gin_trgm_ops);
