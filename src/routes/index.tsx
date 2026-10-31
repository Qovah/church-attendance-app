import { Link, createFileRoute, redirect, useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { AuthLayout } from '@/components/auth-layout'
import { Button } from '@/components/ui/button'
import { authClient } from '@/lib/auth-client'
import { allowedPages } from '@/lib/navigation'
import { sessionQueryOptions } from '@/lib/queries/session'

/** Home is the first available page, rather than a dashboard every role needs. */
export const Route = createFileRoute('/')({
  beforeLoad: async ({ context }) => {
    const session = await context.queryClient.ensureQueryData(sessionQueryOptions)
    if (!session.user) throw redirect({ to: '/login' })
    if (session.user.mustChangePassword) throw redirect({ to: '/change-password' })
    const firstPage = allowedPages(session.permissions)[0]
    if (firstPage) throw redirect({ to: firstPage.to })
  },
  component: NoAccess,
})

function NoAccess() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState(false)

  return (
    <AuthLayout>
      <h2 className="font-display text-3xl font-light">Your account is ready</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        You have signed in, but no pages have been assigned to you yet. Ask a church administrator
        to update your permissions.
      </p>
      <Button
        className="mt-8 h-14 w-full text-base"
        disabled={pending}
        onClick={async () => {
          setPending(true)
          try {
            await authClient.signOut()
            queryClient.clear()
            await router.invalidate()
            await router.navigate({ to: '/login', replace: true })
          } finally {
            setPending(false)
          }
        }}
      >
        {pending ? 'Signing out…' : 'Sign out'}
      </Button>
      <Link to="/change-password" className="mt-6 block text-center text-sm text-muted-foreground">
        Change your password
      </Link>
    </AuthLayout>
  )
}
