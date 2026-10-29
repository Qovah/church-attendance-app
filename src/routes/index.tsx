import { createFileRoute, redirect } from '@tanstack/react-router'
import { fetchSession } from '@/lib/server/session'

/** There is no public landing page — go straight to work, or to sign in. */
export const Route = createFileRoute('/')({
  beforeLoad: async () => {
    const session = await fetchSession()
    throw redirect({ to: session.user ? '/dashboard' : '/login' })
  },
})
