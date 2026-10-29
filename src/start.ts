/**
 * Global Start configuration.
 *
 * IMPORTANT: the mere existence of this file turns OFF TanStack Start's
 * automatic CSRF protection. It is re-registered manually below — do not
 * remove it, and do not widen the filter.
 */
import { createCsrfMiddleware, createStart } from '@tanstack/react-start'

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
  requestMiddleware: [createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === 'serverFn' })],
}))
