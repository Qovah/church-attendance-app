/**
 * Roles, and what each one may do.
 *
 * The screen is a checkbox matrix generated from `PERMISSION_GROUPS`, so a new
 * permission in the catalogue appears here automatically and cannot be
 * enforced-but-ungrantable.
 *
 * Two things it goes out of its way to say plainly, because both are easy to
 * do by accident and hard to notice afterwards:
 *
 *  - Editing roles is effectively full control of the app. Anybody with
 *    `roles.update` can grant themselves anything, including on a role they
 *    already hold. That is inherent to custom roles, so the checkbox says so.
 *  - Nothing is protected. An administrator can remove their own access, and
 *    the recovery is a command-line script with database credentials. The
 *    banner says that too, rather than letting somebody discover it.
 */
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { KeyRound, Pencil, Plus, ShieldAlert, Trash2, Users } from 'lucide-react'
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
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  PERMISSION_GROUPS,
  ROLE_SCOPES,
  ROLE_SCOPE_DESCRIPTIONS,
  ROLE_SCOPE_LABELS,
  type Permission,
  type RoleScope,
} from '@/lib/permission-catalog'
import { rolesQueryOptions } from '@/lib/queries/roles'
import { sessionQueryOptions } from '@/lib/queries/session'
import { createRole, deleteRole, updateRole } from '@/lib/server/roles'
import type { RoleSummary } from '@/lib/server/roles'

export const Route = createFileRoute('/_app/roles')({
  loader: ({ context }) => context.queryClient.query(rolesQueryOptions),
  component: RolesPage,
})

type Draft = {
  id: string | null
  name: string
  description: string
  scope: RoleScope
  permissions: Permission[]
}

const EMPTY_DRAFT: Draft = { id: null, name: '', description: '', scope: 'all', permissions: [] }

function RolesPage() {
  const { data: roles } = useSuspenseQuery(rolesQueryOptions)
  const { data: session } = useSuspenseQuery(sessionQueryOptions)
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<Draft | null>(null)

  const mayEdit = session.permissions.includes('roles.update')
  const mayCreate = session.permissions.includes('roles.create')
  const mayDelete = session.permissions.includes('roles.delete')

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['roles'] }),
      queryClient.invalidateQueries({ queryKey: ['users'] }),
      /* Their own permissions may have just changed under them. */
      queryClient.invalidateQueries({ queryKey: ['session'] }),
    ])
  }

  const save = useMutation({
    mutationFn: (d: Draft) =>
      d.id
        ? updateRole({
            data: {
              id: d.id,
              name: d.name,
              description: d.description.trim() || null,
              scope: d.scope,
              permissions: d.permissions,
            },
          })
        : createRole({
            data: {
              name: d.name,
              description: d.description.trim() || null,
              scope: d.scope,
              permissions: d.permissions,
            },
          }),
    onSuccess: async () => {
      toast.success(draft?.id ? 'Role updated' : 'Role created')
      setDraft(null)
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const remove = useMutation({
    mutationFn: (id: string) => deleteRole({ data: { id } }),
    onSuccess: async () => {
      toast.success('Role deleted')
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="mx-auto w-full max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[11px] tracking-[0.24em] text-muted-foreground uppercase">Access</p>
          <h1 className="mt-2 font-display text-3xl font-light">Roles</h1>
          <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
            A role is a set of permissions. Someone can hold several, and what they can do is
            everything their roles allow put together.
          </p>
        </div>
        {mayCreate ? (
          <Button className="h-11" onClick={() => setDraft(EMPTY_DRAFT)}>
            <Plus className="size-4" />
            New role
          </Button>
        ) : null}
      </header>

      {/*
       * Said once, at the top, because the consequence is not recoverable from
       * inside the app and somebody will otherwise find out the hard way.
       */}
      {mayEdit ? (
        <div className="mt-6 flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-destructive" />
          <p className="text-sm">
            No role is protected. You can remove your own access from here, including your ability
            to edit roles — and if the last account that could manage roles loses that permission,
            nobody can restore it through the app. Recovery needs database access (
            <code>pnpm tsx scripts/grant-role.ts</code>).
          </p>
        </div>
      ) : null}

      <ul className="mt-6 space-y-3">
        {roles.map((role) => (
          <li key={role.id} className="rounded-xl border bg-card p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-medium">{role.name}</h2>
                  {role.isSeeded ? (
                    <Badge variant="outline" className="text-[10px]">
                      Came with the app
                    </Badge>
                  ) : null}
                  <Badge variant="outline" className="text-[10px]">
                    {ROLE_SCOPE_LABELS[role.scope]}
                  </Badge>
                </div>
                {role.description ? (
                  <p className="mt-1 text-sm text-muted-foreground">{role.description}</p>
                ) : null}
                <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <KeyRound className="size-3.5" />
                    {role.permissions.length}{' '}
                    {role.permissions.length === 1 ? 'permission' : 'permissions'}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="size-3.5" />
                    {role.holders} {role.holders === 1 ? 'person' : 'people'}
                  </span>
                </p>
              </div>

              <div className="flex shrink-0 gap-2">
                {mayEdit ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setDraft({
                        id: role.id,
                        name: role.name,
                        description: role.description ?? '',
                        scope: role.scope,
                        permissions: role.permissions,
                      })
                    }
                  >
                    <Pencil className="size-3.5" />
                    Edit
                  </Button>
                ) : null}
                {mayDelete ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(role.id)}
                  >
                    <Trash2 className="size-3.5" />
                    Delete
                  </Button>
                ) : null}
              </div>
            </div>

            <PermissionSummary permissions={role.permissions} />
          </li>
        ))}
      </ul>

      {draft ? (
        <RoleDialog
          draft={draft}
          setDraft={setDraft}
          pending={save.isPending}
          onSave={() => save.mutate(draft)}
        />
      ) : null}
    </div>
  )
}

