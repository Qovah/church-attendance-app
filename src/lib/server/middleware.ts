/**
 * Server-function middleware: session resolution and authorisation.
 *
 * Every `createServerFn` is a publicly POST-able RPC endpoint. Route guards
 * (`beforeLoad`) only hide UI — they do not protect anything. So authorisation
 * is enforced here, server-side, on every call.
 */
import { createMiddleware } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { auth } from '@/lib/auth'
import type { Capability, Role } from '@/lib/permissions'
import { can } from '@/lib/permissions'

export class UnauthenticatedError extends Error {
  readonly code = 'UNAUTHENTICATED'
  constructor() {
    super('You must be signed in to do that.')
    this.name = 'UnauthenticatedError'
  }
}

export class ForbiddenError extends Error {
  readonly code = 'FORBIDDEN'
  constructor(capability: Capability) {
    super(`You do not have permission to do that (requires: ${capability}).`)
    this.name = 'ForbiddenError'
  }
}

export type AuthedUser = {
  id: string
  name: string
  email: string
  role: string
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
        role: (result.user as { role?: string }).role ?? 'group_leader',
        phoneNumber: (result.user as { phoneNumber?: string | null }).phoneNumber ?? null,
        banned: (result.user as { banned?: boolean }).banned ?? false,
        mustChangePassword:
          (result.user as { mustChangePassword?: boolean }).mustChangePassword ?? false,
      }
    : null

  return next({ context: { user } })
})

/** Requires a signed-in, non-banned user. */
export const authedMiddleware = createMiddleware({ type: 'function' })
  .middleware([sessionMiddleware])
  .server(async ({ next, context }) => {
    if (!context.user || context.user.banned) {
      throw new UnauthenticatedError()
    }
    return next({ context: { user: context.user } })
  })

/**
 * Requires a specific capability.
 *
 * Usage:
 *   createServerFn({ method: 'POST' })
 *     .middleware([requireCapability('member:write')])
 *     .validator(...)
 *     .handler(...)
 */
export function requireCapability(capability: Capability) {
  return createMiddleware({ type: 'function' })
    .middleware([authedMiddleware])
    .server(async ({ next, context }) => {
      if (!can(context.user.role, capability)) {
        throw new ForbiddenError(capability)
      }
      return next({ context: { user: context.user, role: context.user.role as Role } })
    })
}
