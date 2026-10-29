// oxlint-disable jsx-a11y/no-autofocus -- Focusing the first field of a dialog
// the user deliberately opened is expected behaviour, and keeps "Add a person"
// to a single tap before typing.
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ShieldCheck, UserPlus } from 'lucide-react'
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
import { ROLE_DESCRIPTIONS, ROLE_LABELS, ROLES, type Role } from '@/lib/permissions'
import { formatPhoneForDisplay } from '@/lib/phone'
import { createUser, setUserBanned, setUserRole, usersQueryOptions } from '@/lib/server/users'
import { sessionQueryOptions } from '@/lib/server/session'

export const Route = createFileRoute('/_app/users')({
  loader: ({ context }) => context.queryClient.query(usersQueryOptions),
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
            People sign in with their phone number and a one-time code — no passwords. Nobody can
            create their own account.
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
                  {!u.phoneNumberVerified && !u.banned ? (
                    <Badge variant="outline" className="text-[10px]">
                      Not signed in yet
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

function NewUserDialog({ onCreated }: { onCreated: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [role, setRole] = useState<Role>('group_leader')

  const create = useMutation({
    mutationFn: () => createUser({ data: { name, phone, role } }),
    onSuccess: async (user) => {
      toast.success(`${user.name} can now sign in`, {
        description: `They use ${formatPhoneForDisplay(user.phoneE164)} and a one-time code.`,
      })
      setOpen(false)
      setName('')
      setPhone('')
      setRole('group_leader')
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
              They will sign in with this phone number. Make sure it is the one they actually use.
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
