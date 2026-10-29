import { createServerFn } from '@tanstack/react-start'
import { sessionMiddleware } from './middleware'
import type { Capability } from '@/lib/permissions'
import { capabilitiesFor } from '@/lib/permissions'

export type SessionPayload = {
  user: {
    id: string
    name: string
    email: string
    role: string
    phoneNumber: string | null
    /** True while an administrator-set password is still in force. */
    mustChangePassword: boolean
  } | null
  capabilities: Capability[]
}

/**
 * Current session plus the resolved capability list.
 *
 * The capability list is sent to the client so the UI can hide what a user
 * cannot do — but it is only ever a hint. Each server function re-checks.
 */
export const fetchSession = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }): SessionPayload => {
    if (!context.user || context.user.banned) {
      return { user: null, capabilities: [] }
    }

    return {
      user: {
        id: context.user.id,
        name: context.user.name,
        email: context.user.email,
        role: context.user.role,
        phoneNumber: context.user.phoneNumber,
        mustChangePassword: context.user.mustChangePassword,
      },
      capabilities: [...capabilitiesFor(context.user.role)],
    }
  })

export const sessionQueryOptions = {
  queryKey: ['session'] as const,
  queryFn: () => fetchSession(),
  staleTime: 60_000,
}
