import { AttendanceAiDialog } from '@/components/attendance-ai-dialog'
import { BackLink } from '@/components/back-link'
/**
 * The screen that has to work on a Sunday morning.
 *
 * Design constraints that drove this, all of them from the real deployment
 * rather than taste:
 *
 *  - **One tap marks.** No save button, no multi-select-then-confirm. A tap
 *    toggles presence and is sent immediately.
 *  - **Taps are batched, not debounced away.** Marking is bursty — somebody
 *    reads out eight names in ten seconds. Each tap updates the screen
 *    instantly and joins a 400 ms outbound batch, so eight taps cost one
 *    request. On a bad connection that is the difference between usable and
 *    not.
 *  - **The screen never lies about what is saved.** The optimistic state is
 *    kept separately from the server's, and the pinned count comes from the
 *    server's reply. A failed batch rolls its own members back and says so.
 *  - **The whole roster is searchable, not just a cell.** Most of this roster
 *    belongs to no cell, so a cell-scoped list would make those people
 *    unmarkable. The cell filter narrows; it never gates.
 *  - **The list is virtualised.** ~900 rows of real DOM stutters badly on the
 *    cheap Android phones this will actually run on.
 */
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Check, ChevronLeft, Clock, Loader2, LockOpen, Search, Undo2, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
import { filterRosterPresence, rosterPresence } from '@/lib/attendance-roster'
import { formatServiceDate } from '@/lib/dates'
import { attendanceSessionQueryOptions } from '@/lib/queries/attendance'
import { cellRollsQueryOptions } from '@/lib/queries/cell-rolls'
import { completeCellRoll, reopenCellRoll } from '@/lib/server/cell-rolls'
import { createSearcher } from '@/lib/search'
import {
  type AttendanceRosterRow,
  approveClosureInPerson,
  closeService,
  markAttendance,
  reopenService,
  submitForApproval,
  withdrawClosureRequest,
} from '@/lib/server/attendance'

export const Route = createFileRoute('/_app/attendance/$serviceId')({
  loader: ({ context, params }) =>
    context.queryClient.query(attendanceSessionQueryOptions(params.serviceId)),
  component: MarkAttendancePage,
})

const ROW_HEIGHT = 68
/** Long enough to collect a burst of taps, short enough to feel immediate. */
const BATCH_MS = 400

type Pending = { present: Set<string>; absent: Set<string> }

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  const first = parts[0]?.[0] ?? '?'
  const last = parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : ''
  return (first + last).toUpperCase()
}

