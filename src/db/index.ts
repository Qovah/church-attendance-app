/**
 * Database access, for two quite different runtimes.
 *
 * Everything in the app imports the same `db`, but what it resolves to depends
 * on where the code is running:
 *
 *  - **Node** (`pnpm dev`, and every script in scripts/) gets one long-lived
 *    pool, reused for the life of the process. This is the normal, correct
 *    shape and is what `pool.end()` in the scripts shuts down.
 *  - **Cloudflare Workers** gets a fresh connection per request, held in an
 *    AsyncLocalStorage scope entered by the request middleware in src/start.ts.
 *
 * Why Workers cannot share a pool — this cost a debugging session, so in full:
 * a Worker isolate is reused across requests, but a socket belongs to the
 * request that opened it. Reusing a pooled connection on a later request does
 * not throw; it **hangs**, and the runtime eventually kills the request with
 * "your Worker's code had hung and would never generate a response". The
 * signature is unmistakable once you've seen it: the first few requests on a
 * cold isolate succeed, then every route 500s until the isolate is recycled.
 * It also will not show up in `pnpm dev`, because Node has no such rule.
 *
 * The per-request connection is deliberately NOT closed when the request
 * handler resolves. SSR streams, so the response body can still be rendering —
 * and still querying — after that point; closing early turns a slow page into a
 * broken one. Cloudflare tears down request-scoped sockets itself, which is the
 * mechanism we are relying on instead.
 *
 * `db` is a Proxy rather than a function call (`getDb().select(...)`) purely so
 * that the 16 modules and 10 scripts that already `import { db } from '@/db'`
 * did not all have to change, Better Auth included — it is handed `db` once at
 * module construction and keeps it forever, so whatever it holds has to be able
 * to resolve per-request on its own.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { type NodePgDatabase, drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

export type Db = NodePgDatabase<typeof schema>

/**
 * True on Cloudflare Workers. `navigator.userAgent` is Cloudflare's documented
 * marker for this; Node sets it to something like "Node.js/22", so the check is
 * safe in both directions and does not depend on a build-time flag.
 */
const isWorkers = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers'

const requestScope = new AsyncLocalStorage<Db>()

function connectionString(): string {
  /*
   * Read lazily, not at module load. On Workers the value arrives from the
   * Worker's secrets, and reading it at import time ties the module's
   * evaluation order to how the host populates process.env.
   */
  const url = process.env.DATABASE_URL
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set. Locally: copy .env.example to .env. ' +
        'On Cloudflare: `wrangler secret put DATABASE_URL`, or bind Hyperdrive.',
    )
  }
  return url
}

/**
 * The Hyperdrive connection string, when the binding is present.
 *
 * Bindings are NOT exposed on `process.env` — only secrets and vars are, via
 * `nodejs_compat_populate_process_env`. A binding is a live object on the
 * Worker's env, so it has to be read from there, which is what the
 * `cloudflare:workers` module gives us at module scope.
 *
 * The import is dynamic and inside a try because `cloudflare:workers` does not
 * exist off-Workers: a static import would break `pnpm dev` and every script in
 * scripts/. Falling back to DATABASE_URL rather than throwing is deliberate —
 * Hyperdrive is a latency optimisation, and losing it should make the app slow,
 * not dead.
 *
 * Memoised on the promise so concurrent requests resolve it once.
 */
let hyperdriveUrl: Promise<string | null> | null = null

function resolveHyperdriveUrl(): Promise<string | null> {
  hyperdriveUrl ??= (async () => {
    if (!isWorkers) return null
    try {
      const { env } = (await import('cloudflare:workers')) as unknown as {
        env: Record<string, { connectionString?: string } | undefined>
      }
      return env.HYPERDRIVE?.connectionString ?? null
    } catch {
      return null
    }
  })()
  return hyperdriveUrl
}

function createPool(max: number, url: string = connectionString()): { db: Db; pool: Pool } {
  const pool = new Pool({ connectionString: url, max, idleTimeoutMillis: 5_000 })
  return { db: drizzle(pool, { schema }), pool }
}

/*
 * The Node singleton. Cached on globalThis so Vite HMR does not open a new
 * pool on every reload — without this, an afternoon of editing leaves dozens of
 * idle connections against Postgres.
 */
const globalForDb = globalThis as unknown as { ghlcDbSingleton?: { db: Db; pool: Pool } }

function longLived(): { db: Db; pool: Pool } {
  globalForDb.ghlcDbSingleton ??= createPool(5)
  return globalForDb.ghlcDbSingleton
}

/** Whichever connection the current context should be using. */
function active(): Db {
  return requestScope.getStore() ?? longLived().db
}

/**
 * Forwards every property access to the connection for the current context.
 *
 * Methods are bound to the resolved target: drizzle's builders rely on `this`,
 * and handing back an unbound function would break `db.transaction(...)` in
 * ways that only show up at runtime.
 */
function forward<T extends object>(resolve: () => T): T {
  return new Proxy({} as T, {
    get(_target, property) {
      const target = resolve()
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
    has(_target, property) {
      return property in resolve()
    },
  })
}

export const db: Db = forward(active)

/**
 * The long-lived Node pool, for scripts that need to `end()` it so the process
 * can exit. Always the singleton, never a request-scoped connection — a script
 * has no request, and a Worker has no reason to close one.
 */
export const pool: Pool = forward(() => longLived().pool)

/**
 * Runs `fn` with a connection scoped to one request.
 *
 * A no-op outside Workers: in Node the shared pool is already the right answer,
 * and creating a pool per request there would leak connections, since nothing
 * would ever close them.
 */
export async function withRequestDb<T>(fn: () => T | Promise<T>): Promise<T> {
  if (!isWorkers || requestScope.getStore()) return fn()
  const url = (await resolveHyperdriveUrl()) ?? connectionString()
  return requestScope.run(createPool(2, url).db, fn)
}

export { schema }
