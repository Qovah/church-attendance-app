// oxlint-disable react/no-unstable-nested-components -- These are TanStack
// Table `cell` renderers inside a `useMemo([])`, not components recreated each
// render. The rule cannot see that the column array is stable.
/**
 * The member directory.
 *
 * TanStack Table v9 notes, because v9 is a rewrite and every recipe online is
 * still v8 — these were verified against the shipped types, not remembered:
 *
 *  - `features` is a required object, and each feature's row-model slot is
 *    SEPARATE from the feature flag. `rowSortingFeature` without
 *    `sortedRowModel` compiles, updates state, moves the arrow in the header —
 *    and sorts nothing. Same for filtering and pagination.
 *  - It is `table.state`, not `table.getState()`.
 *  - `row.getVisibleCells()` only exists with `columnVisibilityFeature`
 *    registered. `getAllCells()` is the core one.
 *  - Named filter and sort functions must be registered in `filterFns` /
 *    `sortFns` or they are silently skipped.
 *  - The default filter for a string column is SUBSTRING matching, so a
 *    "Status: Active" dropdown would also match "Inactive". Hence the explicit
 *    `filterFn: 'equals'` on every select filter below.
 */
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import {
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_equals,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_text,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  Search,
  TriangleAlert,
  UserPlus,
} from 'lucide-react'
import { useMemo, useState } from 'react'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { AddMembersDialog } from '@/components/add-members-dialog'
import { saveBase64File } from '@/lib/download'
import { formatPhoneForDisplay } from '@/lib/phone'
import { membersQueryOptions } from '@/lib/queries/members'
import { createSearcher } from '@/lib/search'
import { type MemberListRow, assignMembersToCell, downloadMembersCsv } from '@/lib/server/members'
import { qualifiedCellName } from '@/lib/groups'

export const Route = createFileRoute('/_app/members/')({
  loader: ({ context }) => context.queryClient.query(membersQueryOptions),
  component: MembersPage,
})

const ALL = '__all__'

/**
 * The directory's default: everybody except visitors.
 *
 * A visitor is somebody who came once and has not joined. They are not part of
 * the membership, so they do not belong in the list that is read as "who we
 * have" — but they must stay reachable, hence an explicit option rather than
 * dropping them from the query. "All stages" still shows everyone.
 */
const NOT_VISITOR = '__not_visitor__'

const STAGE_LABELS: Record<string, string> = {
  first_timer: 'First timer',
  visitor: 'Visitor',
  regular: 'Regular',
  member: 'Member',
}

const STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  inactive: 'Inactive',
  relocated: 'Relocated',
  deceased: 'Deceased',
}

/*
 * Defined at module scope so the reference is stable. An inline object here
 * rebuilds every row model on every render — with ~1,000 rows that is the
 * difference between a responsive search box and a janky one.
 */
const features = tableFeatures({
  columnFilteringFeature,
  rowSortingFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  /*
   * `stage` wraps `equals` so one dropdown can express both "exactly this
   * stage" and "every stage but visitor". A named filter function must be
   * registered here or v9 skips it silently (see the note at the top).
   */
  filterFns: {
    equals: filterFn_equals,
    stage: (row, columnId, filterValue) =>
      filterValue === NOT_VISITOR
        ? row.getValue(columnId) !== 'visitor'
        : row.getValue(columnId) === filterValue,
  },
  sortFns: { text: sortFn_text },
})

const helper = createColumnHelper<typeof features, MemberListRow>()

