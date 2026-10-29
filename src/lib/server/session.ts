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
      },
      capabilities: [...capabilitiesFor(context.user.role)],
    }
  })

/**
 * Whether login codes are actually being texted.
 *
 * The login screen needs this because in dry-run mode the code is printed to
 * the server console and no SMS is sent — which, without a visible notice,
 * looks exactly like a broken login: the form says "code sent" and nothing
 * ever arrives. Returns a boolean only; nothing about the credentials.
 */
export const fetchSmsDeliveryMode = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ dryRun: boolean }> => {
    const { smsProviderStatus } = await import('@/lib/sms')
    return { dryRun: smsProviderStatus().dryRun }
  },
)

export const sessionQueryOptions = {
  queryKey: ['session'] as const,
  queryFn: () => fetchSession(),
  staleTime: 60_000,
}
