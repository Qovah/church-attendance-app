// oxlint-disable jsx-a11y/no-autofocus -- Focusing the name field of a dialog
// the user deliberately opened saves a tap before typing, and a screen-reader
// user lands on a labelled input inside a titled dialog.
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import {
  ArrowRightLeft,
  Archive,
  ArchiveRestore,
  MapPin,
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
import { MemberCombobox } from '@/components/member-combobox'
import { GROUP_TYPE_LABELS, type GroupType, canHaveRegion, qualifiedCellName } from '@/lib/groups'
import { groupsQueryOptions } from '@/lib/queries/groups'
import {
  type GroupRow,
  type LeaderOption,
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

function GroupsPage() {
  const { data } = useSuspenseQuery(groupsQueryOptions)
  const queryClient = useQueryClient()

  const [editing, setEditing] = useState<GroupRow | null>(null)
  /** What is being created, and — for a cell — which region it lands in. */
  const [creating, setCreating] = useState<{ type: GroupType; regionId?: string } | null>(null)
  const [reassigning, setReassigning] = useState<GroupRow | null>(null)

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['groups'] })

  const activeMutation = useMutation({
    mutationFn: (input: { id: string; isActive: boolean }) => setGroupActive({ data: input }),
    onSuccess: async (_r, input) => {
      toast.success(input.isActive ? 'Restored' : 'Archived')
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

  const regions = data.groups.filter((g) => g.type === 'region')
  const cells = data.groups.filter((g) => g.type === 'cell')
  const ministries = data.groups.filter((g) => g.type === 'ministry')
  /*
   * Cells whose region is missing. Should be empty — migration 0029 filed
   * every cell — but rendered rather than filtered out, because a cell that
   * appears in no section is a cell nobody can fix.
   */
  const unfiled = cells.filter((c) => !c.regionId)

  const onToggleActive = (g: GroupRow) => activeMutation.mutate({ id: g.id, isActive: !g.isActive })
  const onDelete = (g: GroupRow) => deleteMutation.mutate({ id: g.id })

  return (
    <div className="mx-auto w-full max-w-5xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="hidden lg:block font-display text-3xl font-light">
            Regions, cells &amp; ministries
          </h1>
          {/*
           * None of these is about who may take attendance. Anybody on staff
           * can mark anybody present, whatever cell they are in and whether
           * they are in one at all. This hierarchy is pastoral care: who
           * notices, and who notices that *they* did not notice.
           */}
          <p className="lg:mt-1.5 text-sm text-muted-foreground">
            A <span className="font-medium text-foreground">cell</span> is who shepherds a member —
            each person belongs to one. A{' '}
            <span className="font-medium text-foreground">region</span> groups cells, and its leader
            is who follows up with cell leaders. Ministries are how people serve, and can overlap.
          </p>
        </div>
        <Button onClick={() => setCreating({ type: 'region' })}>
          <Plus className="size-4" />
          New region
        </Button>
      </header>

      {data.unassignedCount > 0 ? (
        <Warning
          title={`${data.unassignedCount.toLocaleString()} ${
            data.unassignedCount === 1 ? 'member has' : 'members have'
          } no cell.`}
          detail="Nobody is responsible for checking on them. Assign them from the member list."
        />
      ) : null}

      {data.unfiledCellCount > 0 ? (
        <Warning
          title={`${data.unfiledCellCount.toLocaleString()} ${
            data.unfiledCellCount === 1 ? 'cell is' : 'cells are'
          } not in any region.`}
          detail="They are listed at the bottom of this page. Edit each one to file it under a region."
        />
      ) : null}

      <section className="mt-9">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-light">Regions</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Each holds cells. Its leader is accountable for whether those cells report.
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setCreating({ type: 'region' })}
            className="shrink-0"
          >
            <Plus className="size-4" />
            Add
          </Button>
        </div>

        {regions.length === 0 ? (
          <Empty />
        ) : (
          <div className="mt-4 space-y-4">
            {regions.map((region) => (
              <RegionCard
                key={region.id}
                region={region}
                cells={cells.filter((c) => c.regionId === region.id)}
                onEdit={setEditing}
                onReassign={setReassigning}
                onToggleActive={onToggleActive}
                onDelete={onDelete}
                onAddCell={() => setCreating({ type: 'cell', regionId: region.id })}
              />
            ))}
          </div>
        )}
      </section>

      <Section
        title="Ministries"
        hint="How people serve. Used for reports and messaging. Church-wide, because a choir spans regions."
        groups={ministries}
        onEdit={setEditing}
        onToggleActive={onToggleActive}
        onDelete={onDelete}
        onCreate={() => setCreating({ type: 'ministry' })}
      />

      {unfiled.length > 0 ? (
        <Section
          title="Cells with no region"
          hint="Edit each one and pick a region. Until then they appear in no region's figures."
          groups={unfiled}
          onEdit={setEditing}
          onReassign={setReassigning}
          onToggleActive={onToggleActive}
          onDelete={onDelete}
        />
      ) : null}

      {creating ? (
        <CreateDialog
          type={creating.type}
          regionId={creating.regionId ?? null}
          regions={regions}
          leaderOptions={data.leaderOptions}
          onClose={() => setCreating(null)}
          onDone={refresh}
        />
      ) : null}

      {editing ? (
        <EditDialog
          group={editing}
          regions={regions}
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

function Warning({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="mt-6 flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3.5">
      <TriangleAlert className="mt-0.5 size-5 shrink-0 text-destructive" />
      <div className="text-sm">
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 text-muted-foreground">{detail}</p>
      </div>
    </div>
  )
}

function Empty() {
  return (
    <p className="mt-4 rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
      None yet.
    </p>
  )
}

/** The people-and-leader line under a group's name. */
function GroupMeta({ group }: { group: GroupRow }) {
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
      <span>
        {group.memberCount.toLocaleString()} {group.memberCount === 1 ? 'member' : 'members'}
      </span>
      {group.type === 'region' ? (
        <span>
          {group.cellCount.toLocaleString()} {group.cellCount === 1 ? 'cell' : 'cells'}
        </span>
      ) : null}
      <span className="inline-flex items-center gap-1">
        <UserRound className="size-3" />
        {group.leaderName ?? (
          <span className={group.type === 'ministry' ? undefined : 'text-destructive'}>
            No leader
          </span>
        )}
      </span>
    </p>
  )
}

function GroupActions({
  group,
  onEdit,
  onReassign,
  onToggleActive,
  onDelete,
}: {
  group: GroupRow
  onEdit: (g: GroupRow) => void
  onReassign?: (g: GroupRow) => void
  onToggleActive: (g: GroupRow) => void
  onDelete: (g: GroupRow) => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      {onReassign && group.memberCount > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onReassign(group)}
          title="Move all members to another cell"
        >
          <ArrowRightLeft className="size-4" />
          <span className="sr-only sm:not-sr-only">Move</span>
        </Button>
      ) : null}
      <Button variant="ghost" size="sm" onClick={() => onEdit(group)}>
        <Pencil className="size-4" />
        <span className="sr-only sm:not-sr-only">Edit</span>
      </Button>
      {!group.isUnassignedBucket ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onToggleActive(group)}
            title={group.isActive ? 'Archive' : 'Restore'}
          >
            {group.isActive ? (
              <Archive className="size-4" />
            ) : (
              <ArchiveRestore className="size-4" />
            )}
            <span className="sr-only">{group.isActive ? 'Archive' : 'Restore'}</span>
          </Button>
          {group.memberCount === 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onDelete(group)}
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
  )
}

function NameWithBadges({ group }: { group: GroupRow }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={group.isActive ? 'font-medium' : 'font-medium text-muted-foreground'}>
        {group.name}
      </span>
      {!group.isActive ? (
        <Badge variant="secondary" className="text-[10px]">
          Archived
        </Badge>
      ) : null}
      {group.isUnassignedBucket ? (
        <Badge variant="outline" className="text-[10px]">
          Built in
        </Badge>
      ) : null}
    </div>
  )
}

/**
 * One region and the cells under it.
 *
 * Its own "Unassigned" cell is hidden while empty: every region has one by
 * construction, and eight regions each showing an empty built-in row would
 * bury the cells that actually exist. The moment somebody is parked in it, it
 * appears — which is the point of the bucket.
 */
function RegionCard({
  region,
  cells,
  onEdit,
  onReassign,
  onToggleActive,
  onDelete,
  onAddCell,
}: {
  region: GroupRow
  cells: GroupRow[]
  onEdit: (g: GroupRow) => void
  onReassign: (g: GroupRow) => void
  onToggleActive: (g: GroupRow) => void
  onDelete: (g: GroupRow) => void
  onAddCell: () => void
}) {
  const visible = cells.filter((c) => !c.isUnassignedBucket || c.memberCount > 0)

  return (
    <div className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3.5 sm:flex-nowrap">
        <MapPin className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <NameWithBadges group={region} />
          <GroupMeta group={region} />
        </div>
        <Button variant="ghost" size="sm" onClick={onAddCell} className="shrink-0">
          <Plus className="size-4" />
          <span className="sr-only sm:not-sr-only">Cell</span>
        </Button>
        <GroupActions
          group={region}
          onEdit={onEdit}
          onToggleActive={onToggleActive}
          onDelete={onDelete}
        />
      </div>

      {visible.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">
          No cells in this region yet.
        </p>
      ) : (
        <ul className="divide-y">
          {visible.map((cell) => (
            <li
              key={cell.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 pl-10 sm:flex-nowrap"
            >
              <div className="min-w-0 flex-1">
                <NameWithBadges group={cell} />
                <GroupMeta group={cell} />
              </div>
              <GroupActions
                group={cell}
                onEdit={onEdit}
                onReassign={onReassign}
                onToggleActive={onToggleActive}
                onDelete={onDelete}
              />
            </li>
          ))}
        </ul>
      )}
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
  onCreate?: () => void
}) {
  return (
    <section className="mt-9">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-light">{title}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
        </div>
        {onCreate ? (
          <Button variant="ghost" size="sm" onClick={onCreate} className="shrink-0">
            <Plus className="size-4" />
            Add
          </Button>
        ) : null}
      </div>

      {groups.length === 0 ? (
        <Empty />
      ) : (
        <ul className="mt-4 divide-y rounded-xl border bg-card">
          {groups.map((g) => (
            <li
              key={g.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:flex-nowrap"
            >
              <div className="min-w-0 flex-1">
                <NameWithBadges group={g} />
                <GroupMeta group={g} />
              </div>
              <GroupActions
                group={g}
                onEdit={onEdit}
                onReassign={onReassign}
                onToggleActive={onToggleActive}
                onDelete={onDelete}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** The region picker, shared by the create and edit dialogs. */
function RegionSelect({
  id,
  value,
  regions,
  onChange,
}: {
  id: string
  value: string
  regions: GroupRow[]
  onChange: (v: string) => void
}) {
  const choices = regions.filter((r) => r.isActive || r.id === value)
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder="Pick a region" />
      </SelectTrigger>
      <SelectContent>
        {choices.map((r) => (
          <SelectItem key={r.id} value={r.id}>
            {r.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function CreateDialog({
  type,
  regionId,
  regions,
  leaderOptions,
  onClose,
  onDone,
}: {
  type: GroupType
  regionId: string | null
  regions: GroupRow[]
  leaderOptions: LeaderOption[]
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const [name, setName] = useState('')
  const [leader, setLeader] = useState<string | null>(null)
  const [description, setDescription] = useState('')
  const [region, setRegion] = useState(regionId ?? '')

  const mutation = useMutation({
    mutationFn: () =>
      createGroup({
        data: {
          name,
          type,
          leaderMemberId: leader,
          description: description.trim() || null,
          regionId: canHaveRegion(type) ? region || null : null,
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
  const blurb =
    type === 'region'
      ? 'A region holds cells. Its leader follows up with the cell leaders under them.'
      : type === 'cell'
        ? 'A cell is a group of members with a leader who looks after them.'
        : 'A ministry groups people who serve together, for reports and messaging.'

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
            <DialogDescription>{blurb}</DialogDescription>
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
                placeholder={
                  type === 'region'
                    ? 'e.g. Tema'
                    : type === 'cell'
                      ? 'e.g. Dansoman Cell'
                      : 'e.g. Choir'
                }
              />
            </div>

            {canHaveRegion(type) ? (
              <div className="space-y-2">
                <Label htmlFor="region">Region</Label>
                <RegionSelect id="region" value={region} regions={regions} onChange={setRegion} />
                <p className="text-xs text-muted-foreground">
                  Leave this and the cell goes into the “Unassigned” region, where it is counted but
                  belongs to no region leader.
                </p>
              </div>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="leader">Leader</Label>
              <MemberCombobox
                id="leader"
                value={leader}
                onChange={setLeader}
                options={leaderOptions}
              />
              <p className="text-xs text-muted-foreground">
                {type === 'ministry'
                  ? 'Optional.'
                  : 'Anyone on the roll can lead. Naming them here does not give them a login — use “Give access” on their member record for that.'}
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
  regions,
  leaderOptions,
  onClose,
  onDone,
}: {
  group: GroupRow
  regions: GroupRow[]
  leaderOptions: LeaderOption[]
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const [name, setName] = useState(group.name)
  const [leader, setLeader] = useState<string | null>(group.leaderMemberId)
  const [description, setDescription] = useState(group.description ?? '')
  const [region, setRegion] = useState(group.regionId ?? '')

  /* A bucket belongs to its region; moving it would leave that region without
   * one and give another two. The server refuses it either way. */
  const canMove = canHaveRegion(group.type) && !group.isUnassignedBucket

  const mutation = useMutation({
    mutationFn: () =>
      updateGroup({
        data: {
          id: group.id,
          name,
          leaderMemberId: leader,
          description: description.trim() || null,
          ...(canMove && region ? { regionId: region } : {}),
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
              {group.type === 'region'
                ? `${group.cellCount.toLocaleString()} ${group.cellCount === 1 ? 'cell' : 'cells'}, ${group.memberCount.toLocaleString()} ${group.memberCount === 1 ? 'member' : 'members'}. The leader here is who follows up with the cell leaders.`
                : `${group.memberCount.toLocaleString()} ${group.memberCount === 1 ? 'member' : 'members'}. The leader here is who notices when one of them stops coming.`}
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

            {canMove ? (
              <div className="space-y-2">
                <Label htmlFor="region">Region</Label>
                <RegionSelect id="region" value={region} regions={regions} onChange={setRegion} />
                <p className="text-xs text-muted-foreground">
                  Moving a cell moves its members’ region too, in past reports as well as future
                  ones — figures are always read off where a cell sits today.
                </p>
              </div>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="leader">Leader</Label>
              <MemberCombobox
                id="leader"
                value={leader}
                onChange={setLeader}
                options={leaderOptions}
              />
              <p className="text-xs text-muted-foreground">
                Naming a leader does not give them a login. “Give access” on their member record
                does that.
              </p>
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
            will be counted under it — and under its region — in reports from then on.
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
                  {/* Qualified, because every region has an "Unassigned" cell
                      and three identical rows is how a member ends up in the
                      wrong region. */}
                  {qualifiedCellName(c.name, c.regionName)}
                  {c.isUnassignedBucket ? ' (no leader — nobody will be looking after them)' : ''}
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