/**
 * Which features a role touches, as a one-line summary.
 *
 * Group names rather than the 47 ids: the list exists so somebody scanning
 * the page can tell two roles apart, and "Attendance, Members, Reports" does
 * that where a wall of `members.read.phone` does not.
 */
function PermissionSummary({ permissions }: { permissions: Permission[] }) {
  const held = new Set(permissions)
  const touched = PERMISSION_GROUPS.filter((g) => g.permissions.some((p) => held.has(p.id)))

  if (touched.length === 0) {
    return (
      <p className="mt-3 border-t pt-3 text-sm text-muted-foreground">
        Nothing granted. Somebody holding only this role can sign in and see nothing.
      </p>
    )
  }

  return (
    <div className="mt-3 flex flex-wrap gap-1.5 border-t pt-3">
      {touched.map((g) => {
        const count = g.permissions.filter((p) => held.has(p.id)).length
        return (
          <span
            key={g.key}
            className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground"
          >
            {g.label} {count}/{g.permissions.length}
          </span>
        )
      })}
    </div>
  )
}

function RoleDialog({
  draft,
  setDraft,
  pending,
  onSave,
}: {
  draft: Draft
  setDraft: (d: Draft | null) => void
  pending: boolean
  onSave: () => void
}) {
  const held = new Set(draft.permissions)

  const toggle = (id: Permission, on: boolean) =>
    setDraft({
      ...draft,
      permissions: on ? [...draft.permissions, id] : draft.permissions.filter((p) => p !== id),
    })

  const toggleGroup = (ids: Permission[], on: boolean) =>
    setDraft({
      ...draft,
      permissions: on
        ? [...new Set([...draft.permissions, ...ids])]
        : draft.permissions.filter((p) => !ids.includes(p)),
    })

  return (
    <Dialog open onOpenChange={(open) => !open && setDraft(null)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{draft.id ? `Edit ${draft.name || 'role'}` : 'New role'}</DialogTitle>
          <DialogDescription>
            Tick what this role may do. Someone holding several roles gets everything all of them
            allow.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-2">
            <Label htmlFor="role-name">Name</Label>
            <Input
              id="role-name"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="h-11"
              placeholder="e.g. Media Team"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="role-description">What it is for (optional)</Label>
            <Input
              id="role-description"
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              className="h-11"
              placeholder="Shown wherever this role is listed"
            />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">What they can see</legend>
            {ROLE_SCOPES.map((scope) => (
              <label
                key={scope}
                aria-label={ROLE_SCOPE_LABELS[scope]}
                className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm has-checked:border-primary has-checked:bg-primary/5"
              >
                <input
                  type="radio"
                  name="role-scope"
                  className="mt-0.5"
                  checked={draft.scope === scope}
                  onChange={() => setDraft({ ...draft, scope })}
                />
                <span className="min-w-0">
                  <span className="font-medium">{ROLE_SCOPE_LABELS[scope]}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {ROLE_SCOPE_DESCRIPTIONS[scope]}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>

          {PERMISSION_GROUPS.map((group) => {
            const ids = group.permissions.map((p) => p.id)
            const on = ids.filter((id) => held.has(id)).length
            return (
              <fieldset key={group.key} className="rounded-xl border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <legend className="contents">
                    <span className="text-sm font-medium">{group.label}</span>
                  </legend>
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline underline-offset-4"
                    onClick={() => toggleGroup(ids, on < ids.length)}
                  >
                    {on < ids.length ? 'Select all' : 'Clear'}
                  </button>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{group.description}</p>

                <div className="mt-3 space-y-1">
                  {group.permissions.map((permission) => (
                    <label
                      key={permission.id}
                      aria-label={permission.label}
                      className="flex cursor-pointer items-start gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-accent/10"
                    >
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={held.has(permission.id)}
                        onChange={(e) => toggle(permission.id, e.target.checked)}
                      />
                      <span className="min-w-0">
                        <span>{permission.label}</span>
                        {permission.description ? (
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {permission.description}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )
          })}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => setDraft(null)}>
            Cancel
          </Button>
          <Button disabled={pending || draft.name.trim().length < 2} onClick={onSave}>
            {pending ? 'Saving…' : draft.id ? 'Save changes' : 'Create role'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export type { RoleSummary }
