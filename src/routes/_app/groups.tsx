// oxlint-disable jsx-a11y/no-autofocus -- Focusing the name field of a dialog
// the user deliberately opened saves a tap before typing, and a screen-reader
// user lands on a labelled input inside a titled dialog.
/**
 * Regions, cells and ministries — list on the left, detail on the right.
 *
 * ## Why this is not a stack of cards any more
 *
 * It was, and the stack had three problems that all got worse as the church
 * added regions. There was **no search**, so finding one cell among several
 * dozen meant scrolling and reading. There was **no filter**, so the questions
 * that actually get asked — which cells have no leader, which region has no
 * cells, who are the 1,178 people nobody is marking — could only be answered by
 * eye. And **every row carried four icon buttons**, which made the list a wall
 * of controls in which the names were the least prominent thing on screen.
 *
 * Master–detail fixes all three at once: the list becomes names and nothing
 * else, the actions move to the detail pane where there is room to label them,
 * and the space freed at the top pays for a search box and a row of filters.
 *
 * ## The two warnings became chips
 *
 * "1,178 members have no cell" and "N cells are not in any region" used to be
 * red banners above the page. They are now filter chips, because a banner only
 * states a number while a chip *takes you to the rows* — and because two
 * permanent red blocks above the content trained everybody to scroll past them.
 * The count is still in the chip's label, so nothing is hidden.
 */
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import {
  ArrowRightLeft,
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Plus,
  Search,
  Trash2,
  UserRound,
} from 'lucide-react'
import { useId, useMemo, useState } from 'react'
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
import { createSearcher } from '@/lib/search'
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

/** What is open in the detail pane. */
type Selection = { kind: GroupType; id: string }

/**
 * The filters, in the order they are offered.
 *
 * `nocell` and `unfiled` are the two former red banners. They are listed last
 * because they are exceptional, and they are hidden entirely when their count
 * is zero — a filter that can only ever return nothing is noise.
 */
type Scope = 'all' | 'regions' | 'ministries' | 'noleader' | 'nocell' | 'unfiled'

