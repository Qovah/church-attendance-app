// oxlint-disable jsx-a11y/no-autofocus -- This screen exists to do one thing:
// sign somebody in. Focusing the first field is what makes it usable
// one-handed, and a screen-reader user lands on a labelled input.
import { createFileRoute, redirect, useRouter } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { Logo } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { authClient } from '@/lib/auth-client'
import { toE164 } from '@/lib/phone'
import { fetchSession } from '@/lib/server/session'

export const Route = createFileRoute('/login')({
  beforeLoad: async () => {
    const session = await fetchSession()
    if (session.user) throw redirect({ to: '/dashboard' })
  },
  component: LoginPage,
})

/**
 * Better Auth's own messages ("Invalid phone number", "User not found") are
 * accurate and useless to a church secretary. Each of these says what to do
 * next instead.
 *
 * Note they are all deliberately vague about *which* half was wrong. Telling
 * someone "that number exists but the password is wrong" hands an attacker a
 * way to enumerate staff accounts, and tells the honest user nothing they can
 * act on that "check both" doesn't.
 */
const AUTH_MESSAGES: Record<string, string> = {
  INVALID_PHONE_NUMBER_OR_PASSWORD: 'That phone number and password do not match. Check both.',
  INVALID_EMAIL_OR_PASSWORD: 'That email and password do not match. Check both.',
  INVALID_PHONE_NUMBER:
    "We don't recognise that number. Check the digits, or ask the church office to add you.",
  USER_NOT_FOUND: "We don't recognise that. Check it, or ask the church office to add you.",
}

function authMessage(error: { code?: string; message?: string }, fallback: string): string {
  return (error.code ? AUTH_MESSAGES[error.code] : undefined) ?? error.message ?? fallback
}

function LoginPage() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')

  const signIn = useMutation({
    mutationFn: async () => {
      const entry = identifier.trim()
      if (!entry) throw new Error('Enter your phone number or email.')

      /*
       * One field, two credentials. Staff think of themselves as having "a
       * login", not "a phone login or an email login", and most of them have
       * no real email at all — their address is a synthesised `.invalid` one
       * they have never seen. Asking them to pick a method first would be
       * asking a question they cannot answer.
       *
       * An "@" is the only thing that can disambiguate: a Ghana number never
       * contains one, and an email always does.
       */
      const asPhone = entry.includes('@') ? null : toE164(entry)
      if (!asPhone && !entry.includes('@')) {
        throw new Error('That does not look like a Ghana phone number or an email address.')
      }

      const { error } = asPhone
        ? await authClient.signIn.phoneNumber({ phoneNumber: asPhone, password })
        : await authClient.signIn.email({ email: entry.toLowerCase(), password })

      if (error) throw new Error(authMessage(error, 'Could not sign you in.'))
    },
    onSuccess: async () => {
      /*
       * Drop whatever the last session left behind before any loader runs.
       * The session query is cached for 60s, so without this the app shell
       * greets the new arrival with the previous user's name, menu and
       * permissions until that window expires — and then fails on whichever
       * page they are already looking at.
       */
      queryClient.clear()
      await router.invalidate()
      /*
       * Always to the dashboard. The forced password change is enforced by the
       * app shell, not decided here, so there is exactly one place that knows
       * the rule and no way for this screen to skip it.
       */
      router.navigate({ to: '/dashboard' })
    },
    onError: (error: Error) => toast.error(error.message),
  })

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      {/* Brand panel — hidden on phones, where it would only push the form down. */}
      <aside className="relative hidden overflow-hidden bg-sidebar px-12 py-16 lg:flex lg:flex-col lg:justify-between">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'radial-gradient(circle at 18% 22%, white 0.9px, transparent 1px), radial-gradient(circle at 72% 68%, white 0.7px, transparent 1px)',
            backgroundSize: '26px 26px, 34px 34px',
          }}
        />
        <div className="relative">
          <Logo on="dark" className="h-24 w-auto -translate-x-3" />
        </div>

        <div className="relative max-w-md">
          <h1 className="font-display text-6xl leading-[0.95] font-light text-sidebar-foreground">
            Every name,
            <br />
            <span className="text-sidebar-primary italic">accounted for.</span>
          </h1>
          <p className="mt-6 text-[15px] leading-relaxed text-sidebar-foreground/70">
            Attendance, absentees and follow-up for the whole congregation — taken in a few taps on
            a Sunday morning.
          </p>
        </div>

        <div className="relative flex items-end gap-10 border-t border-sidebar-border pt-6">
          <Figure value="1,003" label="members on roll" />
          <Figure value="4" label="services tracked" />
        </div>
      </aside>

      <main className="flex items-center justify-center px-6 py-14 sm:px-10">
        <div className="w-full max-w-sm">
          <div className="lg:hidden">
            <Logo className="h-28 w-auto -translate-x-2" />
            <h1 className="mt-2 font-display text-4xl font-light">Attendance</h1>
          </div>

          <div className="mt-10 lg:mt-0">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                signIn.mutate()
              }}
              className="space-y-6"
            >
              <header>
                <h2 className="font-display text-3xl font-light">Sign in</h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  Use your phone number or email, and your password.
                </p>
              </header>

              <div className="space-y-2">
                <Label htmlFor="identifier" className="text-sm font-medium">
                  Phone number or email
                </Label>
                <Input
                  id="identifier"
                  name="identifier"
                  autoFocus
                  autoComplete="username"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="024 123 4567"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="h-14 text-base"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="password" className="text-sm font-medium">
                  Password
                </Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="h-14 text-base"
                />
              </div>

              <Button type="submit" disabled={signIn.isPending} className="h-14 w-full text-base">
                {signIn.isPending ? 'Signing in…' : 'Sign in'}
              </Button>
            </form>
          </div>

          {/*
           * There is no self-service reset: recovery used to be an SMS code,
           * and now it is a person. Saying so plainly is the whole help text,
           * because a "Forgot password?" link that leads nowhere is worse than
           * none at all.
           */}
          <p className="mt-10 text-xs leading-relaxed text-muted-foreground">
            Accounts are created by a church administrator. If you have forgotten your password or
            cannot get in, ask the church office to reset it for you.
          </p>
        </div>
      </main>
    </div>
  )
}

function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <div className="font-display text-3xl font-light text-sidebar-foreground">{value}</div>
      <div className="mt-1 text-[11px] tracking-wider text-sidebar-foreground/55 uppercase">
        {label}
      </div>
    </div>
  )
}
