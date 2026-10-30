/**
 * Server-function middleware: session resolution and authorisation.
 *
 * Every `createServerFn` is a publicly POST-able RPC endpoint. Route guards
 * (`beforeLoad`) only hide UI — they do not protect anything. So authorisation
 * is enforced here, server-side, on every call.
 *
 * Authorisation is no longer a role name. Roles live in the database and a
 * login may hold several, so the middleware resolves the union of their
 * permissions once per request and puts the resolved set in the context. A
 * handler asks `can(context.permissions, 'members.update')` — it cannot ask
 * about a role, which is deliberate: "is this person a pastor?" stopped being
 * a question with a stable answer the moment roles became editable.
 */
import { createMiddleware } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { auth } from '@/lib/auth'
import type { Permission } from '@/lib/permission-catalog'
import { can } from '@/lib/permission-catalog'
import { NO_ACCESS, type ResolvedAccess, resolveAccess } from '@/lib/server/role-resolution'

export class UnauthenticatedError extends Error {
  readonly code = 'UNAUTHENTICATED'
  constructor() {
    super('You must be signed in to do that.')
    this.name = 'UnauthenticatedError'
  }
}

export class ForbiddenError extends Error {
  readonly code = 'FORBIDDEN'
  constructor(permission: Permission) {
    super(`You do not have permission to do that (requires: ${permission}).`)
    this.name = 'ForbiddenError'
  }
}

export type AuthedUser = {
  id: string
  name: string
  email: string
  phoneNumber: string | null
  banned: boolean
  mustChangePassword: boolean
}

/** Resolves the session. Does not require one — context.user may be null. */
export const sessionMiddleware = createMiddleware({ type: 'function' }).server(async ({ next }) => {
  const request = getRequest()
  const result = await auth.api.getSession({ headers: request.headers })

  const user: AuthedUser | null = result?.user
    ? {
        id: result.user.id,
        name: result.user.name,
        email: result.user.email,
        phoneNumber: (result.user as { phoneNumber?: string | null }).phoneNumber ?? null,
        banned: (result.user as { banned?: boolean }).banned ?? false,
        mustChangePassword:
          (result.user as { mustChangePassword?: boolean }).mustChangePassword ?? false,
      }
    : null

  /*
   * A banned user resolves to no access at all rather than to their roles.
   * Deactivation has to beat every grant, and doing it here means no handler
   * can forget it.
   */
  const access: ResolvedAccess = user && !user.banned ? await resolveAccess(user.id) : NO_ACCESS

  return next({ context: { user, access, permissions: access.permissions } })
})

/** Requires a signed-in, non-banned user. */
export const authedMiddleware = createMiddleware({ type: 'function' })
  .middleware([sessionMiddleware])
  .server(async ({ next, context }) => {
    if (!context.user || context.user.banned) {
      throw new UnauthenticatedError()
    }
    return next({
      context: { user: context.user, access: context.access, permissions: context.permissions },
    })
  })

/**
 * Requires a specific permission.
 *
 * Usage:
 *   createServerFn({ method: 'POST' })
 *     .middleware([requirePermission('members.update')])
 *     .validator(...)
 *     .handler(...)
 */
export function requirePermission(permission: Permission) {
  return createMiddleware({ type: 'function' })
    .middleware([authedMiddleware])
    .server(async ({ next, context }) => {
      if (!can(context.permissions, permission)) {
        throw new ForbiddenError(permission)
      }
      return next({
        context: { user: context.user, access: context.access, permissions: context.permissions },
      })
    })
}

/**
 * Requires any one of several permissions.
 *
 * Needed because a few screens are reachable by more than one route to the
 * same data — the members list is readable by anybody who may see members at
 * all, whatever else their role allows. Reports the first permission in the
 * refusal, which is the one most callers will have meant.
 */
export function requireAnyPermission(permissions: readonly [Permission, ...Permission[]]) {
  return createMiddleware({ type: 'function' })
    .middleware([authedMiddleware])
    .server(async ({ next, context }) => {
      if (!permissions.some((p) => can(context.permissions, p))) {
        throw new ForbiddenError(permissions[0])
      }
      return next({
        context: { user: context.user, access: context.access, permissions: context.permissions },
      })
    })
}