function MembersPage() {
  const { data } = useSuspenseQuery(membersQueryOptions)
  const queryClient = useQueryClient()
  const { session } = Route.useRouteContext()

  /*
   * UX only. `importMembers` checks the same capability itself, because a
   * server function is a publicly POST-able endpoint — this just keeps a
   * button out of the way of people who cannot use it.
   */
  const mayExport = session.permissions.includes('reports.export')
  const csv = useMutation({
    mutationFn: () => downloadMembersCsv(),
    onSuccess: (result) => saveBase64File(result.base64, result.filename, 'text/csv;charset=utf-8'),
    onError: (e: Error) => toast.error(e.message),
  })
  const mayBulkAdd = session.permissions.includes('ai.members_import')

  const [selectedIds, setSelectedIds] = useState<Record<string, true>>({})
  const [assigning, setAssigning] = useState(false)
  const [search, setSearch] = useState('')

  /*
   * Search runs *outside* the table, against the shared ranked matcher, and
   * the table is handed the rows that survived.
   *
   * Not a `globalFilterFn`, for two reasons. A filter function is called once
   * per row and sees only that row, so it cannot express "fall back to fuzzy
   * matching only if nothing matched exactly" — that decision needs the whole
   * set. And the table's own default was plain substring matching, which is
   * the bug: `%ama mensah%` never found `Ama Kwesi Mensah`.
   *
   * Deliberately kept here: ordering stays whatever column the user sorted by.
   * This is a table with sortable headers, so relevance order would fight the
   * control the user just used. The segment picker and the attendance list are
   * flat result lists and do rank by relevance. Matching is identical in all
   * three; only the ordering differs, and it differs because the surface does.
   */
  const searcher = useMemo(
    () =>
      createSearcher(data.members, (row) => ({
        name: row.displayName,
        cellName: row.cellName,
        extra: STAGE_LABELS[row.membershipStage] ?? row.membershipStage,
        /*
         * Redacted exactly as the table redacts it: `phoneE164` is absent for
         * anyone without `members.read.phone`, so they cannot search a number
         * they cannot see. Matching on a hidden column would turn the search
         * box into an oracle — type a full number, see which row survives.
         */
        phoneDisplay:
          data.canSeeContacts && row.phoneE164 ? formatPhoneForDisplay(row.phoneE164) : null,
      })),
    [data.members, data.canSeeContacts],
  )

  const rows = useMemo(
    () => (search.trim() === '' ? data.members : searcher(search)),
    [searcher, search, data.members],
  )

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor('displayName', {
          header: 'Name',
          sortFn: 'text',
          cell: (ctx) => (
            <Link
              to="/members/$memberId"
              params={{ memberId: ctx.row.original.id }}
              className="font-medium underline-offset-4 hover:underline"
            >
              {ctx.getValue()}
            </Link>
          ),
        }),
        helper.accessor((row) => row.cellName ?? 'Unassigned', {
          id: 'cell',
          header: 'Cell',
          filterFn: 'equals',
          cell: (ctx) => {
            const value = ctx.getValue()
            return value === 'Unassigned' ? (
              <span className="text-muted-foreground">Unassigned</span>
            ) : (
              value
            )
          },
        }),
        helper.accessor('membershipStage', {
          header: 'Stage',
          filterFn: 'stage',
          cell: (ctx) => STAGE_LABELS[ctx.getValue()] ?? ctx.getValue(),
        }),
        helper.accessor('status', {
          header: 'Status',
          filterFn: 'equals',
          cell: (ctx) => {
            const value = ctx.getValue()
            return value === 'active' ? (
              <span className="text-muted-foreground">Active</span>
            ) : (
              <Badge variant="secondary">{STATUS_LABELS[value] ?? value}</Badge>
            )
          },
        }),
        helper.accessor((row) => row.phoneE164 ?? '', {
          id: 'phone',
          header: 'Phone',
          cell: (ctx) => {
            const value = ctx.getValue()
            return value ? (
              <span className="tabular-nums">{formatPhoneForDisplay(value)}</span>
            ) : (
              <span className="text-muted-foreground">—</span>
            )
          },
        }),
      ]),
    [],
  )

  // Contact details never arrive for a group_leader, so don't draw the column.
  const visibleColumns = useMemo(
    () => (data.canSeeContacts ? columns : columns.filter((c) => c.id !== 'phone')),
    [columns, data.canSeeContacts],
  )

  const table = useTable({
    features,
    columns: visibleColumns,
    data: rows,
    getRowId: (row) => row.id,
    state: { rowSelection: selectedIds },
    onRowSelectionChange: (updater) =>
      setSelectedIds((prev) => (typeof updater === 'function' ? updater(prev) : updater)),
    initialState: {
      pagination: { pageIndex: 0, pageSize: 25 },
      /* Visitors are hidden until somebody asks for them. */
      columnFilters: [{ id: 'membershipStage', value: NOT_VISITOR }],
    },
    enableMultiSort: false,
  })

  const assignMutation = useMutation({
    mutationFn: (cellId: string) =>
      assignMembersToCell({ data: { memberIds: Object.keys(selectedIds), cellId } }),
    onSuccess: async (r) => {
      toast.success(`Moved ${r.moved} ${r.moved === 1 ? 'person' : 'people'} into ${r.cellName}`)
      setSelectedIds({})
      setAssigning(false)
      await queryClient.invalidateQueries({ queryKey: ['members'] })
      await queryClient.invalidateQueries({ queryKey: ['groups'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const selectedCount = Object.keys(selectedIds).length
  const unassignedCount = data.members.filter(
    (m) => m.cellName === null || m.cellId === null,
  ).length
  /*
   * Matched on id, not name. Every region has a cell called "Unassigned" now,
   * so a name comparison counts whoever happens to share the spelling and
   * misses nothing only by luck.
   */
  const bucketIds = new Set(data.cells.filter((c) => c.isUnassignedBucket).map((c) => c.id))
  const inBucket = data.members.filter((m) => m.cellId && bucketIds.has(m.cellId)).length

  // `getRowCount()` is the count after filtering; `rows.length` is just this page.
  const filteredCount = table.getRowCount()

  return (
    <div className="mx-auto w-full max-w-6xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="hidden lg:block font-display text-3xl font-light">Members</h1>
          <p className="lg:mt-1.5 text-sm text-muted-foreground">
            {data.members.length.toLocaleString()} on the roll
            {filteredCount !== data.members.length
              ? ` · ${filteredCount.toLocaleString()} matching`
              : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {mayExport ? (
            <Button
              variant="outline"
              onClick={() => csv.mutate()}
              disabled={csv.isPending}
              title="Export the complete member directory as Excel"
            >
              <Download className="size-4" />
              {csv.isPending ? 'Exporting…' : 'Export members Excel'}
            </Button>
          ) : null}
          {mayBulkAdd ? (
            <AddMembersDialog
              cells={data.cells}
              onImported={() => queryClient.invalidateQueries({ queryKey: ['members'] })}
            />
          ) : null}
          <Button asChild>
            <Link to="/members/new">
              <UserPlus className="size-4" />
              Add a member
            </Link>
          </Button>
        </div>
      </header>

      {inBucket + unassignedCount > 0 ? (
        <div className="mt-6 flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3.5">
          <TriangleAlert className="mt-0.5 size-5 shrink-0 text-destructive" />
          <div className="text-sm">
            <p className="font-medium">
              {(inBucket + unassignedCount).toLocaleString()} people do not belong to a cell.
            </p>
            {/*
             * Says what a missing cell actually costs, which is follow-up —
             * not attendance. The old wording claimed "nobody marks them, so
             * they read as absent every week", and that is not true: marking
             * is never cell-scoped, precisely so the people in no cell stay
             * markable (see src/lib/server/attendance.ts). What they lack is
             * somebody whose job it is to notice they stopped coming.
             *
             * Ministries are deliberately not mentioned as a substitute: a
             * ministry is overlapping segmentation and owns nothing, so
             * being in the choir does not give anyone a cell leader watching
             * for them (ARCHITECTURE.md §4.3).
             */}
            <p className="mt-0.5 text-muted-foreground">
              Nobody is responsible for checking on them when they stop coming. Tick them below and
              use “Move to cell”.
            </p>
          </div>
        </div>
      ) : null}

      {/* Filters */}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="relative w-full flex-none sm:min-w-[16rem] sm:flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              data.canSeeContacts ? 'Search by name, cell or number…' : 'Search by name or cell…'
            }
            className="h-11 pl-9"
            aria-label="Search members by name, cell or number"
          />
        </div>

        <FilterSelect
          label="Cell"
          value={(table.getColumn('cell')?.getFilterValue() as string | undefined) ?? ALL}
          onChange={(v) => table.getColumn('cell')?.setFilterValue(v === ALL ? undefined : v)}
          options={[...new Set(data.members.map((m) => m.cellName ?? 'Unassigned'))]
            .toSorted()
            .map((name) => ({ value: name, label: name }))}
        />

        <FilterSelect
          label="Stage"
          value={
            (table.getColumn('membershipStage')?.getFilterValue() as string | undefined) ?? ALL
          }
          onChange={(v) =>
            table.getColumn('membershipStage')?.setFilterValue(v === ALL ? undefined : v)
          }
          options={[
            { value: NOT_VISITOR, label: 'All stages except visitors' },
            ...Object.entries(STAGE_LABELS).map(([value, label]) => ({ value, label })),
          ]}
        />

        <FilterSelect
          label="Status"
          value={(table.getColumn('status')?.getFilterValue() as string | undefined) ?? ALL}
          onChange={(v) => table.getColumn('status')?.setFilterValue(v === ALL ? undefined : v)}
          options={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))}
        />
      </div>

      {/* Bulk action bar — only once something is ticked. */}
      {selectedCount > 0 ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
          <p className="text-sm font-medium">{selectedCount.toLocaleString()} selected</p>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSelectedIds({})}>
              Clear
            </Button>
            <Button size="sm" onClick={() => setAssigning(true)}>
              Move to cell
            </Button>
          </div>
        </div>
      ) : null}

      <div className="mt-4 overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                <TableHead className="w-10">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--primary)]"
                    aria-label="Select every matching member"
                    checked={table.getIsAllRowsSelected()}
                    ref={(el) => {
                      if (el) el.indeterminate = table.getIsSomeRowsSelected()
                    }}
                    onChange={table.getToggleAllRowsSelectedHandler()}
                  />
                </TableHead>
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted()
                  return (
                    <TableHead key={header.id}>
                      {header.isPlaceholder ? null : header.column.getCanSort() ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="inline-flex items-center gap-1.5 font-medium hover:text-foreground"
                        >
                          <table.FlexRender header={header} />
                          {sorted === 'asc' ? (
                            <ArrowUp className="size-3.5" />
                          ) : sorted === 'desc' ? (
                            <ArrowDown className="size-3.5" />
                          ) : null}
                        </button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </TableHead>
                  )
                })}
              </TableRow>
            ))}
          </TableHeader>

          <TableBody>
            {table.getRowModel().rows.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={visibleColumns.length + 1}
                  className="py-12 text-center text-sm text-muted-foreground"
                >
                  Nobody matches that.
                </TableCell>
              </TableRow>
            ) : (
              table.getRowModel().rows.map((row) => (
                <TableRow key={row.id} data-state={row.getIsSelected() ? 'selected' : undefined}>
                  <TableCell>
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--primary)]"
                      aria-label={`Select ${row.original.displayName}`}
                      checked={row.getIsSelected()}
                      onChange={row.getToggleSelectedHandler()}
                    />
                  </TableCell>
                  {row.getAllCells().map((cell) => (
                    <TableCell key={cell.id}>
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Page {table.state.pagination.pageIndex + 1} of {Math.max(table.getPageCount(), 1)}
        </p>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
          >
            <ChevronLeft className="size-4" />
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
          >
            Next
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>

      {assigning ? (
        <Dialog open onOpenChange={(open) => !open && setAssigning(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Move {selectedCount.toLocaleString()} into a cell</DialogTitle>
              <DialogDescription>
                They will be grouped under that cell in reports and follow-up. It does not change
                who checks them in — that is whoever is on registration.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-4">
              <Label htmlFor="target-cell">Cell</Label>
              <Select onValueChange={(v) => assignMutation.mutate(v)}>
                <SelectTrigger id="target-cell" className="w-full">
                  <SelectValue placeholder="Pick a cell" />
                </SelectTrigger>
                <SelectContent>
                  {data.cells.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {qualifiedCellName(c.name, c.regionName)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {data.cells.length <= 1 ? (
                <p className="text-xs text-destructive">
                  There are no real cells yet — create them under Cells &amp; Ministries first.
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setAssigning(false)}>
                Cancel
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-11 w-auto min-w-[9rem]" aria-label={`Filter by ${label}`}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>
          All {label.toLowerCase() === 'status' ? 'statuses' : `${label.toLowerCase()}s`}
        </SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
