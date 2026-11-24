// oxlint-disable jsx-a11y/no-autofocus -- Focusing the first field of a dialog
// the user deliberately opened saves a tap before typing.
/**
 * One cell meeting: mark who came, name the visitors, finish the roll.
 *
 * The same one-tap gesture as the Sunday screen, scaled down — a cell is ten
 * to thirty people, so there is no virtualisation and no search unless the
 * list is long. What matters is carried over deliberately:
 *
 *  - **One tap marks, tapping again unmarks.** No save button.
 *  - **The count comes back from the server**, so the screen never reports a
 *    number the database does not hold.
 *  - **Finishing the roll is explicit**, and allowed with nobody marked: a
 *    meeting where only the leader turned up is a real thing to record, and
 *    until it is finished an empty roll means "not entered yet".
 *  - A named visitor is **not** a member record. The leader naming them does
 *    not hold `members.create`, and unreviewed names on the roll are what the
 *    duplicate queue exists to prevent.
 */
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Check, ChevronLeft, HandCoins, Home, UserPlus, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { BackLink } from '@/components/back-link'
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
import { qualifiedCellName } from '@/lib/groups'
import { formatCedis } from '@/lib/money'
import { cellMeetingQueryOptions } from '@/lib/queries/cell-meetings'
import {
  addCellMeetingVisitor,
  markCellMeetingAttendance,
  removeCellMeetingVisitor,
  setCellMeetingComplete,
} from '@/lib/server/cell-meetings'

export const Route = createFileRoute('/_app/cell-meetings/$meetingId')({
  loader: ({ context, params }) =>
    context.queryClient.query(cellMeetingQueryOptions(params.meetingId)),
  component: CellMeetingPage,
})

function CellMeetingPage() {
  const { meetingId } = Route.useParams()
  const { data } = useSuspenseQuery(cellMeetingQueryOptions(meetingId))
  const queryClient = useQueryClient()
  const [addingVisitor, setAddingVisitor] = useState(false)

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['cell-meeting', meetingId] })

  const mark = useMutation({
    mutationFn: (input: { memberIds: string[]; present: boolean }) =>
      markCellMeetingAttendance({ data: { meetingId, ...input } }),
    onSuccess: async () => {
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const complete = useMutation({
    mutationFn: (completed: boolean) => setCellMeetingComplete({ data: { meetingId, completed } }),
    onSuccess: async (_r, completed) => {
      toast.success(completed ? 'Roll finished' : 'Roll reopened')
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const removeVisitor = useMutation({
    mutationFn: (visitorId: string) => removeCellMeetingVisitor({ data: { visitorId } }),
    onSuccess: async () => {
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const { meeting, roster, visitors } = data
  const finished = meeting.completedAt !== null

  return (
    <div className="mx-auto w-full max-w-2xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/cell-meetings">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <header className="mt-4">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-display text-2xl font-light">
            {qualifiedCellName(meeting.cellName, meeting.regionName)}
          </h1>
          {finished ? (
            <Badge variant="secondary" className="text-[10px]">
              Roll finished
            </Badge>
          ) : (
            <Badge variant="outline" className="text-[10px]">
              Roll open
            </Badge>
          )}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {formatServiceDate(meeting.meetingDate)}
          {meeting.venue ? ` · ${meeting.venue}` : ''}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-4 text-xs text-muted-foreground">
          {meeting.hostName ? (
            <span className="inline-flex items-center gap-1">
              <Home className="size-3" />
              Hosted by {meeting.hostName}
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1">
            <HandCoins className="size-3" />
            {/* "Not shown" rather than a dash — see the list screen. */}
            {data.canSeeOffering ? formatCedis(meeting.offeringMinor) : 'Not shown'}
          </span>
        </p>
        {meeting.notes ? <p className="mt-3 text-sm">{meeting.notes}</p> : null}
      </header>

      <div className="sticky top-0 z-10 mt-6 flex flex-wrap items-center justify-between gap-3 border-y bg-background/95 py-3 backdrop-blur">
        <p className="text-sm font-medium" aria-live="polite">
          {meeting.presentCount} of {meeting.rosterSize} present
          {meeting.visitorCount > 0 ? ` · ${meeting.visitorCount} visiting` : ''}
        </p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setAddingVisitor(true)}>
            <UserPlus className="size-4" />
            Visitor
          </Button>
          {finished ? (
            data.canUpdate ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={complete.isPending}
                onClick={() => complete.mutate(false)}
              >
                Reopen
              </Button>
            ) : null
          ) : (
            <Button size="sm" disabled={complete.isPending} onClick={() => complete.mutate(true)}>
              {complete.isPending ? 'Saving…' : 'Done — finish roll'}
            </Button>
          )}
        </div>
      </div>

      {roster.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
          This cell has nobody in it yet, so there is nobody to mark. Assign members to it from the
          member list.
        </p>
      ) : (
        <ul className="mt-4 divide-y rounded-xl border bg-card">
          {roster.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                /* One tap marks; tapping again unmarks. */
                onClick={() => mark.mutate({ memberIds: [m.id], present: !m.present })}
                aria-pressed={m.present}
                className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/5"
              >
                <span
                  className={`flex size-7 shrink-0 items-center justify-center rounded-full border ${
                    m.present
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-dashed text-transparent'
                  }`}
                >
                  <Check className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className={m.present ? 'font-medium' : undefined}>{m.displayName}</span>
                  {m.membershipStage === 'first_timer' ? (
                    <Badge variant="outline" className="ml-2 text-[10px]">
                      First timer
                    </Badge>
                  ) : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {visitors.length > 0 ? (
        <section className="mt-8">
          <h2 className="font-display text-lg font-light">Visitors named</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Not on the roll. Someone who can add members can turn them into a member record later.
          </p>
          <ul className="mt-3 divide-y rounded-xl border bg-card">
            {visitors.map((v) => (
              <li key={v.id} className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm">{v.name}</span>
                  {v.phoneE164 ? (
                    <span className="block text-xs text-muted-foreground">{v.phoneE164}</span>
                  ) : null}
                </span>
                {v.convertedMemberId ? (
                  <Badge variant="secondary" className="text-[10px]">
                    Now a member
                  </Badge>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeVisitor.mutate(v.id)}
                    title="Remove this visitor"
                  >
                    <X className="size-4" />
                    <span className="sr-only">Remove</span>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {addingVisitor ? (
        <VisitorDialog
          meetingId={meetingId}
          onClose={() => setAddingVisitor(false)}
          onDone={refresh}
        />
      ) : null}
    </div>
  )
}

function VisitorDialog({
  meetingId,
  onClose,
  onDone,
}: {
  meetingId: string
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')

  const mutation = useMutation({
    mutationFn: () =>
      addCellMeetingVisitor({
        data: { meetingId, name, phone: phone.trim() || null },
      }),
    onSuccess: async () => {
      toast.success(`${name} added as a visitor`)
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
            <DialogTitle>Name a visitor</DialogTitle>
            <DialogDescription>
              Somebody who came who is not on the roll. This does not add them as a member — that
              stays a separate step, so nobody lands on the roll unreviewed.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="visitor-name">Name</Label>
              <Input
                id="visitor-name"
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="visitor-phone">Phone</Label>
              <Input
                id="visitor-phone"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Optional — 024 123 4567"
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending || name.trim().length < 2}>
              {mutation.isPending ? 'Adding…' : 'Add visitor'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
