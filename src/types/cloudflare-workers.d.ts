/**
 * Minimal declaration for the `cloudflare:workers` built-in module.
 *
 * Declared here rather than pulled in from @cloudflare/workers-types, because
 * that package replaces a large amount of the DOM lib and this app is a browser
 * app as much as a Worker — adopting it would change the types of `fetch`,
 * `Request` and `Response` everywhere, to fix one import.
 *
 * Only `env` is declared, and only loosely: it is the Worker's bindings object,
 * which is where Hyperdrive appears. Bindings are not on `process.env` — that
 * only carries secrets and vars — so this is the one way to reach it.
 *
 * The module exists only on Workers. src/db/index.ts imports it dynamically,
 * inside a try, for exactly that reason; this declaration makes the compiler
 * agree that the import is legitimate without claiming it resolves at runtime.
 */
declare module 'cloudflare:workers' {
  /** Hyperdrive is the only binding this app reads from here. */
  export const env: Record<string, { connectionString?: string } | undefined>
}
