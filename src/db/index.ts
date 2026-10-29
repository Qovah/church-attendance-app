import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

const connectionString = process.env.DATABASE_URL

if (!connectionString) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.')
}

/**
 * Pool lives at module scope so it is reused across invocations.
 *
 * On Vercel Fluid Compute this is the recommended shape, and at deploy time it
 * should additionally be registered with `attachDatabasePool` from
 * `@vercel/functions` so idle connections are closed before suspension.
 * Note: do NOT set max to 1 — that's stale serverless advice and starves
 * concurrent requests. A small pool is correct.
 *
 * The globalThis cache keeps Vite HMR from opening a new pool on every reload.
 */
const globalForDb = globalThis as unknown as { ghlcPoolSingleton?: Pool }

export const pool =
  globalForDb.ghlcPoolSingleton ??
  new Pool({
    connectionString,
    max: 5,
    min: 1,
    idleTimeoutMillis: 5_000,
  })

if (process.env.NODE_ENV !== 'production') {
  globalForDb.ghlcPoolSingleton = pool
}

export const db = drizzle(pool, { schema })

export type Db = typeof db
export { schema }
