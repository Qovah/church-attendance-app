// oxlint-disable jsx-a11y/no-autofocus -- Focusing the first field of a dialog
// the user deliberately opened is expected behaviour, and keeps "Add a person"
// to a single tap before typing.
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { RefreshCw, Send, ShieldCheck, UserPlus } from 'lucide-react'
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
  DELIVERY_CHANNELS,
  DELIVERY_DESCRIPTIONS,
  DELIVERY_LABELS,
  type DeliveryChannel,
} from '@/lib/delivery'
import { formatPhoneForDisplay } from '@/lib/phone'
import { MIN_PASSWORD_LENGTH } from '@/lib/passwords'
import { MemberCombobox } from '@/components/member-combobox'
import { generateTemporaryPassword } from '@/lib/passwords'
import { rolesQueryOptions } from '@/lib/queries/roles'
import {
  deliverySettingQueryOptions,
  grantableMembersQueryOptions,
  usersQueryOptions,
} from '@/lib/queries/users'
import {
  createUser,
  grantMemberAccess,
  resetUserPassword,
  setDeliverySetting,
  setUserBanned,
  setUserRoles,
} from '@/lib/server/users'
import { sessionQueryOptions } from '@/lib/queries/session'

export const Route = createFileRoute('/_app/users')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.query(usersQueryOptions),
      context.queryClient.query(rolesQueryOptions),
      context.queryClient.query(deliverySettingQueryOptions),
    ]),
  component: UsersPage,
})

