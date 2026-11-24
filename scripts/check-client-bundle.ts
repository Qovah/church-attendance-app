/**
 * Fails if any server-only module is reachable from the browser bundle.
 *
 * This is the check that catches trap 11 — the one failure mode in this
 * codebase that is both silent and serious.
 *
 * A server module reaches the client when it exports something *other* than a
 * server function. TanStack Start replaces a server module with a client stub
 * only if every export is a `createServerFn`; add one plain `export const
 * fooQueryOptions = …` that a route imports, and the whole module is bundled
 * for the browser instead — dragging in whatever it imports at the top level.
 *
 * Two things go wrong when that happens, and neither announces itself:
 *
 *  1. **Disclosure.** `@/db/schema` ships to anyone who opens devtools: every
 *     table, every column, every foreign key. Nothing is *exploitable* on its
 *     own — authorisation lives in the server functions — but it is a free map
 *     of a database holding ~1,000 people's phone numbers and home addresses,
 *     and it is handed out to the public internet.
 *  2. **Hydration.** If the module reaches anything truly Node-only, the
 *     browser throws while evaluating it and hydration dies app-wide. Every
 *     page renders blank, with a correct HTTP 200 and nothing in the server
 *     log.
 *
 * Detection is by sourcemap rather than by grepping for strings, because
 * minification renames everything and a string search finds only the leaks you
 * already thought of. The maps are built here and deleted afterwards — they are
 * never shipped, since publishing them would disclose far more than the schema.
 *
 * Run it after any change to what a route imports.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { globSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const CLIENT_ASSETS = resolve(ROOT, '.output/public/assets')

/**
 * Modules that must never be reachable from the browser.
 *
 * `src/db/` is the schema and the connection; `src/lib/auth.ts` is the Better
 * Auth instance, holding the secret and the adapter. Neither has any legitimate
 * reason to be in a client chunk, so either one appearing is a real leak.
 *
 * NOTE `src/lib/server/` is deliberately NOT in this list, and that is not an
 * oversight. Start does not delete a stubbed server module — it rewrites it
 * *in place*, under its original path, replacing each handler body with
 * `.handler(createClientRpc(id))`. So importing a server function from a
 * component legitimately puts `src/lib/server/x.ts` into a client sourcemap
 * with none of its code. Failing on the path would therefore flag the normal,
 * correct case, and a check that cries wolf gets switched off.
 *
 * What actually matters is whether server *code* came with it, which is what
 * FORBIDDEN_CONTENT below tests.
 */
