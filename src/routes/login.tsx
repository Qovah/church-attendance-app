// oxlint-disable jsx-a11y/no-autofocus -- This screen exists to do exactly one
// thing: take a phone number. Focusing that single field is what makes it
// usable one-handed, and a screen-reader user lands on the labelled input.
import { createFileRoute, redirect, useRouter } from '@tanstack/react-router'
import { useMutation } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { authClient } from '@/lib/auth-client'
import { formatPhoneForDisplay, toE164 } from '@/lib/phone'
import { fetchSession, fetchSmsDeliveryMode } from '@/lib/server/session'

export const Route = createFileRoute('/login')({
  beforeLoad: async () => {
    const session = await fetchSession()
    if (session.user) throw redirect({ to: '/dashboard' })
  },
  loader: () => fetchSmsDeliveryMode(),
  component: LoginPage,
})

type Step = { name: 'phone' } | { name: 'code'; phoneE164: string }

/**
 * Better Auth's own messages ("OTP not found", "Invalid phone number") are
 * accurate and useless to a church secretary. Each of these says what to do
 * next instead, because every one of them is recoverable.
 */
const AUTH_MESSAGES: Record<string, string> = {
  INVALID_PHONE_NUMBER:
    "We don't recognise that number. Check the digits, or ask the church office to add you.",
  OTP_NOT_FOUND: "That code has already been used or has expired. Tap 'Resend code'.",
  OTP_EXPIRED: "Codes last 5 minutes and that one has run out. Tap 'Resend code'.",
  INVALID_OTP: "That code isn't right. Check the last message you received.",
  TOO_MANY_ATTEMPTS: 'Too many tries. Request a new code and enter it carefully.',
}

function authMessage(error: { code?: string; message?: string }, fallback: string): string {
  return (error.code ? AUTH_MESSAGES[error.code] : undefined) ?? error.message ?? fallback
}

