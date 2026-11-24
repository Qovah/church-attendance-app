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
import { KeyRound, Lock, Pencil, Plus, ShieldCheck, Trash2, Users } from 'lucide-react'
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
  type Permission,
  PERMISSION_LABELS,
  isRequiredBy,
  requiredBy,
  withPrerequisites,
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
  permissions: Permission[]
}

const EMPTY_DRAFT: Draft = { id: null, name: '', description: '', permissions: [] }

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
              permissions: d.permissions,
            },
          })
        : createRole({
            data: {
              name: d.name,
              description: d.description.trim() || null,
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
          <h1 className="hidden lg:block mt-2 font-display text-3xl font-light">Roles</h1>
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
       * Said once, at the top. The reassurance matters as much as the warning
       * did: somebody looking at a screen full of deletable roles needs to
       * know the floor exists before they start editing.
       */}
      {mayEdit ? (
        <div className="mt-6 flex items-start gap-3 rounded-xl border bg-card p-4">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
          <p className="text-sm">
            Every other role here can be changed or deleted, including your own. The one exception
            is <span className="font-medium">System Administrator</span>: it always has every
            permission, cannot be edited, and somebody must always hold it — so there is always an
            account that can put things right.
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
                  {role.isProtected ? (
                    <Badge variant="outline" className="gap-1 text-[10px]">
                      <Lock className="size-3" />
                      Protected
                    </Badge>
                  ) : role.isSeeded ? (
                    <Badge variant="outline" className="text-[10px]">
                      Came with the app
                    </Badge>
                  ) : null}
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
                {/*
                 * No Edit or Delete at all on the protected role, rather than
                 * buttons that explain themselves only after being pressed.
                 * The server refuses either way.
                 */}
                {role.isProtected ? (
                  <p className="max-w-[16rem] text-xs text-muted-foreground">
                    Locked so there is always a way back in.
                  </p>
                ) : null}
                {mayEdit && !role.isProtected ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setDraft({
                        id: role.id,
                        name: role.name,
                        description: role.description ?? '',
                        permissions: role.permissions,
                      })
                    }
                  >
                    <Pencil className="size-3.5" />
                    Edit
                  </Button>
                ) : null}
                {mayDelete && !role.isProtected ? (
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
/**
 * Why a permission is ticked when nobody ticked it.
 *
 * Names the cause rather than saying "something else needs this", because an
 * administrator who cannot see which tick did it has to hunt through ten
 * groups to find out. Reads as a sentence either way round: one cause or
 * several, "that one" or "those".
 */
function describeImplied(causes: Permission[]): string {
  const names = causes.map((c) => `\u201C${PERMISSION_LABELS[c]}\u201D`)
  const list =
    names.length <= 1
      ? (names[0] ?? 'another permission')
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return names.length <= 1
    ? `Turned on automatically — ${list} cannot work without it. Untick that one to remove this.`
    : `Turned on automatically — ${list} cannot work without it. Untick those to remove this.`
}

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

  /*
   * What is only here because something else needs it.
   *
   * Shown ticked and locked rather than hidden: an administrator should be
   * able to see that "Mark people present" also lets this role see the list
   * of gatherings, because that is a real thing the role can now do.
   */
  const chosen = draft.permissions.filter((p) => !isRequiredBy(p, draft.permissions))
  /*
   * Each included permission mapped to what pulled it in, so the note can
   * name it. Built once per render rather than per checkbox — `requiredBy`
   * walks the whole set, and there are ~60 of them.
   */
  const impliedBy = new Map<Permission, Permission[]>(
    draft.permissions
      .map((p) => [p, requiredBy(p, draft.permissions)] as const)
      .filter(([, causes]) => causes.length > 0)
      .map(([p, causes]) => [p, [...causes]]),
  )

  /*
   * Ticking pulls in prerequisites; unticking drops anything that was only
   * being held up by what just went. Recomputing the closure from the
   * remaining explicit choices does both, and cannot drift from the server,
   * which runs the same function on save.
   */
  const apply = (explicit: Permission[]) =>
    setDraft({ ...draft, permissions: withPrerequisites(explicit) })

  const toggle = (id: Permission, on: boolean) =>
    apply(on ? [...chosen, id] : chosen.filter((p) => p !== id))

  const toggleGroup = (ids: Permission[], on: boolean) =>
    apply(on ? [...new Set([...chosen, ...ids])] : chosen.filter((p) => !ids.includes(p)))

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
                        disabled={impliedBy.has(permission.id)}
                        onChange={(e) => toggle(permission.id, e.target.checked)}
                      />
                      <span className="min-w-0">
                        <span>{permission.label}</span>
                        {/* Muted, not primary: primary is red here, and this
                            is an explanation rather than a problem. */}
                        {impliedBy.has(permission.id) ? (
                          <span className="mt-0.5 block text-xs text-muted-foreground italic">
                            {describeImplied(impliedBy.get(permission.id) ?? [])}
                          </span>
                        ) : permission.description ? (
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
