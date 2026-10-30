/**
 * Global Start configuration.
 *
 * IMPORTANT: the mere existence of this file turns OFF TanStack Start's
 * automatic CSRF protection. It is re-registered manually below — do not
 * remove it, and do not widen the filter.
 */
import { createCsrfMiddleware, createMiddleware, createStart } from '@tanstack/react-start'

/**
 * Gives each request its own database connection on Cloudflare Workers.
 *
 * Must wrap everything, not just server functions: route loaders, the Better
 * Auth handler at /api/auth/* and the SMS delivery webhook all query the
 * database, and a request that reaches any of them without this scope falls
 * back to the shared pool — which on Workers hangs rather than failing. See
 * the comment at the top of src/db/index.ts.
 *
 * This is a no-op in Node, so `pnpm dev` and the scripts are unaffected.
 *
 * `@/db` is imported DYNAMICALLY, inside the server handler, and that is not a
 * style choice — it is trap 11 in docs/ARCHITECTURE.md. This file is part of
 * the *client* entry bundle. A top-level `import { withRequestDb } from '@/db'`
 * therefore drags drizzle and `pg` into the browser, where evaluating them
 * throws and takes hydration down across the whole app — every page renders
 * blank with no server-side error to show for it. The `.server()` body is
 * stripped from the client build, so the import has to live in here.
 *
 * Confirm with: the client bundle must contain no drizzle internals —
 *   grep -rl "drizzle:entityKind" .output/public/assets/   # expect no matches
 */
const dbScopeMiddleware = createMiddleware({ type: 'request' }).server(async ({ next }) => {
  const { withRequestDb } = await import('@/db')
  return withRequestDb(() => next())
})

/**
 * Scoped to server functions only, matching the framework's own guidance.
 *
 * Server functions are same-origin RPC endpoints and are what actually needs
 * protecting. Validating *every* request instead breaks ordinary navigation:
 * a browser sends `Sec-Fetch-Site: none` when you type a URL into the address
 * bar, which fails the default `same-origin` check and returns 403 for the
 * whole app. (Learned the hard way — the homepage 403'd on first boot.)
 *
 * Note this leaves server routes, including the SimplySend delivery webhook,
 * outside CSRF. That is correct — provider callbacks are legitimately
 * cross-site and cannot carry same-origin headers — but it means those routes
 * must authenticate themselves another way: a shared-secret path token plus a
 * lookup of the provider campaign ID. See src/routes/api/webhooks.
 */
export const startInstance = createStart(() => ({
  /*
   * Order matters: the database scope has to be outside the CSRF check, so
   * that a rejected request still unwinds through a well-formed context.
   */
  requestMiddleware: [
    dbScopeMiddleware,
    createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === 'serverFn' }),
  ],
}))