function MarkAttendancePage() {
  const { serviceId } = Route.useParams()
  const { session } = Route.useRouteContext()
  const options = attendanceSessionQueryOptions(serviceId)
  const { data } = useSuspenseQuery(options)
  const queryClient = useQueryClient()

  const [query, setQuery] = useState('')
  const [presentOnly, setPresentOnly] = useState(false)
  const [cellFilter, setCellFilter] = useState<string | null>(null)
  const [closeOpen, setCloseOpen] = useState(false)
  const [approveOpen, setApproveOpen] = useState(false)

  /**
   * Whether the header is folded down to just the search box.
   *
   * On a phone with the keyboard up there is about 350px of visible page. The
   * full header — back link, service name and date, the register/count/close
   * row, search, the status chips and the cell chips — is most of that, so
   * searching for somebody showed the keyboard, the filters, and none of the
   * people. Which is the one thing the screen is for.
   *
   * So while the search box has focus (or has something in it) everything
   * above it folds away on small screens. Desktop is untouched: there is no
   * keyboard eating the viewport there, and collapsing on focus would just be
   * a jolt.
   */
  const [searchFocused, setSearchFocused] = useState(false)
  const condensed = searchFocused || query.trim().length > 0

  /*
   * Unfolding is delayed, and that delay is doing real work.
   *
   * Blur fires on pointer-down. Expanding the header right then moves the list
   * down between the finger landing and the tap completing, so the tap marks
   * the person *above* the one aimed at — a wrong attendance record, entered
   * silently. Waiting lets the click land against the layout it was aimed at.
   * A non-empty query keeps it folded anyway, so this only covers the case of
   * blurring an empty box.
   */
  const unfoldTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => void (unfoldTimer.current && clearTimeout(unfoldTimer.current)), [])

  /**
   * Taps not yet acknowledged by the server, kept apart from server state so
   * a refetch mid-burst cannot resurrect a row the user just toggled.
   */
  const [optimistic, setOptimistic] = useState<Map<string, boolean>>(new Map())
  const [inFlight, setInFlight] = useState(0)

  /* The outbound queue, in refs so a tap never re-renders the whole list. */
  const queued = useRef<Pending>({ present: new Set(), absent: new Set() })
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const closed = Boolean(data.service.closedAt)
  /** Submitted and waiting on an approver. */
  const awaitingApproval = !closed && Boolean(data.service.closureRequestedAt)
  /*
   * A roll waiting for approval is frozen for everybody, including an
   * administrator — the approver has to be approving the figures they were
   * shown. The way to change it is to withdraw the request, not to edit
   * underneath it. The server enforces this too; this only keeps the rows from
   * looking tappable.
   */
  const locked = (closed && !data.canAmend) || awaitingApproval
  const submittedByMe = data.service.closureRequestedByMe

  const flush = useCallback(async () => {
    timer.current = null
    const batch = queued.current
    queued.current = { present: new Set(), absent: new Set() }

    const jobs: { ids: string[]; present: boolean }[] = []
    if (batch.present.size > 0) jobs.push({ ids: [...batch.present], present: true })
    if (batch.absent.size > 0) jobs.push({ ids: [...batch.absent], present: false })
    if (jobs.length === 0) return

    setInFlight((n) => n + jobs.length)
    for (const job of jobs) {
      try {
        await markAttendance({
          data: {
            serviceId,
            memberIds: job.ids,
            present: job.present,
            viaGroupId: cellFilter,
          },
        })
      } catch (error) {
        /*
         * Roll back only this batch's members, and only where the user has not
         * since tapped them again — otherwise a late failure would stomp a
         * newer decision.
         */
        setOptimistic((prev) => {
          const next = new Map(prev)
          for (const id of job.ids) {
            if (next.get(id) === job.present) next.delete(id)
          }
          return next
        })
        toast.error(error instanceof Error ? error.message : 'Could not save those taps.', {
          description: `${job.ids.length} ${job.ids.length === 1 ? 'person' : 'people'} not saved. Tap again to retry.`,
        })
      } finally {
        setInFlight((n) => n - 1)
      }
    }

    /*
     * Re-read once the burst has settled, then drop the optimistic overlay for
     * anything the server now agrees with.
     */
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['attendance', serviceId] }),
      queryClient.invalidateQueries({ queryKey: ['members'] }),
      queryClient.invalidateQueries({ queryKey: ['member'] }),
    ])
  }, [cellFilter, queryClient, serviceId])

  /* Don't leave a queued batch behind on navigation. */
  useEffect(() => {
    return () => {
      if (timer.current) {
        clearTimeout(timer.current)
        void flush()
      }
    }
  }, [flush])

  const toggle = useCallback(
    (member: AttendanceRosterRow, currentlyPresent: boolean) => {
      if (locked) return
      const next = !currentlyPresent

      setOptimistic((prev) => new Map(prev).set(member.id, next))

      const q = queued.current
      /* A tap that undoes a queued tap cancels it rather than sending both. */
      if (next) {
        q.absent.delete(member.id)
        q.present.add(member.id)
      } else {
        q.present.delete(member.id)
        q.absent.add(member.id)
      }

      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => void flush(), BATCH_MS)
    },
    [flush, locked],
  )

  /** Server truth with unacknowledged taps laid over the top. */
  const isPresent = useCallback(
    (row: AttendanceRosterRow) => rosterPresence(row, optimistic),
    [optimistic],
  )

  const presentCount = useMemo(() => {
    let n = 0
    for (const row of data.roster) if (isPresent(row)) n += 1
    return n
  }, [data.roster, isPresent])

  /*
   * The cell filter narrows the set *before* searching, so ranking only ever
   * orders rows the leader is actually looking at. Tokenised once per roster
   * (and per filter change), never per keystroke — this list is ~1,000 rows on
   * whatever Android phone the leader owns.
   */
  const searcher = useMemo(() => {
    const pool = cellFilter ? data.roster.filter((r) => r.cellId === cellFilter) : data.roster
    return createSearcher(pool, (r) => ({ name: r.displayName }))
  }, [data.roster, cellFilter])

  /*
   * Ranked and token-wise, not a substring: `%ama mensah%` never matched
   * `Ama Kwesi Mensah`, and this roster is full of middle names, titles
   * ("Ps Daniel Kwesi Konde Zah") and reversed name order. See §13.11.
   */
  const visible = useMemo(
    () => filterRosterPresence(searcher(query), presentOnly, optimistic),
    [searcher, query, presentOnly, optimistic],
  )

  // The shell, not window, owns scrolling. Measure the list in that scroller's
  // coordinate system, including header changes and mobile viewport resizing.
  const headerRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [listLayout, setListLayout] = useState({ scrollMargin: 0, scrollPaddingStart: 0 })
  const getScrollElement = useCallback(
    () => headerRef.current?.closest<HTMLElement>('[data-app-content]') ?? null,
    [],
  )
  useLayoutEffect(() => {
    const list = listRef.current
    const header = headerRef.current
    const scroller = getScrollElement()
    if (!list || !header || !scroller) return
    const measure = () => {
      const scrollMargin =
        list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
      const scrollPaddingStart = header.getBoundingClientRect().height
      setListLayout((previous) =>
        previous.scrollMargin === scrollMargin && previous.scrollPaddingStart === scrollPaddingStart
          ? previous
          : { scrollMargin, scrollPaddingStart },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    observer.observe(scroller)
    return () => observer.disconnect()
    /* `condensed` changes the header's height, which is the virtualizer's
       scroll margin — remeasure or the list sits under or below the header. */
  }, [getScrollElement, visible.length, closed, awaitingApproval, condensed])

  const resetListScroll = useCallback(() => {
    const scroller = getScrollElement()
    if (scroller) scroller.scrollTop = 0
  }, [getScrollElement])

  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: visible.length,
    getScrollElement,
    getItemKey: (index) => visible[index]?.id ?? index,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    ...listLayout,
  })

  /**
   * Everything that changes the roll's state invalidates the same three keys:
   * this session, the services list, and the dashboard's pending-approval
   * queue. Forgetting the third is how an approved roll stays in somebody
   * else's queue until they reload.
   */
  const refreshAll = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['attendance', serviceId] }),
      queryClient.invalidateQueries({ queryKey: ['services'] }),
      queryClient.invalidateQueries({ queryKey: ['pending-approvals'] }),
    ])
  }, [queryClient, serviceId])

  const closeMutation = useMutation({
    mutationFn: (doorHeadcount: number | null) =>
      closeService({ data: { serviceId, doorHeadcount } }),
    onSuccess: async (result) => {
      setCloseOpen(false)
      toast.success('Attendance closed', {
        description: `${result.presentCount} present out of ${result.rosterSize} active members.`,
      })
      await refreshAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const submitMutation = useMutation({
    mutationFn: (doorHeadcount: number | null) =>
      submitForApproval({ data: { serviceId, doorHeadcount } }),
    onSuccess: async (result) => {
      setCloseOpen(false)
      toast.success('Sent for approval', {
        description: `${result.presentCount} marked present. The roll is locked until someone approves it, and you can withdraw it if you need to keep marking.`,
      })
      await refreshAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const withdrawMutation = useMutation({
    mutationFn: () => withdrawClosureRequest({ data: { serviceId, note: null } }),
    onSuccess: async () => {
      toast.success('Taken out of the queue. You can keep marking.')
      await refreshAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const approveInPersonMutation = useMutation({
    mutationFn: (input: { identifier: string; password: string }) =>
      approveClosureInPerson({ data: { serviceId, ...input } }),
    onSuccess: async (result) => {
      setApproveOpen(false)
      toast.success(`Approved by ${result.approverName}`, {
        description: `${result.presentCount} present out of ${result.rosterSize} active members.`,
      })
      await refreshAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const reopenMutation = useMutation({
    mutationFn: () => reopenService({ data: { serviceId } }),
    onSuccess: async () => {
      toast.success('Reopened. Changes from here are recorded in the audit log.')
      await refreshAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="mx-auto w-full max-w-3xl">
      {/*
       * Sticky, and it carries the count AND the close button together: those
       * are the two things someone marking needs permanently in reach, and
       * keeping them in one region avoids a second pinned bar fighting the
       * app's mobile bottom nav. The negative margins let it span the full
       * width of the shell's padded main area. The negative top offsets also
       * cover its top padding when stuck, so rows cannot peek above the header.
       */}
      <header
        ref={headerRef}
        className="sticky -top-6 z-30 -mx-5 border-b bg-background px-5 pt-1 pb-4 sm:-mx-8 sm:px-8 lg:-top-10 lg:-mx-12 lg:px-12"
      >
        <div>
          {/*
           * Everything from here to the search box folds away on a phone while
           * the search box is in use — `hidden sm:block` only when condensed,
           * so a desktop user never sees the header move.
           */}
          <div className={condensed ? 'hidden sm:block' : undefined}>
            <Button asChild variant="ghost" size="sm" className="-ml-2">
              <BackLink to="/attendance">
                <ChevronLeft className="size-4" />
                Back
              </BackLink>
            </Button>

            <div className="mt-2 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
              <div className="min-w-0">
                <h1 className="font-display text-2xl font-light leading-tight">
                  {data.service.typeName}
                </h1>
                <p className="text-sm text-muted-foreground">
                  {formatServiceDate(data.service.date)}
                </p>
              </div>

              <div className="flex flex-wrap items-end gap-4">
                {!locked &&
                !closed &&
                session.permissions.includes('members.import_ai') &&
                session.permissions.includes('attendance.create') ? (
                  <AttendanceAiDialog
                    serviceId={serviceId}
                    permissions={session.permissions}
                    onSaved={refreshAll}
                  />
                ) : null}
                {session.permissions.includes('members.create') ? (
                  <Button asChild variant="outline" size="sm">
                    <Link to="/members/new" search={{ serviceId }}>
                      Register person
                    </Link>
                  </Button>
                ) : null}
                <div className="text-right">
                  <p className="font-display text-3xl font-light leading-none tabular-nums">
                    {presentCount}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    present
                    {inFlight > 0 ? (
                      <Loader2 className="ml-1.5 inline size-3 animate-spin align-[-1px]" />
                    ) : null}
                  </p>
                </div>

                {data.canApprove && !closed && !awaitingApproval ? (
                  <Button className="h-11" onClick={() => setCloseOpen(true)}>
                    Done
                  </Button>
                ) : null}
              </div>
            </div>

            {awaitingApproval ? (
              <div className="mt-4 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5">
                <div className="flex items-start gap-3">
                  <Clock className="mt-0.5 size-4 shrink-0 text-primary" />
                  <p className="min-w-0 flex-1 text-sm">
                    Waiting for approval
                    {data.service.closureRequestedByName
                      ? `, sent by ${data.service.closureRequestedByName}`
                      : ''}
                    . Marking is locked so the approver sees exactly these numbers
                    {data.service.closureRequestedHeadcount !== null
                      ? `, with ${data.service.closureRequestedHeadcount} counted at the door`
                      : ''}
                    .
                  </p>
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  {/*
                   * An approver who did not submit it can sign off right here.
                   * Approving your own submission is refused by the server — one
                   * person pressing two buttons is not a second pair of eyes —
                   * so they get the in-person dialog instead, same as everyone.
                   */}
                  {data.canApprove && !submittedByMe ? (
                    <Button
                      size="sm"
                      disabled={closeMutation.isPending}
                      onClick={() => closeMutation.mutate(null)}
                    >
                      <Check className="size-3.5" />
                      {closeMutation.isPending ? 'Closing…' : 'Approve and close'}
                    </Button>
                  ) : (
                    <Button size="sm" onClick={() => setApproveOpen(true)}>
                      <Check className="size-3.5" />
                      An approver is here
                    </Button>
                  )}

                  <Button
                    size="sm"
                    variant="outline"
                    disabled={withdrawMutation.isPending}
                    onClick={() => withdrawMutation.mutate()}
                  >
                    <Undo2 className="size-3.5" />
                    {submittedByMe ? 'Withdraw' : 'Send back'}
                  </Button>
                </div>
              </div>
            ) : null}

            {closed ? (
              <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-accent/30 bg-accent/5 px-3 py-2.5">
                <Check className="size-4 shrink-0 text-accent" />
                <p className="min-w-0 flex-1 text-sm">
                  Closed{data.service.closedByName ? ` by ${data.service.closedByName}` : ''}.{' '}
                  {data.canAmend
                    ? 'Everyone unmarked now counts as absent.'
                    : 'Ask a pastor or an administrator if something needs changing.'}
                </p>
                {data.canAmend ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={reopenMutation.isPending}
                    onClick={() => reopenMutation.mutate()}
                  >
                    <LockOpen className="size-3.5" />
                    Reopen
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Search. Autofocus is deliberately omitted: on mobile it would
              throw up the keyboard and hide the list before anyone scrolls. */}
          <div className={`relative ${condensed ? 'mt-2 sm:mt-4' : 'mt-4'}`}>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                resetListScroll()
              }}
              placeholder="Search by name…"
              className="h-11 pl-9 pr-9"
              aria-label="Search the roster by name"
              onFocus={() => {
                if (unfoldTimer.current) clearTimeout(unfoldTimer.current)
                setSearchFocused(true)
              }}
              onBlur={() => {
                /* See `unfoldTimer`: unfolding under a landing finger
                   re-targets the tap and marks the wrong person. */
                if (unfoldTimer.current) clearTimeout(unfoldTimer.current)
                unfoldTimer.current = setTimeout(() => setSearchFocused(false), 250)
              }}
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  resetListScroll()
                }}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-muted-foreground hover:bg-accent/10"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>

          {/*
           * The status chips stay while searching: they are two taps wide, and
           * "Present only (311)" is where the running count is read once the
           * big number above has folded away.
           */}
          <fieldset
            className={`flex min-w-0 flex-wrap gap-1.5 ${condensed ? 'mt-2 sm:mt-3' : 'mt-3'}`}
            aria-label="Attendance status"
          >
            <FilterChip
              active={!presentOnly}
              onClick={() => {
                setPresentOnly(false)
                resetListScroll()
              }}
            >
              All people
            </FilterChip>
            <FilterChip
              active={presentOnly}
              onClick={() => {
                setPresentOnly(true)
                resetListScroll()
              }}
            >
              Present only ({presentCount})
            </FilterChip>
          </fieldset>

          {data.cells.length > 0 ? (
            <div
              className={`-mx-1 mt-3 gap-1.5 overflow-x-auto px-1 pb-1 ${
                /* Folded while searching: a name search already crosses cells,
                   so the cell chips are the least useful row on screen when
                   the keyboard has taken half of it. */
                condensed ? 'hidden sm:flex' : 'flex'
              }`}
            >
              <FilterChip
                active={cellFilter === null}
                onClick={() => {
                  setCellFilter(null)
                  resetListScroll()
                }}
              >
                Everyone
              </FilterChip>
              {data.cells.map((c) => (
                <FilterChip
                  key={c.id}
                  active={cellFilter === c.id}
                  onClick={() => {
                    setCellFilter(cellFilter === c.id ? null : c.id)
                    resetListScroll()
                  }}
                  /* Several cells are called "Unassigned" — one per region — so
                     the chip alone cannot say which. The region goes in the
                     tooltip rather than the label to keep the chip tappable. */
                  title={c.regionName ? `${c.name} — ${c.regionName} region` : c.name}
                >
                  {c.name}
                </FilterChip>
              ))}
            </div>
          ) : null}

          {/*
            Per-cell reporting, shown only while a leader has narrowed to their
            own cell. This is what makes a cell's zero legible: without it,
            "nobody marked" and "nobody came" are the same blank row in every
            report downstream.
          */}
          {cellFilter ? (
            <CellRollBar
              serviceId={serviceId}
              cellId={cellFilter}
              /* From the whole roster, not `visible` — a name search or
                 "present only" must not change what the cell's progress says. */
              markedCount={data.roster.filter((r) => r.cellId === cellFilter && r.present).length}
              rosterSize={data.roster.filter((r) => r.cellId === cellFilter).length}
            />
          ) : null}
        </div>
      </header>

      <p className="pt-4 pb-2 text-xs text-muted-foreground" aria-live="polite">
        {visible.length === data.roster.length
          ? `${data.roster.length} on the roll`
          : `Showing ${visible.length} of ${data.roster.length}`}
      </p>

      {/* The roll. */}
      {visible.length === 0 ? (
        <div className="py-10 text-center text-sm text-muted-foreground">
          <p>
            {presentOnly
              ? query || cellFilter
                ? 'No marked-present people match these filters.'
                : 'Nobody is marked present yet.'
              : query || cellFilter
                ? 'Nobody on the roll matches that.'
                : 'There is nobody on the roll yet.'}
          </p>
          {presentOnly || query || cellFilter ? (
            <Button
              className="mt-3"
              variant="outline"
              onClick={() => {
                setPresentOnly(false)
                setCellFilter(null)
                setQuery('')
                resetListScroll()
              }}
            >
              Show everyone
            </Button>
          ) : null}
        </div>
      ) : (
        <div
          ref={listRef}
          className="relative isolate z-0 w-full"
          data-attendance-list
          style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = visible[item.index]
            if (!row) return null
            const present = isPresent(row)
            return (
              <div
                key={row.id}
                data-index={item.index}
                data-attendance-member-id={row.id}
                className="absolute inset-x-0 top-0 pb-1.5"
                style={{
                  height: `${item.size}px`,
                  transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`,
                }}
              >
                <MemberRow
                  row={row}
                  present={present}
                  disabled={locked}
                  onToggle={() => toggle(row, present)}
                />
              </div>
            )
          })}
        </div>
      )}

      <CloseDialog
        open={closeOpen && data.canApprove}
        onOpenChange={setCloseOpen}
        presentCount={presentCount}
        canApprove={data.canApprove}
        pending={closeMutation.isPending || submitMutation.isPending}
        onConfirm={(headcount) =>
          data.canApprove ? closeMutation.mutate(headcount) : submitMutation.mutate(headcount)
        }
      />

      <ApproveInPersonDialog
        open={approveOpen}
        onOpenChange={setApproveOpen}
        presentCount={presentCount}
        pending={approveInPersonMutation.isPending}
        onConfirm={(input) => approveInPersonMutation.mutate(input)}
      />
    </div>
  )
}

function FilterChip({
  active,
  onClick,
  children,
  title,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
  /** Disambiguates chips that share a label — one "Unassigned" per region. */
  title?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={title}
      className={`inline-flex h-11 shrink-0 items-center justify-center rounded-full border px-3 text-sm font-medium whitespace-nowrap transition-colors ${
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'bg-card text-muted-foreground hover:bg-accent/10'
      }`}
    >
      {children}
    </button>
  )
}

function MemberRow({
  row,
  present,
  disabled,
  onToggle,
}: {
  row: AttendanceRosterRow
  present: boolean
  disabled: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={disabled}
      aria-pressed={present}
      className={`flex h-[60px] w-full items-center gap-3 rounded-xl border px-3 text-left transition-colors disabled:opacity-60 ${
        present ? 'border-primary/40 bg-primary/8' : 'bg-card hover:bg-accent/5'
      }`}
    >
      <span
        aria-hidden
        className={`grid size-10 shrink-0 place-items-center rounded-full text-xs font-semibold transition-colors ${
          present ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
        }`}
      >
        {present ? <Check className="size-5" /> : initials(row.displayName)}
      </span>

      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{row.displayName}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {row.cellName ?? 'No cell'}
        </span>
      </span>

      {row.membershipStage === 'first_timer' ? (
        <Badge variant="secondary" className="shrink-0 text-[10px]">
          New
        </Badge>
      ) : null}
      {row.status !== 'active' ? (
        <Badge variant="outline" className="shrink-0 text-[10px] capitalize">
          {row.status}
        </Badge>
      ) : null}
    </button>
  )
}

/**
 * One dialog for both ways out: an approver closing, and everybody else
 * sending it to be approved.
 *
 * Shared because the thing being decided is identical — these numbers are
 * final, and here is the door headcount — and because the door headcount has
 * to be captured here either way: only the person at the door knows it, and
 * they are not the person who will approve it.
 */
function CloseDialog({
  open,
  onOpenChange,
  presentCount,
  canApprove,
  pending,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  presentCount: number
  canApprove: boolean
  pending: boolean
  onConfirm: (doorHeadcount: number | null) => void
}) {
  const [headcount, setHeadcount] = useState('')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {canApprove ? 'Close this attendance?' : 'Send this attendance for approval?'}
          </DialogTitle>
          <DialogDescription>
            You have marked <strong>{presentCount}</strong>{' '}
            {presentCount === 1 ? 'person' : 'people'} present.{' '}
            {canApprove
              ? 'Closing publishes the roll: everyone active and unmarked is counted absent from here on, and that feeds the follow-up list. You can still keep marking until you close.'
              : 'It then waits for a pastor, the secretary or an administrator to approve it, and marking is locked while it waits. You can withdraw it if somebody arrives late.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 py-2">
          <Label htmlFor="headcount">Counted at the door (optional)</Label>
          <Input
            id="headcount"
            type="number"
            inputMode="numeric"
            min={0}
            value={headcount}
            onChange={(e) => setHeadcount(e.target.value)}
            className="h-11"
            placeholder="e.g. 480"
          />
          <p className="text-xs leading-relaxed text-muted-foreground">
            The usher&rsquo;s total, if there was one. The gap between this and {presentCount} is a
            direct measure of how much of the congregation we have names for.
          </p>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Keep marking
          </Button>
          <Button
            disabled={pending}
            onClick={() => onConfirm(headcount.trim() === '' ? null : Number(headcount))}
          >
            {canApprove
              ? pending
                ? 'Closing…'
                : 'Close attendance'
              : pending
                ? 'Sending…'
                : 'Send for approval'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * The approver standing next to the person who marked the roll.
 *
 * They type their own phone number and password on somebody else's phone, and
 * the close is attributed to them. This is the only place in the app that asks
 * for a password it did not just issue, and it is asked for exactly one
 * reason: the session proves whose phone this is, which is not the question.
 *
 * Autofill is switched off throughout. A browser offering to remember the
 * pastor's password on a cell leader's phone would quietly undo the point.
 */
function ApproveInPersonDialog({
  open,
  onOpenChange,
  presentCount,
  pending,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  presentCount: number
  pending: boolean
  onConfirm: (input: { identifier: string; password: string }) => void
}) {
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')

  /* Nothing typed here is kept once the dialog shuts, successfully or not. */
  function change(next: boolean) {
    if (!next) {
      setIdentifier('')
      setPassword('')
    }
    onOpenChange(next)
  }

  const ready = identifier.trim() !== '' && password !== '' && !pending

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Approve on this phone</DialogTitle>
          <DialogDescription>
            Hand the phone to a pastor, the secretary or an administrator. They sign in here to
            approve <strong>{presentCount}</strong> present, and the close is recorded under their
            name — not yours.
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-3 py-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (ready) onConfirm({ identifier: identifier.trim(), password })
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="approver-id">Approver&rsquo;s phone number</Label>
            <Input
              id="approver-id"
              inputMode="tel"
              autoComplete="off"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              className="h-11"
              placeholder="0244 000 000"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="approver-password">Approver&rsquo;s password</Label>
            <Input
              id="approver-password"
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-11"
            />
          </div>

          {/* Submit lives in the form so the phone keyboard's Go key works. */}
          <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
        </form>

        <DialogFooter>
          <Button variant="ghost" onClick={() => change(false)}>
            Cancel
          </Button>
          <Button
            disabled={!ready}
            onClick={() => onConfirm({ identifier: identifier.trim(), password })}
          >
            {pending ? 'Approving…' : 'Approve and close'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * "I have walked my cell" — per-cell reporting, under the cell chips.
 *
 * Why a cell reports at all, when the *service* roll is what turns blanks into
 * absences (ARCHITECTURE.md §4.1): a cell with no marks is ambiguous between
 * "nobody came" and "nobody looked", and those need opposite responses — visit
 * the members, or ring the leader. Every report downstream shows the same
 * blank for both until somebody says which it was.
 *
 * Deliberately available with nothing marked. A cell where genuinely nobody
 * came is a real report, and refusing it would push leaders into marking
 * somebody present to make the button work.
 */
function CellRollBar({
  serviceId,
  cellId,
  markedCount,
  rosterSize,
}: {
  serviceId: string
  cellId: string
  markedCount: number
  rosterSize: number
}) {
  const queryClient = useQueryClient()
  const { data } = useQuery(cellRollsQueryOptions(serviceId))
  const roll = data?.rolls.find((r) => r.cellId === cellId)

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['cell-rolls', serviceId] })

  const complete = useMutation({
    mutationFn: () => completeCellRoll({ data: { serviceId, cellId } }),
    onSuccess: async (r) => {
      toast.success(
        r.alreadyComplete ? `${r.cellName} was already reported` : `${r.cellName} reported`,
      )
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const withdraw = useMutation({
    mutationFn: () => reopenCellRoll({ data: { serviceId, cellId } }),
    onSuccess: async (r) => {
      toast.success(`${r.cellName} is no longer reported`)
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  /* Nothing at all until the query lands, rather than a flash of "not
     reported" that then contradicts itself. */
  if (!data) return null

  const reported = roll?.completedAt !== null && roll?.completedAt !== undefined

  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-muted/40 px-3 py-2">
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">
        {reported ? (
          <>
            <Check className="mr-1 inline size-3.5 text-primary" />
            Reported{roll?.completedByName ? ` by ${roll.completedByName}` : ''}
            {roll?.completedAt
              ? ` at ${new Date(roll.completedAt).toLocaleTimeString(undefined, {
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : ''}
            {' · '}
            {markedCount} of {rosterSize} present
          </>
        ) : (
          <>
            {markedCount} of {rosterSize} marked in this cell. Say when you have been through
            everyone — otherwise an empty cell reads the same as one nobody checked.
          </>
        )}
      </p>

      {reported ? (
        data.canReopen ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={withdraw.isPending}
            onClick={() => withdraw.mutate()}
          >
            {withdraw.isPending ? 'Withdrawing…' : 'Withdraw'}
          </Button>
        ) : null
      ) : (
        <Button size="sm" disabled={complete.isPending} onClick={() => complete.mutate()}>
          {complete.isPending ? 'Saving…' : 'Done — cell reported'}
        </Button>
      )}
    </div>
  )
}
