// oxlint-disable jsx-a11y/no-autofocus -- Focusing the name field of a dialog
// the user deliberately opened saves a tap before typing, and a screen-reader
// user lands on a labelled input inside a titled dialog.
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import {
  ArrowRightLeft,
  Archive,
  ArchiveRestore,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
  UserRound,
} from 'lucide-react'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { GROUP_TYPES, GROUP_TYPE_LABELS, GROUP_TYPE_PLURALS, type GroupType } from '@/lib/groups'
import { groupsQueryOptions } from '@/lib/queries/groups'
import {
  type GroupRow,
  createGroup,
  deleteGroup,
  reassignCellMembers,
  setGroupActive,
  updateGroup,
} from '@/lib/server/groups'

export const Route = createFileRoute('/_app/groups')({
  loader: ({ context }) => context.queryClient.query(groupsQueryOptions),
  component: GroupsPage,
})

/** `null` = the picker's "nobody" option. Select cannot hold an empty value. */
const NO_LEADER = '__none__'

function GroupsPage() {
  const { data } = useSuspenseQuery(groupsQueryOptions)
  const queryClient = useQueryClient()

  const [editing, setEditing] = useState<GroupRow | null>(null)
  const [creating, setCreating] = useState<GroupType | null>(null)
  const [reassigning, setReassigning] = useState<GroupRow | null>(null)

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['groups'] })

  const activeMutation = useMutation({
    mutationFn: (input: { id: string; isActive: boolean }) => setGroupActive({ data: input }),
    onSuccess: async (_r, input) => {
      toast.success(input.isActive ? 'Group restored' : 'Group archived')
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteMutation = useMutation({
    mutationFn: (input: { id: string }) => deleteGroup({ data: input }),
    onSuccess: async (r) => {
      toast.success(`Deleted ${r.name}`)
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const cells = data.groups.filter((g) => g.type === 'cell')
  const otherTypes = GROUP_TYPES.filter((t) => t !== 'cell')

  return (
    <div className="mx-auto w-full max-w-5xl px-5 py-8 pb-28 sm:px-8 lg:pb-12">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-light">Cells &amp; ministries</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            A <span className="font-medium text-foreground">cell</span> is who marks a member
            present — each member belongs to exactly one. Ministries are for grouping people who
            serve together, can overlap, and never take attendance.
          </p>
        </div>
        <Button onClick={() => setCreating('cell')}>
          <Plus className="size-4" />
          New cell
        </Button>
      </header>

      {data.unassignedCount > 0 ? (
        <div className="mt-6 flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3.5">
          <TriangleAlert className="mt-0.5 size-5 shrink-0 text-destructive" />
          <div className="text-sm">
            <p className="font-medium">
              {data.unassignedCount.toLocaleString()}{' '}
              {data.unassignedCount === 1 ? 'member has' : 'members have'} no cell.
            </p>
            <p className="mt-0.5 text-muted-foreground">
              They sit outside every cell, so nobody is watching for them and they appear absent
              every week. Assign them from the member list.
            </p>
          </div>
        </div>
      ) : null}

      <Section
        title="Cells"
        hint="Each one has a leader who marks its roll on a Sunday."
        groups={cells}
        onEdit={setEditing}
        onReassign={setReassigning}
        onToggleActive={(g) => activeMutation.mutate({ id: g.id, isActive: !g.isActive })}
        onDelete={(g) => deleteMutation.mutate({ id: g.id })}
        onCreate={() => setCreating('cell')}
      />

      {otherTypes.map((type) => (
        <Section
          key={type}
          title={GROUP_TYPE_PLURALS[type]}
          hint="For grouping and messaging only — never marks attendance."
          groups={data.groups.filter((g) => g.type === type)}
          onEdit={setEditing}
          onToggleActive={(g) => activeMutation.mutate({ id: g.id, isActive: !g.isActive })}
          onDelete={(g) => deleteMutation.mutate({ id: g.id })}
          onCreate={() => setCreating(type)}
        />
      ))}

      {creating ? (
        <CreateDialog
          type={creating}
          leaderOptions={data.leaderOptions}
          onClose={() => setCreating(null)}
          onDone={refresh}
        />
      ) : null}

      {editing ? (
        <EditDialog
          group={editing}
          leaderOptions={data.leaderOptions}
          onClose={() => setEditing(null)}
          onDone={refresh}
        />
      ) : null}

      {reassigning ? (
        <ReassignDialog
          group={reassigning}
          cells={cells}
          onClose={() => setReassigning(null)}
          onDone={refresh}
        />
      ) : null}
    </div>
  )
}

function Section({
  title,
  hint,
  groups,
  onEdit,
  onReassign,
  onToggleActive,
  onDelete,
  onCreate,
}: {
  title: string
  hint: string
  groups: GroupRow[]
  onEdit: (g: GroupRow) => void
  onReassign?: (g: GroupRow) => void
  onToggleActive: (g: GroupRow) => void
  onDelete: (g: GroupRow) => void
  onCreate: () => void
}) {
  return (
    <section className="mt-9">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-light">{title}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onCreate} className="shrink-0">
          <Plus className="size-4" />
          Add
        </Button>
      </div>

      {groups.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          None yet.
        </p>
      ) : (
        <ul className="mt-4 divide-y rounded-xl border bg-card">
          {groups.map((g) => (
            <li
              key={g.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:flex-nowrap"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={g.isActive ? 'font-medium' : 'font-medium text-muted-foreground'}
                  >
                    {g.name}
                  </span>
                  {!g.isActive ? (
                    <Badge variant="secondary" className="text-[10px]">
                      Archived
                    </Badge>
                  ) : null}
                  {g.isUnassignedBucket ? (
                    <Badge variant="outline" className="text-[10px]">
                      Built in
                    </Badge>
                  ) : null}
                </div>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                  <span>
                    {g.memberCount.toLocaleString()} {g.memberCount === 1 ? 'member' : 'members'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <UserRound className="size-3" />
                    {g.leaderName ?? (
                      <span className={g.type === 'cell' ? 'text-destructive' : undefined}>
                        {g.type === 'cell' ? 'No leader' : 'No leader'}
                      </span>
                    )}
                  </span>
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {onReassign && g.memberCount > 0 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onReassign(g)}
                    title="Move all members to another cell"
                  >
                    <ArrowRightLeft className="size-4" />
                    <span className="sr-only sm:not-sr-only">Move</span>
                  </Button>
                ) : null}
                <Button variant="ghost" size="sm" onClick={() => onEdit(g)}>
                  <Pencil className="size-4" />
                  <span className="sr-only sm:not-sr-only">Edit</span>
                </Button>
                {!g.isUnassignedBucket ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onToggleActive(g)}
                      title={g.isActive ? 'Archive' : 'Restore'}
                    >
                      {g.isActive ? (
                        <Archive className="size-4" />
                      ) : (
                        <ArchiveRestore className="size-4" />
                      )}
                      <span className="sr-only">{g.isActive ? 'Archive' : 'Restore'}</span>
                    </Button>
                    {g.memberCount === 0 ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onDelete(g)}
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        title="Delete permanently"
                      >
                        <Trash2 className="size-4" />
                        <span className="sr-only">Delete</span>
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

type LeaderOption = { id: string; name: string; role: string }

function LeaderPicker({
  value,
  onChange,
  options,
}: {
  value: string
  onChange: (v: string) => void
  options: LeaderOption[]
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id="leader" className="w-full">
        <SelectValue placeholder="Nobody yet" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_LEADER}>Nobody yet</SelectItem>
        {options.map((u) => (
          <SelectItem key={u.id} value={u.id}>
            {u.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function CreateDialog({
  type,
  leaderOptions,
  onClose,
  onDone,
}: {
  type: GroupType
  leaderOptions: LeaderOption[]
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const [name, setName] = useState('')
  const [leader, setLeader] = useState(NO_LEADER)
  const [description, setDescription] = useState('')

  const mutation = useMutation({
    mutationFn: () =>
      createGroup({
        data: {
          name,
          type,
          leaderUserId: leader === NO_LEADER ? null : leader,
          description: description.trim() || null,
        },
      }),
    onSuccess: async (r) => {
      toast.success(`${r.name} created`)
      await onDone()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const label = GROUP_TYPE_LABELS[type].toLowerCase()

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            mutation.mutate()
          }}
        >
          <DialogHeader>
            <DialogTitle>New {label}</DialogTitle>
            <DialogDescription>
              {type === 'cell'
                ? 'A cell is how attendance is grouped and followed up. Registration still marks people present.'
                : `A ${label} groups people together for reports and messaging. It never marks attendance.`}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={type === 'cell' ? 'e.g. Dansoman Cell' : 'e.g. Choir'}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="leader">Leader</Label>
              <LeaderPicker value={leader} onChange={setLeader} options={leaderOptions} />
              <p className="text-xs text-muted-foreground">
                {type === 'cell'
                  ? 'Only the leader (and an administrator) can mark this cell’s roll. You can set this later.'
                  : 'Optional.'}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="description">Notes</Label>
              <Input
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional — meeting place, day, anything useful"
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending || name.trim().length < 2}>
              {mutation.isPending ? 'Creating…' : `Create ${label}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function EditDialog({
  group,
  leaderOptions,
  onClose,
  onDone,
}: {
  group: GroupRow
  leaderOptions: LeaderOption[]
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const [name, setName] = useState(group.name)
  const [leader, setLeader] = useState(group.leaderUserId ?? NO_LEADER)
  const [description, setDescription] = useState(group.description ?? '')

  const mutation = useMutation({
    mutationFn: () =>
      updateGroup({
        data: {
          id: group.id,
          name,
          leaderUserId: leader === NO_LEADER ? null : leader,
          description: description.trim() || null,
        },
      }),
    onSuccess: async () => {
      toast.success('Saved')
      await onDone()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            mutation.mutate()
          }}
        >
          <DialogHeader>
            <DialogTitle>Edit {GROUP_TYPE_LABELS[group.type].toLowerCase()}</DialogTitle>
            <DialogDescription>
              {group.memberCount.toLocaleString()} {group.memberCount === 1 ? 'member' : 'members'}.
              Changing the leader changes who can mark this roll.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                autoFocus
                required
                value={name}
                disabled={group.isUnassignedBucket}
                onChange={(e) => setName(e.target.value)}
              />
              {group.isUnassignedBucket ? (
                <p className="text-xs text-muted-foreground">
                  This one is built in and cannot be renamed.
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor="leader">Leader</Label>
              <LeaderPicker value={leader} onChange={setLeader} options={leaderOptions} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="description">Notes</Label>
              <Input
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending || name.trim().length < 2}>
              {mutation.isPending ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Moving a whole cell's members elsewhere. This is the prerequisite for
 * archiving or deleting a cell, which is why both of those can safely refuse
 * rather than silently orphaning people.
 */
function ReassignDialog({
  group,
  cells,
  onClose,
  onDone,
}: {
  group: GroupRow
  cells: GroupRow[]
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const targets = cells.filter((c) => c.id !== group.id && c.isActive)
  const [target, setTarget] = useState('')

  const mutation = useMutation({
    mutationFn: () => reassignCellMembers({ data: { fromGroupId: group.id, toGroupId: target } }),
    onSuccess: async (r) => {
      toast.success(`Moved ${r.moved} ${r.moved === 1 ? 'member' : 'members'} to ${r.toName}`)
      await onDone()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move everyone out of {group.name}</DialogTitle>
          <DialogDescription>
            All {group.memberCount.toLocaleString()}{' '}
            {group.memberCount === 1 ? 'member' : 'members'} will move to the cell you pick, and
            will be counted under it in reports from then on.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 py-4">
          <Label htmlFor="target">Move them to</Label>
          <Select value={target} onValueChange={setTarget}>
            <SelectTrigger id="target" className="w-full">
              <SelectValue placeholder="Pick a cell" />
            </SelectTrigger>
            <SelectContent>
              {targets.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                  {c.isUnassignedBucket ? ' (no leader — they will not be marked)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {targets.length === 0 ? (
            <p className="text-xs text-destructive">
              There is no other active cell to move them to. Create one first.
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!target || mutation.isPending} onClick={() => mutation.mutate()}>
            {mutation.isPending ? 'Moving…' : 'Move them'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