const FORBIDDEN_MODULES = [/(^|\/)src\/db\//, /(^|\/)src\/lib\/auth\.ts$/]

/**
 * Strings that should never survive into a client chunk.
 *
 * This is the half that catches a real leak regardless of module paths, since
 * it reads the shipped bytes rather than the build's account of them. Each
 * entry is high-signal — present only if genuine server code was bundled, and
 * robust to minification, which renames identifiers but never string literals.
 *
 * Deliberately NOT listed: capability names like `service:manage`. Those come
 * from src/lib/permission-catalog.ts, which is shared on purpose so the nav can hide
 * what you cannot use. Hiding a menu item is UX; the server function enforces
 * it regardless.
 */
const FORBIDDEN_CONTENT: Array<[label: string, needle: string]> = [
  ['drizzle schema', 'drizzle:entityKind'],
  ['drizzle table builder', 'PgForeignKeyBuilder'],
  ['a database column name', 'merged_into_id'],
  ['a database column name', 'roll_closed_at'],
  ['a database table name', 'merge_candidates'],
  ['authorisation internals', 'requireCapability'],
  ['authorisation internals', 'UnauthenticatedError'],
  ['the postgres driver', 'pg-cloudflare'],
  ['a live SimplySend key', 'ss_live_'],
  ['the SMS provider config', 'SIMPLYSEND_API_KEY'],
  /*
   * The email channel delivers a credential, so its own credential must not
   * ship. The Cloudflare token is read in `src/lib/email/index.ts`, which is
   * reached only from `src/lib/server/users.ts` — a module whose every export
   * is a server function, and therefore stubbed. If that ever stops being
   * true, this is what says so.
   */
  ['the Cloudflare email token', 'CLOUDFLARE_EMAIL_TOKEN'],
  ['the email sending endpoint', 'email/sending/send'],
  /*
   * The AI importer. Its keys are the church's and are billable, so a leak
   * costs money as well as disclosing a credential.
   *
   * The prompt is listed alongside them for a different reason: it is the
   * only tell-tale that is *distinctive and harmless to publish*, which makes
   * it the reliable detector. A key is absent from a dev build whether or not
   * the module leaked, so testing for the key alone would pass for the wrong
   * reason. The prompt string ships if and only if
   * `src/lib/server/member-ai-import.ts` was bundled for the browser — which
   * would also mean the SDK and both providers came with it.
   */
  ['an AI provider key', 'ANTHROPIC_API_KEY'],
  ['an AI provider key', 'OPENAI_API_KEY'],
  ['the member-extraction prompt', 'YOUR ONE JOB IS TO READ'],
]

/**
 * `src/start.ts` is legitimately part of the client entry: it is where request
 * middleware is registered, and Start evaluates it on both sides. It is only
 * safe because every server-only import inside it is dynamic, in a `.server()`
 * body. A top-level server import there would leak — the content scan is what
 * would catch that, not the module list.
 */
const EXPECTED_CLIENT_ENTRY = new Set(['src/start.ts'])

function build(): void {
  console.log('Building client with sourcemaps (this is not the shipped build)…')
  execFileSync('npx', ['vite', 'build', '--sourcemap'], {
    cwd: ROOT,
    stdio: 'inherit',
  })
}

function normalise(source: string): string {
  // Sourcemap paths are relative to the asset directory: ../../../src/x.ts
  const cleaned = source.replace(/^(\.\.\/)+/, '').replace(/^\/+/, '')
  // `?url` and friends: keep the path, drop the query. `?? cleaned` because
  // String.split can be typed as possibly-empty.
  return cleaned.split('?')[0] ?? cleaned
}

function main(): void {
  build()

  const maps = globSync('*.map', { cwd: CLIENT_ASSETS })
  if (maps.length === 0) {
    console.error('No sourcemaps found — the build layout changed. This check is not working.')
    process.exit(1)
  }

  /** chunk file -> leaked module paths */
  const leaks = new Map<string, string[]>()

  for (const map of maps) {
    const full = resolve(CLIENT_ASSETS, map)
    const parsed = JSON.parse(readFileSync(full, 'utf8')) as { sources?: string[] }
    const sources = (parsed.sources ?? []).filter((s) => !s.includes('node_modules')).map(normalise)

    const bad = [...new Set(sources)]
      .filter((s) => !EXPECTED_CLIENT_ENTRY.has(s))
      .filter((s) => FORBIDDEN_MODULES.some((pattern) => pattern.test(s)))
      .sort()

    if (bad.length > 0) leaks.set(map.replace(/\.map$/, ''), bad)
  }

  /*
   * The content half: read the shipped bytes. This is what catches a leak the
   * module list cannot see — a top-level server import in src/start.ts, or
   * server code inlined into a chunk under some other path.
   */
  const chunks = globSync('*.js', { cwd: CLIENT_ASSETS })
  for (const chunk of chunks) {
    const code = readFileSync(resolve(CLIENT_ASSETS, chunk), 'utf8')
    const hits = FORBIDDEN_CONTENT.filter(([, needle]) => code.includes(needle)).map(
      ([label, needle]) => `${label}  (matched "${needle}")`,
    )
    if (hits.length > 0) leaks.set(chunk, [...(leaks.get(chunk) ?? []), ...hits])
  }

  // Never ship these. They would disclose the entire server source.
  for (const map of maps) rmSync(resolve(CLIENT_ASSETS, map), { force: true })

  if (leaks.size === 0) {
    console.log(
      `\n  PASS  no server-only code is reachable from the browser` +
        ` (${maps.length} sourcemaps, ${chunks.length} chunks checked)`,
    )
    return
  }

  console.error('\n  FAIL  server-only code is in the client bundle:\n')
  for (const [chunk, modules] of leaks) {
    console.error(`  ${chunk}`)
    for (const m of modules) console.error(`      ${m}`)
  }
  console.error(
    [
      '',
      'Almost always this is a server module with a non-server-function export',
      '(typically `fooQueryOptions`) that a route imports. Start can only swap in',
      'a client stub when EVERY export of the module is a createServerFn, so one',
      'plain export pulls the whole module — and its imports — into the browser.',
      '',
      'Fix: move the plain export into a client-safe module that imports the',
      'server function, rather than living beside it.',
      '',
    ].join('\n'),
  )
  process.exit(1)
}

main()
