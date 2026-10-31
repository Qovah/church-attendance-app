/**
 * Change your own password.
 *
 * Serves two audiences with one screen: somebody who simply wants a new
 * password, and somebody who has just been handed a temporary one by an
 * administrator and cannot go anywhere else until they replace it. The second
 * case is the reason the copy changes rather than the layout — being bounced
 * here is already disorienting enough without the screen looking unfamiliar
 * when you come back to it voluntarily.
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, redirect, useRouter } from '@tanstack/react-router'
import { toast } from 'sonner'
import { AuthLayout } from '@/components/auth-layout'
import { sessionQueryOptions } from '@/lib/queries/session'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { changeOwnPassword } from '@/lib/server/users'

/** Mirrors `minPasswordLength` in auth.ts; the server rejects anything shorter. */
const MIN_LENGTH = 10

export const Route = createFileRoute('/change-password')({
  beforeLoad: async ({ context }) => {
    const session = await context.queryClient.ensureQueryData(sessionQueryOptions)
    if (!session.user) throw redirect({ to: '/login' })
    return { session }
  },
  component: ChangePasswordPage,
})

function ChangePasswordPage() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const { session } = Route.useRouteContext()
  const forced = session.user?.mustChangePassword ?? false

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')

  const change = useMutation({
    mutationFn: () => changeOwnPassword({ data: { currentPassword, newPassword } }),
    onSuccess: async () => {
      toast.success('Password changed.')
      /*
       * Route guards read this query without an active observer. Invalidation
       * can skip it, especially when its data was hydrated from the server.
       * Explicitly fetch fresh session data before any navigation reads the
       * cached mustChangePassword flag again.
       */
      await queryClient.cancelQueries({ queryKey: sessionQueryOptions.queryKey })
      await queryClient.fetchQuery({ ...sessionQueryOptions, staleTime: 0 })
      await router.invalidate()
      await router.navigate({ to: '/', replace: true })
    },
    onError: (error: Error) => toast.error(error.message),
  })

  const mismatch = confirmPassword.length > 0 && newPassword !== confirmPassword
  const ready =
    currentPassword.length > 0 &&
    newPassword.length >= MIN_LENGTH &&
    newPassword === confirmPassword

  return (
    <AuthLayout>
      <header>
        <h2 className="font-display text-3xl font-light">
          {forced ? 'Choose your password' : 'Change your password'}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {forced
            ? 'Your current password was set by an administrator, so somebody else knows it. Pick one only you know to carry on.'
            : 'You will stay signed in on this device.'}
        </p>
      </header>

      <form
        className="mt-8 space-y-5"
        onSubmit={(e) => {
          e.preventDefault()
          change.mutate()
        }}
      >
        <div className="space-y-2">
          <Label htmlFor="current">
            {forced ? 'The password you were given' : 'Current password'}
          </Label>
          <Input
            id="current"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="h-14 text-base"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="next">New password</Label>
          <Input
            id="next"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="h-14 text-base"
          />
          <p className="text-xs text-muted-foreground">
            At least {MIN_LENGTH} characters. A short phrase you will remember beats a clever word
            you will not.
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="confirm">Repeat new password</Label>
          <Input
            id="confirm"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            aria-invalid={mismatch}
            className="h-14 text-base"
          />
          {/*
           * Checked here as well as on submit: discovering a typo after the
           * form clears means retyping all three fields, and this is the one
           * mistake somebody can make that the server cannot catch for them.
           */}
          {mismatch ? <p className="text-xs text-destructive">Those two do not match.</p> : null}
        </div>

        <Button
          type="submit"
          disabled={!ready || change.isPending}
          className="h-14 w-full text-base"
        >
          {change.isPending ? 'Saving…' : 'Save new password'}
        </Button>
      </form>
      {!forced ? (
        <Link
          to="/"
          className="mt-6 block text-center text-sm text-muted-foreground hover:text-foreground"
        >
          Back to home
        </Link>
      ) : null}
    </AuthLayout>
  )
}
