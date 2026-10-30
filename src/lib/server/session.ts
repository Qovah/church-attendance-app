import { createServerFn } from '@tanstack/react-start'
import type { Permission, RoleScope } from '@/lib/permission-catalog'
import { sessionMiddleware } from './middleware'

export type SessionPayload = {
  user: {
    id: string
    name: string
    email: string
    phoneNumber: string | null
    /** True while an administrator-set password is still in force. */
    mustChangePassword: boolean
  } | null
  /**
   * The resolved union across every role held. Sent to the client so the UI
   * can hide what a user cannot do — but it is only ever a hint. Each server
   * function re-checks, because each one is a publicly POST-able endpoint.
   */
  permissions: Permission[]
  /** The widest scope across the roles held. */
  scope: RoleScope
  /**
   * The roles themselves, for display — "Cell Leader, Media Team" under the
   * user's name, and so somebody looking at their own account can see where
   * their access comes from rather than being told only what it is.
   */
  roles: { id: string; slug: string; name: string }[]
}

/**
 * Current session plus resolved access.
 *
 * Note what is no longer here: a `role` string. A login may hold several
 * roles now, and what matters downstream is the permission set, so the UI is
 * given that rather than a name it would have to interpret.
 */
export const fetchSession = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }): SessionPayload => {
    if (!context.user || context.user.banned) {
      return { user: null, permissions: [], scope: 'own_cell', roles: [] }
    }

    return {
      user: {
        id: context.user.id,
        name: context.user.name,
        email: context.user.email,
        phoneNumber: context.user.phoneNumber,
        mustChangePassword: context.user.mustChangePassword,
      },
      permissions: [...context.access.permissions],
      scope: context.access.scope,
      roles: context.access.roles,
    }
  })
