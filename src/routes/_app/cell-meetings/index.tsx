// oxlint-disable jsx-a11y/no-autofocus -- Focusing the first field of a dialog
// the user deliberately opened saves a tap before typing, and a screen-reader
// user lands on a labelled input inside a titled dialog.
/**
 * Cell meetings — the list, and recording a new one.
 *
 * A cell meeting is not a service (see the `cell_meetings` table): a service
 * is church-wide and every member is in scope, a cell meeting is one cell's
 * own gathering in somebody's home. They are kept apart so the absence
 * derivation stays trustworthy, and missing a cell meeting never feeds the
 * Sunday follow-up alarm.
 *
 * Two things the screen says out loud, because getting them wrong is silent:
 *
 *  - a meeting whose roll is **not finished** is marked as such, since an
 *    unfinished roll with nobody marked means "nobody has typed it in", not
 *    "nobody came";
 *  - an offering reads **"Not shown"** rather than "—" when the viewer lacks
 *    `cell_meetings.read.offering`. A blank would otherwise claim the meeting
 *    collected nothing.
 */
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { CalendarPlus, ChevronRight, HandCoins, Home, Trash2, Users } from 'lucide-react'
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
import { formatServiceDate, todayLocal } from '@/lib/dates'
import { qualifiedCellName } from '@/lib/groups'
import { cedisInputToPesewas, formatCedis } from '@/lib/money'
import { cellMeetingsQueryOptions } from '@/lib/queries/cell-meetings'
import { createCellMeeting, deleteCellMeeting } from '@/lib/server/cell-meetings'

export const Route = createFileRoute('/_app/cell-meetings/')({
  loader: ({ context }) => context.queryClient.query(cellMeetingsQueryOptions(null)),
  component: CellMeetingsPage,
})

function CellMeetingsPage() {
  const { data } = useSuspenseQuery(cellMeetingsQueryOptions(null))
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['cell-meetings'] })

  const deleteMutation = useMutation({
    mutationFn: (meetingId: string) => deleteCellMeeting({ data: { meetingId } }),
    onSuccess: async (r) => {
      toast.success(`Deleted the ${r.cellName} meeting`)
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="mx-auto w-full max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-light lg:text-3xl">Cell meetings</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
            A cell&rsquo;s own gathering, usually in a home. Kept separate from Sunday services:
            missing one shows in these reports but never counts toward the absence follow-up.
          </p>
        </div>
        {data.canCreate ? (
          <Button onClick={() => setCreating(true)}>
            <CalendarPlus className="size-4" />
            Record a meeting
          </Button>
        ) : null}
      </header>

      {data.meetings.length === 0 ? (
        <p className="mt-8 rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
          No cell meetings recorded yet.
          {data.canCreate ? ' Record one after it has happened.' : ''}
        </p>
      ) : (
        <ul className="mt-8 divide-y rounded-xl border bg-card">
          {data.meetings.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5">
              <Link
                to="/cell-meetings/$meetingId"
                params={{ meetingId: m.id }}
                className="group min-w-0 flex-1"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium group-hover:underline">
                    {qualifiedCellName(m.cellName, m.regionName)}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {formatServiceDate(m.meetingDate)}
                  </span>
                  {m.completedAt ? null : (
                    <Badge variant="outline" className="text-[10px]">
                      Roll not finished
                    </Badge>
                  )}
                </div>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Users className="size-3" />
                    {m.presentCount} of {m.rosterSize}
                    {m.visitorCount > 0 ? ` · ${m.visitorCount} visiting` : ''}
                  </span>
                  {m.hostName ? (
                    <span className="inline-flex items-center gap-1">
                      <Home className="size-3" />
                      {m.hostName}
                    </span>
                  ) : null}
                  {/*
                   * "Not shown" rather than a dash: a blank would read as "no
                   * offering", and the server has withheld the figure rather
                   * than there being none.
                   */}
                  <span className="inline-flex items-center gap-1">
                    <HandCoins className="size-3" />
                    {data.canSeeOffering ? formatCedis(m.offeringMinor) : 'Not shown'}
                  </span>
                </p>
              </Link>

              <div className="flex shrink-0 items-center gap-1">
                {data.canDelete ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => deleteMutation.mutate(m.id)}
                    title="Delete this meeting"
                  >
                    <Trash2 className="size-4" />
                    <span className="sr-only">Delete</span>
                  </Button>
                ) : null}
                <ChevronRight className="size-4 text-muted-foreground" />
              </div>
            </li>
          ))}
        </ul>
      )}

      {creating ? (
        <RecordDialog
          cells={data.cells}
          canRecordOffering={data.canSeeOffering}
          onClose={() => setCreating(false)}
          onDone={refresh}
        />
      ) : null}
    </div>
  )
}

