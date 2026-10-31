/*
 * Drop the per-role scope column.
 *
 * It was added hours earlier and enforced nowhere: every query returned the
 * whole church regardless of the setting, so the roles screen was promising
 * something the server did not keep. Removing it is more honest than leaving a
 * switch that does nothing, and per-cell limiting — if it is ever actually
 * wanted — belongs in a permission that each query enforces, not a flag every
 * future query has to remember to consult (DECISIONS.md §5).
 */
ALTER TABLE "roles" DROP COLUMN "scope";