function UsersPage() {
  const { data: users } = useSuspenseQuery(usersQueryOptions)
  const { data: roles } = useSuspenseQuery(rolesQueryOptions)
  const { data: session } = useSuspenseQuery(sessionQueryOptions)
  const queryClient = useQueryClient()

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['users'] })
  }

  const roleMutation = useMutation({
    mutationFn: (input: { userId: string; roleIds: string[] }) => setUserRoles({ data: input }),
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
          {/* The top bar already names the page on a phone. */}
          <p className="hidden text-[11px] tracking-[0.24em] text-muted-foreground uppercase lg:block">
            Access
          </p>
          <h1 className="mt-2 hidden font-display text-4xl font-light lg:block">
            Who can use this
          </h1>
          <p className="max-w-lg text-sm leading-relaxed text-muted-foreground lg:mt-3">
            People sign in with their phone number or email and a password. You set the first one
            and they must replace it immediately. Nobody can create their own account.
          </p>
        </div>
        <NewUserDialog onCreated={refresh} roles={roles} />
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

              {/*
               * Wraps on a phone. Three controls side by side, one of them a
               * role list wide enough to read, is wider than a 390px screen —
               * which pushed the whole card off the right edge rather than
               * clipping, because a flex row does not wrap unless told to.
               */}
              <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:flex-nowrap">
                {/*
                 * A menu of checkboxes rather than a single select, because a
                 * login can hold several roles and their permissions combine.
                 * The whole set is sent on every change, so two people
                 * editing at once cannot interleave into a third state.
                 */}
                <RolePicker
                  held={u.roles.map((r) => r.id)}
                  roles={roles}
                  pending={roleMutation.isPending}
                  onChange={(roleIds) => roleMutation.mutate({ userId: u.id, roleIds })}
                />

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

      {/*
       * What each role can do is no longer a fixed list that can be printed
       * here — it is editable data. A link to where it is edited is honest;
       * a copy of it would go stale the first time somebody changed a role.
       */}
      <section className="mt-12 rounded-xl border border-border bg-secondary/40 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
            <div>
              <h2 className="text-sm font-medium">Roles decide what people can do</h2>
              <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
                {roles.length} {roles.length === 1 ? 'role exists' : 'roles exist'}. Someone can
                hold more than one, and their permissions add up.
              </p>
            </div>
          </div>
          <Button asChild variant="outline">
            <Link to="/roles">Manage roles</Link>
          </Button>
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

/**
 * Add a person, two ways.
 *
 * Almost everybody who needs a login is already a member — a cell leader, the
 * secretary — so searching the roll is the common path and comes first.
 * Typing a name and number by hand creates a member record that duplicates
 * one already on the roll, which is how the duplicate queue fills up.
 *
 * The two tabs are genuinely different operations, not one form with a
 * toggle: the member path links the login to the existing record and lets the
 * app deliver the password the way the church configured, while the manual
 * path creates a standalone account whose password is read out on the spot.
 */
function NewUserDialog({
  onCreated,
  roles,
}: {
  onCreated: () => Promise<void>
  roles: { id: string; name: string; description: string | null }[]
}) {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'member' | 'manual'>('member')
  const [memberId, setMemberId] = useState<string | null>(null)
  const [granted, setGranted] = useState<{ name: string; password: string | null } | null>(null)
  /* Null means "use the saved default", which is the normal case. */
  const [channel, setChannel] = useState<DeliveryChannel | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [roleIds, setRoleIds] = useState<string[]>([])
  const [password, setPassword] = useState('')

  const { data: delivery } = useQuery(deliverySettingQueryOptions)
  const deliveryDefault = delivery?.channel ?? null

  const { data: grantable } = useQuery({
    ...grantableMembersQueryOptions,
    /* Only fetched once the dialog is open: ~900 rows nobody has asked for. */
    enabled: open,
  })

  const chosen = grantable?.find((m) => m.id === memberId)

  const grant = useMutation({
    mutationFn: () =>
      grantMemberAccess({ data: { memberId: memberId as string, roleIds, channel } }),
    onSuccess: async (result) => {
      setGranted({ name: result.name, password: result.password })
      setMemberId(null)
      setRoleIds([])
      setChannel(null)
      await onCreated()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const create = useMutation({
    mutationFn: () => createUser({ data: { name, phone, roleIds, password } }),
    onSuccess: async (user) => {
      toast.success(`${user.name} can now sign in`, {
        description: `Give them ${formatPhoneForDisplay(user.phoneE164)} and the password you just set. They must change it when they first sign in.`,
      })
      setOpen(false)
      setName('')
      setPhone('')
      setRoleIds([])
      setPassword('')
      await onCreated()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        /*
         * Closing clears the one-time password panel too. It is the only
         * place that password exists, so leaving it on screen for the next
         * person to open the dialog is a credential left lying about.
         */
        if (!next) {
          setGranted(null)
          setMemberId(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button className="h-11">
          <UserPlus className="size-4" />
          Add a person
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl font-light">Add a person</DialogTitle>
          <DialogDescription>
            {tab === 'member'
              ? 'Find them on the roll. Their login is linked to that record, so you are never typing a name the app already knows.'
              : 'For somebody who is not on the roll at all. This creates an account only — no member record.'}
          </DialogDescription>
        </DialogHeader>

        {/* Two operations, not one form with a switch. */}
        <div className="mt-4 flex gap-1 rounded-lg bg-muted p-1">
          {(['member', 'manual'] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                tab === key ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {key === 'member' ? 'From the roll' : 'Someone new'}
            </button>
          ))}
        </div>

        {granted ? (
          <div className="mt-4 space-y-3 rounded-xl border bg-card p-4">
            <p className="text-sm font-medium">{granted.name} can now sign in.</p>
            {granted.password ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Read this out now — it is not saved anywhere and cannot be shown again.
                </p>
                <p className="rounded-lg border bg-muted/50 px-4 py-3 text-center font-mono text-lg tracking-wide select-all">
                  {granted.password}
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Their password was sent to them. It is not shown here.
              </p>
            )}
            <Button variant="outline" className="w-full" onClick={() => setGranted(null)}>
              Add somebody else
            </Button>
          </div>
        ) : tab === 'member' ? (
          <div className="mt-5 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="grant-member">Who</Label>
              <MemberCombobox
                id="grant-member"
                value={memberId}
                onChange={setMemberId}
                options={(grantable ?? []).map((m) => ({
                  id: m.id,
                  name: m.name,
                  cellName: m.cellName,
                  membershipStage: m.membershipStage,
                  /*
                   * Passed here and not in the leader pickers: this is the
                   * flow that mails a first password to whoever is chosen, so
                   * picking the wrong duplicate has a credential consequence.
                   */
                  phoneDisplay: m.phoneDisplay,
                }))}
                emptyLabel="Search the roll…"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                Only members without a login are listed.
                {chosen && !chosen.hasPhone && !chosen.hasEmail
                  ? ' This one has no phone number and no email, so they have nothing to sign in with — add one to their record first.'
                  : ''}
              </p>
            </div>

            <RoleChecklist roles={roles} roleIds={roleIds} setRoleIds={setRoleIds} />

            {/*
             * The password itself is generated on the server and never typed
             * here — this is the only decision left: send it, or read it out.
             * "Show on screen" is not an edge case; with SMS in dry run and
             * nobody on the roll holding an email, it is today's normal path.
             */}
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Their first password</legend>
              <div className="space-y-1.5">
                <ChannelChoice
                  checked={channel === null}
                  onSelect={() => setChannel(null)}
                  label="However this screen is set"
                  description={
                    deliveryDefault
                      ? `Currently ${DELIVERY_LABELS[deliveryDefault].toLowerCase()}.`
                      : 'Uses the saved default.'
                  }
                />
                {DELIVERY_CHANNELS.map((c) => (
                  <ChannelChoice
                    key={c}
                    checked={channel === c}
                    onSelect={() => setChannel(c)}
                    label={DELIVERY_LABELS[c]}
                    description={DELIVERY_DESCRIPTIONS[c]}
                    warning={
                      (c === 'sms' && delivery && !delivery.smsConfigured) ||
                      (c === 'email' && delivery && !delivery.emailConfigured)
                        ? 'Not available yet, so the password will be shown to you here instead.'
                        : null
                    }
                  />
                ))}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                It is generated for them, and they must choose their own the first time they sign
                in.
              </p>
            </fieldset>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                disabled={
                  grant.isPending ||
                  !memberId ||
                  roleIds.length === 0 ||
                  Boolean(chosen && !chosen.hasPhone && !chosen.hasEmail)
                }
                onClick={() => grant.mutate()}
              >
                {grant.isPending ? 'Giving access…' : 'Give access'}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              create.mutate()
            }}
          >
            <div className="mt-5 space-y-5">
              <div className="space-y-2">
                <Label htmlFor="new-name">Full name</Label>
                <Input
                  id="new-name"
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Grace Tetteh"
                  className="h-11"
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
                  placeholder="024 123 4567 or +44…"
                  className="h-11 tabular-nums"
                />
              </div>

              <RoleChecklist roles={roles} roleIds={roleIds} setRoleIds={setRoleIds} />

              <div className="space-y-2">
                <Label htmlFor="new-password">Temporary password</Label>
                <div className="flex gap-2">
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
                    className="h-11 flex-1"
                  />
                  {/*
                   * One tap beats inventing one. An administrator making up
                   * passwords on the spot picks a weak one and then reuses it
                   * across people, which is the whole reason this button exists.
                   */}
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 shrink-0"
                    onClick={() => setPassword(generateTemporaryPassword())}
                  >
                    <RefreshCw className="size-4" />
                    Generate
                  </Button>
                </div>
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
        )}
      </DialogContent>
    </Dialog>
  )
}

/**
 * The roles to give somebody, as checkboxes.
 *
 * Shared by both tabs of the dialog because the question is identical whether
 * the person came off the roll or was typed in from scratch, and two copies of
 * it drifted apart the first time this screen changed.
 */
function RoleChecklist({
  roles,
  roleIds,
  setRoleIds,
}: {
  roles: { id: string; name: string; description: string | null }[]
  roleIds: string[]
  setRoleIds: React.Dispatch<React.SetStateAction<string[]>>
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Roles</legend>
      <div className="space-y-1.5">
        {roles.map((r) => (
          <label
            key={r.id}
            aria-label={r.name}
            className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm has-checked:border-primary has-checked:bg-primary/5"
          >
            <input
              type="checkbox"
              className="mt-1"
              checked={roleIds.includes(r.id)}
              onChange={(e) =>
                setRoleIds((prev) =>
                  e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id),
                )
              }
            />
            <span className="min-w-0">
              <span className="font-medium">{r.name}</span>
              {r.description ? (
                <span className="mt-0.5 block text-xs text-muted-foreground">{r.description}</span>
              ) : null}
            </span>
          </label>
        ))}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Permissions from every role they hold are combined. Without at least one, the account can
        sign in and do nothing.
      </p>
    </fieldset>
  )
}

/**
 * One way of getting the first password to the person.
 *
 * A radio rather than a select because there are four and each needs a line of
 * explanation — "Text message" and "Email" both silently fall back to the
 * other, and that is exactly the thing somebody needs told before they pick.
 */
function ChannelChoice({
  checked,
  onSelect,
  label,
  description,
  warning,
}: {
  checked: boolean
  onSelect: () => void
  label: string
  description: string
  warning?: string | null
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm has-checked:border-primary has-checked:bg-primary/5">
      <input
        type="radio"
        name="grant-delivery"
        className="mt-1"
        checked={checked}
        onChange={onSelect}
      />
      <span className="min-w-0">
        <span className="font-medium">{label}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
        {warning ? <span className="mt-1 block text-xs text-destructive">{warning}</span> : null}
      </span>
    </label>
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
              className="h-11"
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

/**
 * The per-login role control.
 *
 * A popover of checkboxes rather than a multi-select, because the roles list
 * is short, their names are long, and the thing somebody is doing here is
 * reading descriptions as much as picking. Sends the complete set on every
 * toggle — no apply button, because a half-applied role change is worse than
 * an immediate one.
 */
function RolePicker({
  held,
  roles,
  pending,
  onChange,
}: {
  held: string[]
  roles: { id: string; name: string; description: string | null }[]
  pending: boolean
  onChange: (roleIds: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const label =
    held.length === 0
      ? 'No roles'
      : roles
          .filter((r) => held.includes(r.id))
          .map((r) => r.name)
          .join(', ')

  return (
    <div className="relative w-full min-w-0 sm:w-auto">
      <Button
        variant="outline"
        className="w-full justify-start truncate sm:w-[13.5rem]"
        disabled={pending}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="truncate">{label}</span>
      </Button>

      {open ? (
        <>
          {/* Click-away, so the list closes the way every other menu does. */}
          <button
            type="button"
            aria-label="Close"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          {/* Never wider than the screen it opens on. */}
          <div className="absolute right-0 z-50 mt-1 w-[min(20rem,calc(100vw-2.5rem))] space-y-1 rounded-xl border bg-card p-2 shadow-lg">
            {roles.map((r) => (
              <label
                key={r.id}
                aria-label={r.name}
                className="flex cursor-pointer items-start gap-3 rounded-lg px-2 py-2 text-sm hover:bg-accent/10"
              >
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={held.includes(r.id)}
                  onChange={(e) =>
                    onChange(e.target.checked ? [...held, r.id] : held.filter((id) => id !== r.id))
                  }
                />
                <span className="min-w-0">
                  <span className="font-medium">{r.name}</span>
                  {r.description ? (
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {r.description}
                    </span>
                  ) : null}
                </span>
              </label>
            ))}
            {roles.length === 0 ? (
              <p className="px-2 py-3 text-sm text-muted-foreground">
                No roles exist yet. Create one on the Roles screen.
              </p>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  )
}
