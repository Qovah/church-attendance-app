import { createFileRoute } from '@tanstack/react-router'
import { auth } from '@/lib/auth'

/** Catch-all handing every Better Auth endpoint to its own handler. */
export const Route = createFileRoute('/api/auth/$')({
  server: {
    handlers: {
      GET: ({ request }) => auth.handler(request),
      POST: ({ request }) => auth.handler(request),
    },
  },
})