function LoginPage() {
  const router = useRouter()
  const { dryRun } = Route.useLoaderData()
  const [step, setStep] = useState<Step>({ name: 'phone' })
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const codeRef = useRef<HTMLInputElement>(null)

  const sendOtp = useMutation({
    mutationFn: async (raw: string) => {
      const e164 = toE164(raw)
      if (!e164) throw new Error('That does not look like a Ghana phone number.')
      const { error } = await authClient.phoneNumber.sendOtp({ phoneNumber: e164 })
      if (error) throw new Error(authMessage(error, 'Could not send the code.'))
      return e164
    },
    onSuccess: (e164) => {
      setStep({ name: 'code', phoneE164: e164 })
      toast.success('Code sent', {
        description: dryRun
          ? 'Test mode — the code is in the dev server terminal, not an SMS.'
          : `We texted ${formatPhoneForDisplay(e164)}.`,
      })
      setTimeout(() => codeRef.current?.focus(), 80)
    },
    onError: (error: Error) => toast.error(error.message),
  })

  const verify = useMutation({
    mutationFn: async ({ phoneE164, otp }: { phoneE164: string; otp: string }) => {
      const { error } = await authClient.phoneNumber.verify({ phoneNumber: phoneE164, code: otp })
      if (error) throw new Error(authMessage(error, 'That code was not right.'))
    },
    onSuccess: async () => {
      await router.invalidate()
      router.navigate({ to: '/dashboard' })
    },
    onError: (error: Error) => {
      setCode('')
      // No description — AUTH_MESSAGES already carries the next action.
      toast.error(error.message)
    },
  })

  const busy = sendOtp.isPending || verify.isPending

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
          <p className="font-sans text-xs tracking-[0.3em] text-sidebar-foreground/55 uppercase">
            Glory Hope Life Center
          </p>
        </div>

        <div className="relative max-w-md">
          <h1 className="font-display text-6xl leading-[0.95] font-light text-sidebar-foreground">
            Every name,
            <br />
            <span className="text-accent italic">accounted for.</span>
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
            <p className="font-sans text-[11px] tracking-[0.28em] text-muted-foreground uppercase">
              Glory Hope Life Center
            </p>
            <h1 className="mt-3 font-display text-4xl font-light">Attendance</h1>
          </div>

          <div className="mt-10 lg:mt-0">
            {step.name === 'phone' ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  sendOtp.mutate(phone)
                }}
                className="space-y-6"
              >
                <header>
                  <h2 className="font-display text-3xl font-light">Sign in</h2>
                  <p className="mt-2 text-sm text-muted-foreground">
                    Enter your phone number and we&rsquo;ll text you a code. No password to
                    remember.
                  </p>
                </header>

                <div className="space-y-2">
                  <Label htmlFor="phone" className="text-sm font-medium">
                    Phone number
                  </Label>
                  <Input
                    id="phone"
                    name="phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    autoFocus
                    required
                    placeholder="024 123 4567"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="h-14 text-lg tracking-wide"
                  />
                </div>

                <Button type="submit" disabled={busy} className="h-14 w-full text-base">
                  {sendOtp.isPending ? 'Sending…' : 'Send my code'}
                </Button>
              </form>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  verify.mutate({ phoneE164: step.phoneE164, otp: code })
                }}
                className="space-y-6"
              >
                <header>
                  <h2 className="font-display text-3xl font-light">Enter your code</h2>
                  <p className="mt-2 text-sm text-muted-foreground">
                    We sent 6 digits to{' '}
                    <span className="font-medium text-foreground">
                      {formatPhoneForDisplay(step.phoneE164)}
                    </span>
                    .
                  </p>
                </header>

                {/*
                 * Without this, dry-run mode is indistinguishable from a
                 * broken login: the form says the code was sent and no SMS
                 * ever arrives. Shown only when the server reports dry run.
                 */}
                {dryRun ? (
                  <p className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2.5 text-xs leading-relaxed text-accent-foreground">
                    <span className="font-semibold">Test mode.</span> No SMS was sent — the code is
                    printed in the terminal running <code className="font-mono">pnpm dev</code>. Set{' '}
                    <code className="font-mono">SMS_DRY_RUN=false</code> once SimplySend is
                    configured.
                  </p>
                ) : null}

                <div className="space-y-2">
                  <Label htmlFor="code" className="text-sm font-medium">
                    6-digit code
                  </Label>
                  <Input
                    id="code"
                    ref={codeRef}
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                    required
                    placeholder="------"
                    value={code}
                    onChange={(e) => {
                      const next = e.target.value.replace(/\D/g, '').slice(0, 6)
                      setCode(next)
                      // Submit as soon as it's complete — no extra tap needed.
                      if (next.length === 6 && !verify.isPending) {
                        verify.mutate({ phoneE164: step.phoneE164, otp: next })
                      }
                    }}
                    className="h-16 text-center font-display text-3xl tracking-[0.5em]"
                  />
                </div>

                <Button
                  type="submit"
                  disabled={busy || code.length < 6}
                  className="h-14 w-full text-base"
                >
                  {verify.isPending ? 'Checking…' : 'Sign in'}
                </Button>

                <div className="flex items-center justify-between text-sm">
                  <button
                    type="button"
                    onClick={() => {
                      setCode('')
                      setStep({ name: 'phone' })
                    }}
                    className="text-muted-foreground underline-offset-4 hover:underline"
                  >
                    Use a different number
                  </button>
                  <button
                    type="button"
                    disabled={sendOtp.isPending}
                    onClick={() => sendOtp.mutate(step.phoneE164)}
                    className="font-medium text-primary underline-offset-4 hover:underline disabled:opacity-50"
                  >
                    Resend code
                  </button>
                </div>
              </form>
            )}
          </div>

          <p className="mt-10 text-xs leading-relaxed text-muted-foreground">
            Accounts are created by a church administrator. If your number isn&rsquo;t recognised,
            ask the church office to add you.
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