function RecordDialog({
  cells,
  canRecordOffering,
  onClose,
  onDone,
}: {
  cells: { id: string; name: string; regionName: string | null }[]
  canRecordOffering: boolean
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const [cellId, setCellId] = useState('')
  const [meetingDate, setMeetingDate] = useState(todayLocal())
  const [venue, setVenue] = useState('')
  const [visitorCount, setVisitorCount] = useState('0')
  const [offering, setOffering] = useState('')
  const [notes, setNotes] = useState('')

  const offeringPesewas = cedisInputToPesewas(offering)
  const offeringInvalid = Number.isNaN(offeringPesewas)

  const mutation = useMutation({
    mutationFn: () =>
      createCellMeeting({
        data: {
          cellId,
          meetingDate,
          venue: venue.trim() || null,
          visitorCount: Number(visitorCount) || 0,
          notes: notes.trim() || null,
          offeringMinor: canRecordOffering ? offeringPesewas : null,
        },
      }),
    onSuccess: async (r) => {
      toast.success(`Recorded the ${r.cellName} meeting`)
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
            if (offeringInvalid) return
            mutation.mutate()
          }}
        >
          <DialogHeader>
            <DialogTitle>Record a cell meeting</DialogTitle>
            <DialogDescription>
              Record it after it has happened, then mark who came on the next screen.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="cell">Cell</Label>
              <Select value={cellId} onValueChange={setCellId}>
                <SelectTrigger id="cell" className="w-full">
                  <SelectValue placeholder="Pick a cell" />
                </SelectTrigger>
                <SelectContent>
                  {cells.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {/* Region-qualified: every region has an "Unassigned" cell. */}
                      {qualifiedCellName(c.name, c.regionName)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="date">Date</Label>
                <Input
                  id="date"
                  type="date"
                  required
                  max={todayLocal()}
                  value={meetingDate}
                  onChange={(e) => setMeetingDate(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="visitors">Visitors</Label>
                <Input
                  id="visitors"
                  type="number"
                  min={0}
                  value={visitorCount}
                  onChange={(e) => setVisitorCount(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  A count is enough. You can name them on the next screen.
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="venue">Where</Label>
              <Input
                id="venue"
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                placeholder="Whose house, or the usual place"
              />
            </div>

            {canRecordOffering ? (
              <div className="space-y-2">
                <Label htmlFor="offering">Offering (GH₵)</Label>
                <Input
                  id="offering"
                  inputMode="decimal"
                  value={offering}
                  onChange={(e) => setOffering(e.target.value)}
                  placeholder="Leave blank if not counted"
                  aria-invalid={offeringInvalid}
                />
                {offeringInvalid ? (
                  <p className="text-xs text-destructive">
                    Enter an amount like 120 or 120.50, or leave it blank.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Blank means not recorded, which is not the same as nothing given.
                  </p>
                )}
              </div>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="notes">Notes</Label>
              <Input
                id="notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional"
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!cellId || mutation.isPending || offeringInvalid}>
              {mutation.isPending ? 'Recording…' : 'Record meeting'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
