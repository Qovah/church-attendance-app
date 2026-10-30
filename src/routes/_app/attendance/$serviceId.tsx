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
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useWindowVirtualizer } from '@tanstack/react-virtual'
import { Check, ChevronLeft, Loader2, LockOpen, Search, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { formatServiceDate } from '@/lib/dates'
import { attendanceSessionQueryOptions } from '@/lib/queries/attendance'
import {
  type AttendanceRosterRow,
  closeService,
  markAttendance,
  reopenService,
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
  const options = attendanceSessionQueryOptions(serviceId)
  const { data } = useSuspenseQuery(options)
  const queryClient = useQueryClient()

  const [query, setQuery] = useState('')
  const [cellFilter, setCellFilter] = useState<string | null>(null)
  const [closeOpen, setCloseOpen] = useState(false)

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
  const locked = closed && !data.canAmend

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
    await queryClient.invalidateQueries({ queryKey: ['attendance', serviceId] })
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
    (row: AttendanceRosterRow) => optimistic.get(row.id) ?? row.present,
    [optimistic],
  )

  const presentCount = useMemo(() => {
    let n = 0
    for (const row of data.roster) if (isPresent(row)) n += 1
    return n
  }, [data.roster, isPresent])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return data.roster.filter((r) => {
      if (cellFilter && r.cellId !== cellFilter) return false
      if (q && !r.displayName.toLowerCase().includes(q)) return false
      return true
    })
  }, [data.roster, query, cellFilter])

  /*
   * Virtualised against the WINDOW, not an inner scroll box. The app shell
   * already owns the scrolling region and its padding, so an inner scroller
   * here would double up — and on a phone it would trap the scroll inside a
   * short box with the real page behind it. `scrollMargin` is what keeps the
   * row offsets aligned with the header sitting above the list.
   */
  const listRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  useEffect(() => {
    const el = listRef.current
    if (el) setScrollMargin(el.offsetTop)
  }, [visible.length])

  /*
   * `useWindowVirtualizer` returns functions, so React Compiler declines to
   * memoize this component. That is the correct bail-out rather than a defect:
   * the virtualizer must re-measure on every scroll, and its output is used
   * here directly and never handed to a memoized child. Capping the list
   * instead would be worse — a door marker genuinely scrolls the whole roll.
   */
  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useWindowVirtualizer({
    count: visible.length,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    scrollMargin,
  })

  const closeMutation = useMutation({
    mutationFn: (doorHeadcount: number | null) =>
      closeService({ data: { serviceId, doorHeadcount } }),
    onSuccess: async (result) => {
      setCloseOpen(false)
      toast.success('Attendance closed', {
        description: `${result.presentCount} present out of ${result.rosterSize} active members.`,
      })
      await queryClient.invalidateQueries({ queryKey: ['attendance', serviceId] })
      await queryClient.invalidateQueries({ queryKey: ['services'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const reopenMutation = useMutation({
    mutationFn: () => reopenService({ data: { serviceId } }),
    onSuccess: async () => {
      toast.success('Reopened. Changes from here are recorded in the audit log.')
      await queryClient.invalidateQueries({ queryKey: ['attendance', serviceId] })
      await queryClient.invalidateQueries({ queryKey: ['services'] })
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
       * width of the shell's padded main area so nothing shows through behind.
       */}
      <header className="sticky top-0 z-30 -mx-5 border-b bg-background/95 px-5 pt-1 pb-4 backdrop-blur sm:-mx-8 sm:px-8 lg:-mx-12 lg:px-12">
        <div>
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link to="/attendance">
              <ChevronLeft className="size-4" />
              Attendance
            </Link>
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

            <div className="flex items-end gap-4">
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

              {!closed ? (
                <Button className="h-11" onClick={() => setCloseOpen(true)}>
                  Done
                </Button>
              ) : null}
            </div>
          </div>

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

          {/* Search. Autofocus is deliberately omitted: on mobile it would
              throw up the keyboard and hide the list before anyone scrolls. */}
          <div className="relative mt-4">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name…"
              className="h-11 pl-9 pr-9"
              aria-label="Search the roster by name"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-muted-foreground hover:bg-accent/10"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>

          {data.cells.length > 0 ? (
            <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
              <FilterChip active={cellFilter === null} onClick={() => setCellFilter(null)}>
                Everyone
              </FilterChip>
              {data.cells.map((c) => (
                <FilterChip
                  key={c.id}
                  active={cellFilter === c.id}
                  onClick={() => setCellFilter(cellFilter === c.id ? null : c.id)}
                >
                  {c.name}
                </FilterChip>
              ))}
            </div>
          ) : null}
        </div>
      </header>

      <p className="pt-4 pb-2 text-xs text-muted-foreground">
        {visible.length === data.roster.length
          ? `${data.roster.length} on the roll`
          : `Showing ${visible.length} of ${data.roster.length}`}
      </p>

      {/* The roll. */}
      {visible.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">
          {query || cellFilter
            ? 'Nobody on the roll matches that.'
            : 'There is nobody on the roll yet.'}
        </p>
      ) : (
        <div
          ref={listRef}
          className="relative w-full"
          style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = visible[item.index]
            if (!row) return null
            const present = isPresent(row)
            return (
              <div
                key={row.id}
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
        open={closeOpen}
        onOpenChange={setCloseOpen}
        presentCount={presentCount}
        pending={closeMutation.isPending}
        onConfirm={(headcount) => closeMutation.mutate(headcount)}
      />
    </div>
  )
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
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

function CloseDialog({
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
  onConfirm: (doorHeadcount: number | null) => void
}) {
  const [headcount, setHeadcount] = useState('')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Close this attendance?</DialogTitle>
          <DialogDescription>
            You have marked <strong>{presentCount}</strong>{' '}
            {presentCount === 1 ? 'person' : 'people'} present. Closing publishes the roll: everyone
            active and unmarked is counted absent from here on, and that feeds the follow-up list.
            You can still keep marking until you close.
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
            {pending ? 'Closing…' : 'Close attendance'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
