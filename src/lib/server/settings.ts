/**
 * Reading and writing `app_settings`.
 *
 * Admin-editable configuration that must not need a deploy to change: the
 * absence threshold, and now how a new account's first password is delivered.
 * One jsonb value per key.
 *
 * WARNING — this module has plain exports, so it must never be imported by a
 * route or a component. It imports `@/db`, and a route that reached it would
 * drag the whole schema into the browser bundle (CLAUDE.md §1). It is for
 * other `src/lib/server/*` modules only; the client-safe vocabulary for the
 * delivery setting lives in `src/lib/delivery.ts`.
 */
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { appSettings } from '@/db/schema'

/**
 * Read one setting, falling back when it has never been written.
 *
 * The fallback is the real default: a fresh database has no rows in this table
 * at all beyond what the seed writes, so every caller has to be able to answer
 * without one. That is deliberate — a missing settings row should not be able
 * to break the app, only to leave it at its documented default.
 */
export async function readSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await db.query.appSettings.findFirst({ where: eq(appSettings.key, key) })
  return (row?.value as T | undefined) ?? fallback
}

/** Write one setting, recording who changed it. */
export async function writeSetting(
  key: string,
  value: unknown,
  updatedBy: string | null,
  description?: string,
): Promise<void> {
  await db
    .insert(appSettings)
    .values({
      key,
      value: value as never,
      updatedBy,
      ...(description ? { description } : {}),
    })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: value as never, updatedBy, updatedAt: new Date() },
    })
}
