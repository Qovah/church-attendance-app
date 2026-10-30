// oxlint-disable jsx-a11y/no-autofocus -- Focusing the first field of a dialog
// the user deliberately opened is expected behaviour, and keeps "Add a person"
// to a single tap before typing.
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Send, ShieldCheck, UserPlus } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  DELIVERY_CHANNELS,
  DELIVERY_DESCRIPTIONS,
  DELIVERY_LABELS,
  type DeliveryChannel,
} from '@/lib/delivery'
import { ROLE_DESCRIPTIONS, ROLE_LABELS, ROLES, type Role } from '@/lib/permissions'
import { formatPhoneForDisplay } from '@/lib/phone'
import { MIN_PASSWORD_LENGTH } from '@/lib/passwords'
import { deliverySettingQueryOptions, usersQueryOptions } from '@/lib/queries/users'
import {
  createUser,
  resetUserPassword,
  setDeliverySetting,
  setUserBanned,
  setUserRole,
} from '@/lib/server/users'
import { sessionQueryOptions } from '@/lib/queries/session'

export const Route = createFileRoute('/_app/users')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.query(usersQueryOptions),
      context.queryClient.query(deliverySettingQueryOptions),
    ]),
  component: UsersPage,
})

function UsersPage() {
  const { data: users } = useSuspenseQuery(usersQueryOptions)
  const { data: session } = useSuspenseQuery(sessionQueryOptions)
  const queryClient = useQueryClient()

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['users'] })
  }

  const roleMutation = useMutation({
    mutationFn: (input: { userId: string; role: Role }) => setUserRole({ data: input }),
    onSuccess: async () => {
      toast.success('Role updated')
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const banMutation = useMutation({
    mutationFn: (input: { userId: string; banned: boolean }) => setUserBanned({ data: input }),
    onSuccess: async (_r, input) => {
      toast.success(input.banned ? 'Account deactivated' : 'Account restored', {
        description: input.banned ? 'They have been signed out everywhere.' : undefined,
      })
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="mx-auto max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[11px] tracking-[0.24em] text-muted-foreground uppercase">Access</p>
          <h1 className="mt-2 font-display text-4xl font-light">Who can use this</h1>
          <p className="mt-3 max-w-lg text-sm leading-relaxed text-muted-foreground">
            People sign in with their phone number or email and a password. You set the first one
            and they must replace it immediately. Nobody can create their own account.
          </p>
        </div>
        <NewUserDialog onCreated={refresh} />
      </header>

      <ul className="mt-9 space-y-3">
        {users.map((u) => {
          const isSelf = u.id === session.user?.id
          return (
            <li
              key={u.id}
              className={`flex flex-col gap-4 rounded-xl border bg-card p-5 sm:flex-row sm:items-center ${
                u.banned ? 'border-border opacity-60' : 'border-border'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{u.name}</span>
                  {isSelf ? (
                    <Badge variant="secondary" className="text-[10px]">
                      You
                    </Badge>
                  ) : null}
                  {u.banned ? (
                    <Badge variant="outline" className="text-[10px]">
                      Deactivated
                    </Badge>
                  ) : null}
                  {/*
                   * Driven by `mustChangePassword`, not `phoneNumberVerified`:
                   * the number is vouched for at creation now, so that flag no
                   * longer tells you anything about whether they have been in.
                   * This one says something actionable — the password you read
                   * out is still live, and still known to whoever set it.
                   */}
                  {u.mustChangePassword && !u.banned ? (
                    <Badge variant="outline" className="text-[10px]">
                      Temporary password
                    </Badge>
                  ) : null}
                </div>
                <p className="mt-1 text-sm text-muted-foreground tabular-nums">
                  {formatPhoneForDisplay(u.phoneNumber) || 'No phone number'}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <Select
                  value={u.role}
                  disabled={roleMutation.isPending}
                  onValueChange={(role) =>
                    roleMutation.mutate({ userId: u.id, role: role as Role })
                  }
                >
                  <SelectTrigger className="w-[13.5rem]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ROLES.map((role) => (
                      <SelectItem key={role} value={role}>
                        {ROLE_LABELS[role]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <ResetPasswordDialog userId={u.id} name={u.name} onDone={refresh} />

                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isSelf || banMutation.isPending}
                  onClick={() => banMutation.mutate({ userId: u.id, banned: !u.banned })}
                >
                  {u.banned ? 'Restore' : 'Deactivate'}
                </Button>
              </div>
            </li>
          )
        })}
      </ul>

      <DeliverySetting />

      <section className="mt-12 rounded-xl border border-border bg-secondary/40 p-6">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
          <div>
            <h2 className="text-sm font-medium">What each role can do</h2>
            <dl className="mt-4 space-y-3">
              {ROLES.map((role) => (
                <div key={role} className="sm:flex sm:gap-4">
                  <dt className="w-44 shrink-0 text-sm font-medium">{ROLE_LABELS[role]}</dt>
                  <dd className="text-sm leading-relaxed text-muted-foreground">
                    {ROLE_DESCRIPTIONS[role]}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>
    </div>
  )
}

/**
 * The default channel for a new account's first password.
 *
 * It lives here, next to account creation, rather than on a settings screen of
 * its own: this is the only place in the app that issues a credential, and a
 * setting a page away from the thing it governs is a setting nobody finds.
 * Changing it is audited, because it decides where a password is sent.
 *
 * Each option says whether its channel is actually configured. A default of
 * "email" while email is unconfigured is not an error — every grant simply
 * falls back to showing the password on screen — but it has to be visible,
 * otherwise it reads as a silent failure.
 */
function DeliverySetting() {
  const { data } = useSuspenseQuery(deliverySettingQueryOptions)
  const queryClient = useQueryClient()

  const save = useMutation({
    mutationFn: (channel: DeliveryChannel) => setDeliverySetting({ data: { channel } }),
    onSuccess: async (result) => {
      toast.success(
        `New passwords will be sent by ${DELIVERY_LABELS[result.channel].toLowerCase()}`,
      )
      await queryClient.invalidateQueries({ queryKey: ['delivery-setting'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <section className="mt-12 rounded-xl border border-border bg-card p-6">
      <div className="flex items-start gap-3">
        <Send className="mt-0.5 size-5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-medium">How new passwords are sent</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            The default when you give a member access. You can still choose a different one for an
            individual person at the time.
          </p>

          <div className="mt-4 space-y-2">
            {DELIVERY_CHANNELS.map((channel) => {
              const unconfigured =
                (channel === 'sms' && !data.smsConfigured) ||
                (channel === 'email' && !data.emailConfigured)
              const reason = channel === 'sms' ? data.smsReason : data.emailReason
              return (
                <label
                  key={channel}
                  className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm has-checked:border-primary has-checked:bg-primary/5"
                >
                  <input
                    type="radio"
                    name="password-delivery"
                    className="mt-0.5"
                    checked={data.channel === channel}
                    disabled={save.isPending}
                    onChange={() => save.mutate(channel)}
                  />
                  <span className="min-w-0">
                    <span className="font-medium">{DELIVERY_LABELS[channel]}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {DELIVERY_DESCRIPTIONS[channel]}
                    </span>
                    {unconfigured ? (
                      <span className="mt-1 block text-xs text-destructive">
                        Not available yet{reason ? ` — ${reason}` : ''}. Passwords will be shown on
                        screen until it is.
                      </span>
                    ) : null}
                  </span>
                </label>
              )
            })}
          </div>
        </div>
      </div>
    </section>
  )
}

function NewUserDialog({ onCreated }: { onCreated: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [role, setRole] = useState<Role>('group_leader')
  const [password, setPassword] = useState('')

  const create = useMutation({
    mutationFn: () => createUser({ data: { name, phone, role, password } }),
    onSuccess: async (user) => {
      toast.success(`${user.name} can now sign in`, {
        description: `Give them ${formatPhoneForDisplay(user.phoneE164)} and the password you just set. They must change it when they first sign in.`,
      })
      setOpen(false)
      setName('')
      setPhone('')
      setRole('group_leader')
      setPassword('')
      await onCreated()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="h-11">
          <UserPlus className="size-4" />
          Add a person
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            create.mutate()
          }}
        >
          <DialogHeader>
            <DialogTitle className="font-display text-2xl font-light">Add a person</DialogTitle>
            <DialogDescription>
              They will sign in with this phone number and the password you set below. Make sure the
              number is the one they actually use.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-6 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="new-name">Full name</Label>
              <Input
                id="new-name"
                required
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Grace Tetteh"
                className="h-12"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="new-phone">Phone number</Label>
              <Input
                id="new-phone"
                required
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="024 123 4567"
                className="h-12 tabular-nums"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="new-role">Role</Label>
              <Select value={role} onValueChange={(v) => setRole(v as Role)}>
                <SelectTrigger id="new-role" className="h-12 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {ROLE_DESCRIPTIONS[role]}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="new-password">Temporary password</Label>
              <Input
                id="new-password"
                required
                /*
                 * Deliberately not type="password". You are about to read this
                 * aloud or type it into WhatsApp, so hiding it from the person
                 * choosing it only invites a typo that locks somebody out —
                 * and it is a throwaway credential by design.
                 */
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="at least 10 characters"
                className="h-12"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                Read this out to them. They will have to choose their own password the first time
                they sign in, so it stops working straight away.
              </p>
            </div>
          </div>

          <DialogFooter className="mt-7">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? 'Adding…' : 'Add person'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Reset somebody's password.
 *
 * Kept as a per-person dialog rather than a row of buttons because this is a
 * destructive act dressed as a convenience: it signs the person out
 * everywhere, immediately. Naming them in the dialog is the confirmation step
 * — a generic "Are you sure?" on a list of similar rows is how the wrong
 * person gets reset on a busy Sunday.
 */
function ResetPasswordDialog({
  userId,
  name,
  onDone,
}: {
  userId: string
  name: string
  onDone: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')

  const reset = useMutation({
    mutationFn: () => resetUserPassword({ data: { userId, password } }),
    onSuccess: async (result) => {
      toast.success(`Password reset for ${result.name}`, {
        description: 'Read it out to them. They must choose their own when they sign in.',
      })
      setOpen(false)
      setPassword('')
      await onDone()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          Reset password
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            reset.mutate()
          }}
        >
          <DialogHeader>
            <DialogTitle className="font-display text-2xl font-light">
              Reset {name}&rsquo;s password
            </DialogTitle>
            <DialogDescription>
              This signs {name} out on every device straight away, and they will have to choose a
              new password the next time they sign in.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-6 space-y-2">
            <Label htmlFor={`reset-${userId}`}>New temporary password</Label>
            <Input
              id={`reset-${userId}`}
              required
              autoFocus
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={`at least ${MIN_PASSWORD_LENGTH} characters`}
              className="h-12"
            />
          </div>

          <DialogFooter className="mt-7">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={reset.isPending}>
              {reset.isPending ? 'Resetting…' : 'Reset password'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