function GroupsPage() {
  const { data } = useSuspenseQuery(groupsQueryOptions)
  const queryClient = useQueryClient()
  const searchId = useId()

  const [editing, setEditing] = useState<GroupRow | null>(null)
  /** What is being created, and — for a cell — which region it lands in. */
  const [creating, setCreating] = useState<{ type: GroupType; regionId?: string } | null>(null)
  const [reassigning, setReassigning] = useState<GroupRow | null>(null)

  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  /** Phones show one pane at a time; this is which. Ignored from `lg` up. */
  const [pane, setPane] = useState<'list' | 'detail'>('list')

  const regions = useMemo(() => data.groups.filter((g) => g.type === 'region'), [data.groups])
  const cells = useMemo(() => data.groups.filter((g) => g.type === 'cell'), [data.groups])
  const ministries = useMemo(() => data.groups.filter((g) => g.type === 'ministry'), [data.groups])

  const [selected, setSelected] = useState<Selection | null>(null)
  /*
   * Default to the first region once there is one, without an effect: deriving
   * it during render keeps the detail pane from flashing empty on first paint.
   */
  const current: Selection | null =
    selected ?? (regions[0] ? { kind: 'region', id: regions[0].id } : null)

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
      /* The pane is showing something that no longer exists. */
      setSelected(null)
      setPane('list')
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const onToggleActive = (g: GroupRow) => activeMutation.mutate({ id: g.id, isActive: !g.isActive })
  const onDelete = (g: GroupRow) => deleteMutation.mutate({ id: g.id })

  /*
   * One searcher over everything with a name, so a query crosses the region /
   * cell / ministry boundaries the sections draw. Leader names are searchable
   * too: "who leads Esi's cell" is asked far more often than a cell's name is
   * remembered.
   */
  const searcher = useMemo(
    () => createSearcher(data.groups, (g) => ({ name: g.name, extra: g.leaderName })),
    [data.groups],
  )
  const matchIds = useMemo(() => {
    if (query.trim() === '') return null
    return new Set(searcher(query).map((g) => g.id))
  }, [searcher, query])

  const matches = (g: GroupRow) => matchIds === null || matchIds.has(g.id)

  function visibleCellsOf(region: GroupRow): GroupRow[] {
    return cells.filter((c) => {
      if (c.regionId !== region.id) return false
      if (scope === 'noleader' && c.leaderMemberId) return false
      if (scope === 'nocell' && !(c.isUnassignedBucket && c.memberCount > 0)) return false
      /*
       * A region's own empty "Unassigned" cell is hidden: every region has one
       * by construction, and eight empty built-in rows would bury the cells
       * that exist. It appears the moment somebody is parked in it, which is
       * the entire point of the bucket.
       */
      if (c.isUnassignedBucket && c.memberCount === 0 && scope !== 'nocell') return false
      return matches(c) || matches(region)
    })
  }

  /*
   * Plainly computed rather than memoised: there are tens of groups, not
   * thousands, and the filters close over four different inputs each — a
   * dependency array here would be more likely to go stale than to pay for
   * itself. The one expensive step, tokenising for search, is memoised above.
   */
  const visibleRegions =
    scope === 'ministries' || scope === 'unfiled'
      ? []
      : regions.filter((r) => {
          if (scope === 'noleader' && r.leaderMemberId) return false
          if (scope === 'nocell') return visibleCellsOf(r).length > 0
          return matches(r) || visibleCellsOf(r).length > 0
        })

  const visibleMinistries =
    scope === 'regions' || scope === 'nocell' || scope === 'unfiled'
      ? []
      : ministries.filter((m) => {
          if (scope === 'noleader' && m.leaderMemberId) return false
          return matches(m)
        })

  /** Cells filed under no region at all. Should be empty; rendered if not. */
  const visibleUnfiled =
    scope === 'all' || scope === 'unfiled' ? cells.filter((c) => !c.regionId && matches(c)) : []

  /*
   * A search expands the regions that contain a hit, so a search can never
   * hide its own results behind a collapsed twisty. Outside a search the
   * reader's own expansions apply, plus whichever region they are looking at.
   */
  function isExpanded(region: GroupRow): boolean {
    if (matchIds !== null && visibleCellsOf(region).length > 0) return true
    if (current?.kind === 'region' && current.id === region.id) return true
    if (current?.kind === 'cell') {
      const cell = cells.find((c) => c.id === current.id)
      if (cell?.regionId === region.id) return true
    }
    return expanded.has(region.id)
  }

  function toggleRegion(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function open(selection: Selection) {
    setSelected(selection)
    setPane('detail')
  }

  const allExpanded = visibleRegions.length > 0 && visibleRegions.every((r) => expanded.has(r.id))

  const scopes: { value: Scope; label: string; hide?: boolean }[] = [
    { value: 'all', label: 'All' },
    { value: 'regions', label: 'Regions' },
    { value: 'ministries', label: 'Ministries' },
    { value: 'noleader', label: 'No leader' },
    {
      value: 'nocell',
      label: `${data.unassignedCount.toLocaleString()} with no cell`,
      hide: data.unassignedCount === 0,
    },
    {
      value: 'unfiled',
      label: `${data.unfiledCellCount.toLocaleString()} not in a region`,
      hide: data.unfiledCellCount === 0,
    },
  ]

  return (
    /*
     * This page owns its own layout — the shell gives it the content region
     * with no padding (`isFullBleed` in `src/routes/_app.tsx`). So the
     * heading is full width, the panes reach the edges, and scrolling happens
     * inside each pane rather than on the page.
     */
    <div className="flex h-full min-h-0 flex-col">
      {/*
       * Stacked on a phone, side by side from `lg`. Beside the button the
       * blurb is squeezed into a seven-line column that eats a third of the
       * screen before a single region is visible; at full width it is four.
       */}
      <header className="flex flex-col gap-3 border-b px-5 py-4 sm:px-7 sm:py-5 lg:flex-row lg:items-start lg:justify-between lg:gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="hidden font-display text-2xl font-light tracking-tight lg:block">
            Regions, cells &amp; ministries
          </h1>
          {/*
           * None of these is about who may take attendance. Anybody on staff
           * can mark anybody present, whatever cell they are in and whether
           * they are in one at all. This hierarchy is pastoral care: who
           * notices, and who notices that *they* did not notice.
           */}
          <p className="max-w-[78ch] text-sm text-muted-foreground lg:mt-1.5">
            A <span className="font-medium text-foreground">cell</span> is who shepherds a member —
            each person belongs to one. A{' '}
            <span className="font-medium text-foreground">region</span> groups cells, and its leader
            is who follows up with cell leaders. Ministries are how people serve, and can overlap.
          </p>
        </div>
        <Button onClick={() => setCreating({ type: 'region' })} className="shrink-0 self-start">
          <Plus className="size-4" />
          New region
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* ---------------- list ---------------- */}
        <div
          className={`${pane === 'detail' ? 'hidden lg:flex' : 'flex'} min-h-0 flex-1 flex-col bg-muted/20 lg:w-[21rem] lg:flex-none lg:border-r`}
        >
          <div className="shrink-0 space-y-2.5 border-b p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id={searchId}
                type="search"
                autoComplete="off"
                className="h-10 pl-9"
                placeholder="Search regions, cells, ministries, leaders"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {/* Horizontal scroll rather than wrap: a wrapping row of six chips
                is three lines tall on a phone and pushes the list off-screen. */}
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {scopes
                .filter((s) => !s.hide)
                .map((s) => (
                  <Chip
                    key={s.value}
                    pressed={scope === s.value}
                    onClick={() => setScope(s.value)}
                    tone={s.value === 'nocell' || s.value === 'unfiled' ? 'alert' : 'default'}
                  >
                    {s.label}
                  </Chip>
                ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {visibleRegions.length === 0 &&
            visibleMinistries.length === 0 &&
            visibleUnfiled.length === 0 ? (
              <p className="px-4 py-12 text-center text-sm text-muted-foreground">
                {query.trim() === '' ? 'Nothing here yet.' : `Nothing matches “${query.trim()}”.`}
              </p>
            ) : null}

            {visibleRegions.length > 0 || scope === 'all' || scope === 'regions' ? (
              <SectionHeading
                title="Regions"
                count={visibleRegions.length}
                action={
                  visibleRegions.length > 0 ? (
                    <button
                      type="button"
                      className="text-xs font-semibold text-primary"
                      onClick={() =>
                        setExpanded(
                          allExpanded ? new Set() : new Set(visibleRegions.map((r) => r.id)),
                        )
                      }
                    >
                      {allExpanded ? 'Collapse all' : 'Expand all'}
                    </button>
                  ) : null
                }
                onAdd={() => setCreating({ type: 'region' })}
              />
            ) : null}

            {visibleRegions.map((region) => {
              const isOpen = isExpanded(region)
              const kids = visibleCellsOf(region)
              return (
                <div key={region.id}>
                  <div
                    className={`flex items-stretch border-b last:border-b-0 ${
                      current?.kind === 'region' && current.id === region.id
                        ? 'bg-primary/10 shadow-[inset_3px_0_0_var(--primary)]'
                        : ''
                    }`}
                  >
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${region.name}`}
                      onClick={() => toggleRegion(region.id)}
                      className="ml-1.5 grid size-7 shrink-0 place-items-center self-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <ChevronRight
                        className={`size-3.5 transition-transform ${isOpen ? 'rotate-90' : ''}`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => open({ kind: 'region', id: region.id })}
                      className="flex min-w-0 flex-1 items-center gap-2 py-2.5 pr-3 pl-1 text-left"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium">{region.name}</span>
                          {region.isUnassignedBucket ? <BuiltIn /> : null}
                          {!region.isActive ? <Archived /> : null}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {region.cellCount.toLocaleString()}{' '}
                          {region.cellCount === 1 ? 'cell' : 'cells'} ·{' '}
                          {region.leaderName ?? <span className="text-destructive">No leader</span>}
                        </span>
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {region.memberCount.toLocaleString()}
                      </span>
                    </button>
                  </div>

                  {isOpen ? (
                    kids.length === 0 ? (
                      <p className="border-b py-3 pr-3 pl-10 text-xs text-muted-foreground">
                        No cells in this region yet.
                      </p>
                    ) : (
                      kids.map((cell) => (
                        <ListRow
                          key={cell.id}
                          indent
                          current={current?.kind === 'cell' && current.id === cell.id}
                          onClick={() => open({ kind: 'cell', id: cell.id })}
                          dot={cell.leaderMemberId ? 'ok' : 'none'}
                          name={cell.name}
                          italic={cell.isUnassignedBucket}
                          badges={!cell.isActive ? <Archived /> : null}
                          meta={`${cell.leaderName ?? 'No leader'} · ${cell.memberCount.toLocaleString()} ${
                            cell.memberCount === 1 ? 'member' : 'members'
                          }`}
                        />
                      ))
                    )
                  ) : null}
                </div>
              )
            })}

            {visibleUnfiled.length > 0 ? (
              <>
                <SectionHeading title="Cells in no region" count={visibleUnfiled.length} />
                {visibleUnfiled.map((cell) => (
                  <ListRow
                    key={cell.id}
                    current={current?.kind === 'cell' && current.id === cell.id}
                    onClick={() => open({ kind: 'cell', id: cell.id })}
                    dot={cell.leaderMemberId ? 'ok' : 'none'}
                    name={cell.name}
                    meta={`${cell.leaderName ?? 'No leader'} · ${cell.memberCount.toLocaleString()} ${
                      cell.memberCount === 1 ? 'member' : 'members'
                    }`}
                  />
                ))}
              </>
            ) : null}

            {visibleMinistries.length > 0 || scope === 'all' || scope === 'ministries' ? (
              <SectionHeading
                title="Ministries"
                count={visibleMinistries.length}
                onAdd={() => setCreating({ type: 'ministry' })}
              />
            ) : null}
            {visibleMinistries.map((m) => (
              <ListRow
                key={m.id}
                current={current?.kind === 'ministry' && current.id === m.id}
                onClick={() => open({ kind: 'ministry', id: m.id })}
                name={m.name}
                badges={!m.isActive ? <Archived /> : null}
                meta={`${m.leaderName ?? 'No leader'} · ${m.memberCount.toLocaleString()} serving`}
              />
            ))}
          </div>
        </div>

        {/* ---------------- detail ---------------- */}
        <div
          className={`${pane === 'detail' ? 'block' : 'hidden lg:block'} min-h-0 min-w-0 flex-1 overflow-y-auto`}
        >
          {current ? (
            <Detail
              selection={current}
              groups={data.groups}
              onBack={() => setPane('list')}
              onEdit={setEditing}
              onReassign={setReassigning}
              onToggleActive={onToggleActive}
              onDelete={onDelete}
              onAddCell={(regionId) => setCreating({ type: 'cell', regionId })}
              onOpen={open}
            />
          ) : (
            <p className="px-6 py-16 text-center text-sm text-muted-foreground">
              No regions yet. Create one and its cells will live under it.
            </p>
          )}
        </div>
      </div>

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

/* ---------------------------------------------------------------- bits --- */

function Chip({
  pressed,
  onClick,
  children,
  tone = 'default',
}: {
  pressed: boolean
  onClick: () => void
  children: React.ReactNode
  tone?: 'default' | 'alert'
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`shrink-0 rounded-full border px-3 py-1.5 text-xs whitespace-nowrap transition-colors ${
        pressed
          ? 'border-primary bg-primary font-medium text-primary-foreground'
          : tone === 'alert'
            ? 'border-destructive/35 bg-destructive/5 text-destructive'
            : 'bg-card text-muted-foreground hover:bg-accent/10'
      }`}
    >
      {children}
    </button>
  )
}

function SectionHeading({
  title,
  count,
  action,
  onAdd,
}: {
  title: string
  count: number
  action?: React.ReactNode
  onAdd?: () => void
}) {
  return (
    <div className="sticky top-0 z-[2] flex items-center gap-2 border-y bg-muted/60 px-3.5 py-2 text-[10.5px] font-semibold tracking-[0.12em] text-muted-foreground uppercase backdrop-blur">
      <span>{title}</span>
      <span className="opacity-60">{count}</span>
      <span className="ml-auto flex items-center gap-3 normal-case">{action}</span>
      {onAdd ? (
        <button
          type="button"
          className="text-xs font-semibold text-primary normal-case"
          onClick={onAdd}
        >
          + Add
        </button>
      ) : null}
    </div>
  )
}

function ListRow({
  current,
  onClick,
  name,
  meta,
  dot,
  indent = false,
  italic = false,
  badges,
}: {
  current: boolean
  onClick: () => void
  name: string
  meta: string
  dot?: 'ok' | 'none'
  indent?: boolean
  italic?: boolean
  badges?: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current}
      className={`flex w-full items-center gap-2.5 border-b px-3.5 py-2.5 text-left last:border-b-0 ${
        indent ? 'pl-9' : ''
      } ${current ? 'bg-primary/10 shadow-[inset_3px_0_0_var(--primary)]' : 'hover:bg-accent/5'}`}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full ${dot === 'ok' ? 'bg-emerald-600' : 'bg-destructive'}`}
        />
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={`truncate text-sm ${italic ? 'italic' : 'font-medium'}`}>{name}</span>
          {badges}
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">{meta}</span>
      </span>
    </button>
  )
}

const BuiltIn = () => (
  <Badge variant="outline" className="shrink-0 text-[10px]">
    Built in
  </Badge>
)
const Archived = () => (
  <Badge variant="secondary" className="shrink-0 text-[10px]">
    Archived
  </Badge>
)

function Stat({ n, label, alert = false }: { n: string; label: string; alert?: boolean }) {
  return (
    <div className="rounded-lg border bg-muted/30 px-3 py-2.5">
      <div
        className={`font-display text-xl font-normal tabular-nums ${alert ? 'text-destructive' : ''}`}
      >
        {n}
      </div>
      <div className="mt-0.5 text-[11px] text-muted-foreground">{label}</div>
    </div>
  )
}

function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="mb-2.5 flex items-center gap-2 text-[11px] font-semibold tracking-[0.11em] text-muted-foreground uppercase">
        {title}
        <span className="h-px flex-1 bg-border" />
      </h3>
      {children}
    </section>
  )
}

/* -------------------------------------------------------------- detail --- */

function Detail({
  selection,
  groups,
  onBack,
  onEdit,
  onReassign,
  onToggleActive,
  onDelete,
  onAddCell,
  onOpen,
}: {
  selection: Selection
  groups: GroupRow[]
  onBack: () => void
  onEdit: (g: GroupRow) => void
  onReassign: (g: GroupRow) => void
  onToggleActive: (g: GroupRow) => void
  onDelete: (g: GroupRow) => void
  onAddCell: (regionId: string) => void
  onOpen: (s: Selection) => void
}) {
  const group = groups.find((g) => g.id === selection.id)
  if (!group) {
    return (
      <p className="px-6 py-16 text-center text-sm text-muted-foreground">
        That one is gone. Pick another from the list.
      </p>
    )
  }

  const cells = groups.filter((g) => g.type === 'cell' && g.regionId === group.id)
  /* The built-in bucket is shown here only when somebody is actually in it. */
  const realCells = cells.filter((c) => !c.isUnassignedBucket || c.memberCount > 0)
  const unled = realCells.filter((c) => !c.leaderMemberId).length

  return (
    <div className="p-5 lg:p-7">
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to the list"
          className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
        >
          <ChevronLeft className="size-4.5" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-2xl font-light tracking-tight">{group.name}</h2>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {group.type === 'region' ? (
              <>
                Region ·{' '}
                {group.leaderName ? (
                  <>led by {group.leaderName}</>
                ) : (
                  <span className="text-destructive">no leader named</span>
                )}
              </>
            ) : group.type === 'cell' ? (
              <>
                Cell in{' '}
                <span className="font-medium text-foreground">
                  {group.regionName ?? 'no region'}
                </span>{' '}
                ·{' '}
                {group.leaderName ? (
                  <>led by {group.leaderName}</>
                ) : (
                  <span className="text-destructive">no leader — nobody marks this roll</span>
                )}
              </>
            ) : (
              <>Ministry · church-wide, so it spans every region</>
            )}
          </p>
        </div>
        {group.isUnassignedBucket ? null : (
          <Button variant="outline" size="sm" onClick={() => onEdit(group)} className="shrink-0">
            <Pencil className="size-4" />
            Edit
          </Button>
        )}
      </div>

      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {group.type === 'region' ? (
          <>
            <Stat n={group.cellCount.toLocaleString()} label="Cells" />
            <Stat n={group.memberCount.toLocaleString()} label="Members" />
            <Stat n={unled.toLocaleString()} label="Without a leader" alert={unled > 0} />
            <Stat n={group.isActive ? 'Active' : 'Archived'} label="Status" />
          </>
        ) : (
          <>
            <Stat
              n={group.memberCount.toLocaleString()}
              label={group.type === 'cell' ? 'Members' : 'Serving'}
            />
            <Stat n={group.leaderName ? '1' : '0'} label="Leader" alert={!group.leaderName} />
            <Stat n={group.isActive ? 'Active' : 'Archived'} label="Status" />
            <Stat n={group.type === 'cell' ? (group.regionName ?? '—') : 'All'} label="Region" />
          </>
        )}
      </div>

      {group.type === 'region' ? (
        <DetailSection title="Cells in this region">
          {realCells.length === 0 ? (
            <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
              No cells here yet. A region with no cells collects nobody.
            </p>
          ) : (
            <ul className="divide-y rounded-xl border">
              {realCells.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => onOpen({ kind: 'cell', id: c.id })}
                    className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left hover:bg-accent/5"
                  >
                    <span
                      aria-hidden="true"
                      className={`size-1.5 shrink-0 rounded-full ${
                        c.leaderMemberId ? 'bg-emerald-600' : 'bg-destructive'
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className={`block truncate text-sm ${c.isUnassignedBucket ? 'italic' : 'font-medium'}`}
                      >
                        {c.name}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {c.leaderName ?? 'No leader'} · {c.memberCount.toLocaleString()}{' '}
                        {c.memberCount === 1 ? 'member' : 'members'}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DetailSection>
      ) : (
        <DetailSection title="Details">
          <dl className="divide-y rounded-xl border text-sm">
            <div className="flex gap-3 px-3.5 py-2.5">
              <dt className="w-28 shrink-0 text-xs text-muted-foreground">Leader</dt>
              <dd className="min-w-0 flex-1">
                {group.leaderName ?? (
                  <Badge variant="outline" className="border-destructive/40 text-destructive">
                    Nobody named
                  </Badge>
                )}
              </dd>
            </div>
            {group.type === 'cell' ? (
              <div className="flex gap-3 px-3.5 py-2.5">
                <dt className="w-28 shrink-0 text-xs text-muted-foreground">Region</dt>
                <dd className="min-w-0 flex-1">{group.regionName ?? 'Not in a region'}</dd>
              </div>
            ) : (
              <div className="flex gap-3 px-3.5 py-2.5">
                <dt className="w-28 shrink-0 text-xs text-muted-foreground">Attendance</dt>
                <dd className="min-w-0 flex-1 text-muted-foreground">
                  Never — a ministry does not mark a roll. That is the cell’s job.
                </dd>
              </div>
            )}
            <div className="flex gap-3 px-3.5 py-2.5">
              <dt className="w-28 shrink-0 text-xs text-muted-foreground">Notes</dt>
              <dd className="min-w-0 flex-1">
                {group.description ?? <span className="text-muted-foreground">None</span>}
              </dd>
            </div>
          </dl>
        </DetailSection>
      )}

      {group.isUnassignedBucket ? (
        <p className="mt-6 text-xs leading-relaxed text-muted-foreground">
          Built in.{' '}
          {group.type === 'region'
            ? 'Cells nobody has filed yet'
            : 'Everyone in this region with no real cell'}{' '}
          sits here, so the gap stays visible instead of making them quietly absent every week. The
          app looks it up by flag, so it cannot be renamed, archived or deleted.
        </p>
      ) : (
        <div className="mt-6 flex flex-wrap gap-2">
          {group.type === 'region' ? (
            <Button size="sm" onClick={() => onAddCell(group.id)}>
              <Plus className="size-4" />
              Add a cell
            </Button>
          ) : null}
          {group.type === 'cell' && group.memberCount > 0 ? (
            <Button variant="outline" size="sm" onClick={() => onReassign(group)}>
              <ArrowRightLeft className="size-4" />
              Move everyone out
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={() => onEdit(group)}>
            <UserRound className="size-4" />
            {group.leaderName ? 'Change leader' : 'Name a leader'}
          </Button>
          <Button variant="outline" size="sm" onClick={() => onToggleActive(group)}>
            {group.isActive ? (
              <Archive className="size-4" />
            ) : (
              <ArchiveRestore className="size-4" />
            )}
            {group.isActive ? 'Archive' : 'Restore'}
          </Button>
          {group.memberCount === 0 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onDelete(group)}
              className="border-destructive/35 text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="size-4" />
              Delete
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------- dialogs --- */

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
