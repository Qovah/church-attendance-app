import { BackLink } from '@/components/back-link'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useId, useState } from 'react'
import { z } from 'zod'
import { toast } from 'sonner'
import { ChevronLeft } from 'lucide-react'
import { MemberCombobox } from '@/components/member-combobox'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { BarRows } from '@/components/charts'
import { defaultReportFilters, reportFilterSchema, reportPeriodRange } from '@/lib/reporting'
import { saveBase64File } from '@/lib/download'
import {
  eventDetailsQueryOptions,
  eventMemberChoicesQueryOptions,
  eventReportQueryOptions,
} from '@/lib/queries/events'
import {
  createEvent,
  downloadEventReport,
  updateEvent,
  updateEventRegistration,
} from '@/lib/server/events'

const searchSchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  compare: z.boolean().optional(),
  compareFrom: z.iso.date().optional(),
  compareTo: z.iso.date().optional(),
})
export const Route = createFileRoute('/_app/reports/events')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: async ({ context, deps }) => {
    const now = new Date().toISOString().slice(0, 10)
    const range = reportFilterSchema.parse({
      ...defaultReportFilters(),
      ...deps,
      from: deps.from ?? `${now.slice(0, 7)}-01`,
      to: deps.to ?? now,
    })
    await context.queryClient.fetchQuery(eventReportQueryOptions(range))
    return range
  },
  component: EventsPage,
})

function EventsPage() {
  const range = Route.useLoaderData()
  const navigate = useNavigate({ from: Route.fullPath })
  const queryClient = useQueryClient()
  const { data } = useSuspenseQuery(eventReportQueryOptions(range))
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const selectedEvent = data.rows.find((row) => row.id === selectedId)
  const completed = data.rows.filter((row) => row.status === 'completed')
  const registrations = data.rows
    .filter((row) => row.status !== 'cancelled')
    .reduce((sum, row) => sum + row.registrations, 0)
  const attended = completed.reduce((sum, row) => sum + row.attended, 0)
  const cancelled = data.rows.reduce((sum, row) => sum + row.cancelled, 0)
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['events'] })
    await queryClient.invalidateQueries({ queryKey: ['report'] })
  }
  const exportMutation = useMutation({
    mutationFn: (format: 'pdf' | 'xlsx') =>
      downloadEventReport({ data: { filters: range, format, eventId: selectedEvent?.id ?? null } }),
    onSuccess: (result) => saveBase64File(result.base64, result.filename, result.mimeType),
    onError: (error) => toast.error(error.message),
  })
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/reports">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-light">Events and programmes</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Track registrations separately from attendance, including cancellations.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.canCreate && (
            <Button onClick={() => setShowCreate((value) => !value)}>
              {showCreate ? 'Close event form' : 'Add event'}
            </Button>
          )}
          {data.canExport && (
            <>
              <Button
                variant="outline"
                disabled={exportMutation.isPending}
                onClick={() => exportMutation.mutate('pdf')}
              >
                Export PDF
              </Button>
              <Button
                variant="outline"
                disabled={exportMutation.isPending}
                onClick={() => exportMutation.mutate('xlsx')}
              >
                Export spreadsheet
              </Button>
            </>
          )}
        </div>
      </header>
      <form
        key={`${range.from}-${range.to}`}
        className="flex flex-wrap items-end gap-3 rounded-xl border p-4"
        onSubmit={(event) => {
          event.preventDefault()
          const form = new FormData(event.currentTarget)
          const from = String(form.get('from'))
          const to = String(form.get('to'))
          if (from > to) {
            toast.error('The end date must follow the start date.')
            return
          }
          setSelectedId(null)
          const compareFrom = String(form.get('compareFrom') ?? '') || undefined
          const compareTo = String(form.get('compareTo') ?? '') || undefined
          if (
            Boolean(compareFrom) !== Boolean(compareTo) ||
            (compareFrom && compareTo && compareFrom > compareTo)
          ) {
            toast.error('Choose both comparison dates in order.')
            return
          }
          const compare = form.get('compare') === 'on'
          const parsed = reportFilterSchema.safeParse({
            ...range,
            from,
            to,
            compare,
            compareFrom,
            compareTo,
          })
          if (!parsed.success) {
            toast.error(parsed.error.issues[0]?.message ?? 'Check the report dates.')
            return
          }
          void navigate({ search: { from, to, compare, compareFrom, compareTo } })
        }}
      >
        <label className="space-y-1 text-sm">
          Period
          <select
            aria-label="Event reporting period"
            className="block h-11 rounded-md border bg-background px-3"
            defaultValue="custom"
            onChange={(event) => {
              const chosen = z
                .enum(['month', 'last-month', 'quarter', 'year'])
                .safeParse(event.target.value)
              if (chosen.success) {
                setSelectedId(null)
                void navigate({ search: { ...reportPeriodRange(chosen.data, data.evaluatedAt) } })
              }
            }}
          >
            <option value="custom">Custom dates</option>
            <option value="month">This month</option>
            <option value="last-month">Last month</option>
            <option value="quarter">This quarter</option>
            <option value="year">This year</option>
          </select>
        </label>
        <label htmlFor="event-report-from" className="space-y-1 text-sm">
          From
          <Input
            id="event-report-from"
            name="from"
            type="date"
            defaultValue={range.from}
            required
          />
        </label>
        <label htmlFor="event-report-to" className="space-y-1 text-sm">
          To
          <Input id="event-report-to" name="to" type="date" defaultValue={range.to} required />
        </label>
        <label htmlFor="event-compare-from" className="space-y-1 text-sm">
          Compare from
          <Input
            id="event-compare-from"
            name="compareFrom"
            type="date"
            defaultValue={range.compareFrom}
          />
        </label>
        <label htmlFor="event-compare-to" className="space-y-1 text-sm">
          Compare to
          <Input
            id="event-compare-to"
            name="compareTo"
            type="date"
            defaultValue={range.compareTo}
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="compare" defaultChecked={range.compare} />
          Compare periods
        </label>
        <Button type="submit" variant="outline">
          Apply dates
        </Button>
      </form>
      {showCreate && (
        <EventForm
          defaultDate={range.to}
          onSaved={async (id) => {
            setShowCreate(false)
            setSelectedId(id)
            await refresh()
          }}
          onCancel={() => setShowCreate(false)}
        />
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ['Events', data.rows.length],
          ['Registrations · non-cancelled events', registrations],
          ['Attended · completed events', attended],
          ['Cancelled registrations · all events', cancelled],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border bg-card p-4">
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </div>
      {data.comparison && (
        <p className="text-sm text-muted-foreground">
          Comparison: {data.comparison.from} to {data.comparison.to} — {data.previousRows.length}{' '}
          events,{' '}
          {data.previousRows
            .filter((row) => row.status !== 'cancelled')
            .reduce((sum, row) => sum + row.registrations, 0)}{' '}
          registrations,{' '}
          {data.previousRows
            .filter((row) => row.status === 'completed')
            .reduce((sum, row) => sum + row.attended, 0)}{' '}
          attendances. Leave comparison dates blank to use the preceding period of equal length.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Registrations include people who subsequently cancelled. Attendance is provisional until an
        event is marked completed. Attendance totals exclude cancelled and planned events. Each
        person counts once per event.
      </p>
      {data.rows.length === 0 ? (
        <div className="rounded-xl border border-dashed p-8">
          <h2 className="font-medium">No events in this period</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Choose another date range
            {data.canCreate ? ' or add an event to begin tracking registrations.' : '.'}
          </p>
        </div>
      ) : (
        <>
          <section className="rounded-xl border bg-card p-4">
            <h2 className="mb-4 font-medium">Attendance by completed event</h2>
            <BarRows
              data={completed.map((row) => ({
                key: row.id,
                label: row.title,
                sublabel: row.eventDate,
                value: row.attended,
                detail: `${row.attended} attended · ${row.registrations} registered`,
              }))}
              format={(value) => String(value)}
            />
          </section>
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Events in the selected date range</caption>
              <thead className="bg-muted/40">
                <tr>
                  {['Event', 'Date', 'Status', 'Registrations', 'Attended', 'Cancelled'].map(
                    (header) => (
                      <th
                        key={header}
                        scope="col"
                        className="whitespace-nowrap px-4 py-3 font-medium"
                      >
                        {header}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.id} className="border-t">
                    <td className="px-4 py-3">
                      <button
                        className="text-left font-medium text-primary underline-offset-4 hover:underline"
                        onClick={() => setSelectedId(row.id)}
                        aria-pressed={selectedId === row.id}
                      >
                        {row.title}
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">{row.eventDate}</td>
                    <td className="px-4 py-3 capitalize">{row.status}</td>
                    <td className="px-4 py-3 tabular-nums">{row.registrations}</td>
                    <td className="px-4 py-3 tabular-nums">
                      {row.status === 'cancelled' ? '—' : row.attended}
                    </td>
                    <td className="px-4 py-3 tabular-nums">{row.cancelled}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {selectedEvent && (
        <EventDetail
          key={selectedEvent.id}
          eventId={selectedEvent.id}
          canUpdate={data.canUpdate}
          canRegister={data.canRegister}
          onChanged={refresh}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  )
}

function EventForm({
  event,
  defaultDate,
  onSaved,
  onCancel,
}: {
  event?: {
    id: string
    title: string
    eventDate: string
    status: 'planned' | 'completed' | 'cancelled'
  }
  defaultDate: string
  onSaved: (id: string) => void | Promise<void>
  onCancel: () => void
}) {
  const formId = useId()
  const mutation = useMutation({
    mutationFn: (data: {
      title: string
      eventDate: string
      status: 'planned' | 'completed' | 'cancelled'
    }) => (event ? updateEvent({ data: { id: event.id, ...data } }) : createEvent({ data })),
    onSuccess: (result) => onSaved(result.id),
  })
  return (
    <form
      className="space-y-4 rounded-xl border bg-card p-5"
      onSubmit={(submit) => {
        submit.preventDefault()
        const form = new FormData(submit.currentTarget)
        const status = z.enum(['planned', 'completed', 'cancelled']).parse(form.get('status'))
        mutation.mutate({
          title: String(form.get('title')),
          eventDate: String(form.get('date')),
          status,
        })
      }}
    >
      <h2 className="font-medium">{event ? 'Edit event' : 'New event'}</h2>
      <label htmlFor={`${formId}-title`} className="block space-y-1 text-sm">
        Title
        <Input
          id={`${formId}-title`}
          name="title"
          required
          maxLength={160}
          defaultValue={event?.title}
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label htmlFor={`${formId}-date`} className="block space-y-1 text-sm">
          Date
          <Input
            id={`${formId}-date`}
            name="date"
            type="date"
            required
            defaultValue={event?.eventDate ?? defaultDate}
          />
        </label>
        <label className="block space-y-1 text-sm">
          Status
          <select
            name="status"
            defaultValue={event?.status ?? 'planned'}
            className="h-11 w-full rounded-md border bg-background px-3"
          >
            <option value="planned">Planned</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
      </div>
      {mutation.isError && (
        <p role="alert" className="text-sm text-destructive">
          {mutation.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? 'Saving…' : 'Save event'}
        </Button>
        <Button type="button" variant="outline" disabled={mutation.isPending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

function EventDetail({
  eventId,
  canUpdate,
  canRegister,
  onChanged,
  onClose,
}: {
  eventId: string
  canUpdate: boolean
  canRegister: boolean
  onChanged: () => Promise<void>
  onClose: () => void
}) {
  const details = useQuery(eventDetailsQueryOptions(eventId))
  const choices = useQuery({ ...eventMemberChoicesQueryOptions, enabled: canRegister })
  const [memberId, setMemberId] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const mutation = useMutation({
    mutationFn: ({
      memberId: selected,
      status,
    }: {
      memberId: string
      status: 'registered' | 'attended' | 'cancelled'
    }) => updateEventRegistration({ data: { eventId, memberId: selected, status } }),
    onSuccess: async () => {
      setMemberId(null)
      await onChanged()
    },
    onError: (error) => toast.error(error.message),
  })
  if (details.isPending)
    return <output className="block rounded-xl border p-5">Loading event registrations…</output>
  if (details.isError)
    return (
      <div role="alert" className="rounded-xl border p-5">
        <p>{details.error.message}</p>
        <Button variant="outline" onClick={() => void details.refetch()}>
          Try again
        </Button>
      </div>
    )
  const { event, registrations, canSeeMembers } = details.data
  return (
    <section
      className="space-y-4 rounded-xl border bg-card p-5"
      aria-label={`Registrations for ${event.title}`}
    >
      <div className="flex flex-wrap justify-between gap-3">
        <div>
          <h2 className="text-xl font-medium">{event.title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {event.eventDate} · {event.status}. Exports now use this selected event.
          </p>
        </div>
        <div className="flex gap-2">
          {canUpdate && (
            <Button variant="outline" onClick={() => setEditing((value) => !value)}>
              {editing ? 'Close edit form' : 'Edit event'}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Close details
          </Button>
        </div>
      </div>
      {editing && (
        <EventForm
          event={event}
          defaultDate={event.eventDate}
          onSaved={async () => {
            setEditing(false)
            await onChanged()
          }}
          onCancel={() => setEditing(false)}
        />
      )}
      {event.status === 'cancelled' && (
        <p className="rounded-lg bg-muted p-3 text-sm">
          This event is cancelled. Existing records are retained; registration changes are disabled.
        </p>
      )}
      {canRegister && event.status !== 'cancelled' && (
        <div className="space-y-3 border-y py-4">
          <h3 className="text-sm font-medium">Register a person</h3>
          {choices.isPending ? (
            <output className="block text-sm">Loading member choices…</output>
          ) : choices.isError ? (
            <div role="alert">
              <p className="text-sm">Could not load member choices.</p>
              <Button variant="outline" onClick={() => void choices.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <MemberCombobox
              value={memberId}
              onChange={setMemberId}
              options={choices.data ?? []}
              emptyLabel="Choose a person"
            />
          )}
          <Button
            disabled={!memberId || mutation.isPending}
            onClick={() => memberId && mutation.mutate({ memberId, status: 'registered' })}
          >
            {mutation.isPending ? 'Saving…' : 'Register person'}
          </Button>
        </div>
      )}
      {!canSeeMembers ? (
        <p className="text-sm text-muted-foreground">
          Member access is required to view individual registrations.
        </p>
      ) : registrations.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No registrations yet.
          {canRegister ? ' Choose a person above to add the first registration.' : ''}
        </p>
      ) : (
        <ul className="divide-y">
          {registrations.map((row) => (
            <li
              key={row.memberId}
              className="flex flex-wrap items-center justify-between gap-3 py-3"
            >
              <div>
                <p className="font-medium">{row.displayName}</p>
                <p className="text-sm capitalize text-muted-foreground">
                  {row.status} · registered {new Date(row.registeredAt).toISOString().slice(0, 10)}
                </p>
              </div>
              {canRegister && event.status !== 'cancelled' && (
                <div className="flex flex-wrap gap-2">
                  {row.status !== 'attended' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={mutation.isPending}
                      onClick={() =>
                        mutation.mutate({ memberId: row.memberId, status: 'attended' })
                      }
                    >
                      Mark attended
                    </Button>
                  )}
                  {row.status !== 'registered' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={mutation.isPending}
                      onClick={() =>
                        mutation.mutate({ memberId: row.memberId, status: 'registered' })
                      }
                    >
                      {row.status === 'cancelled' ? 'Re-register' : 'Undo attendance'}
                    </Button>
                  )}
                  {row.status !== 'cancelled' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={mutation.isPending}
                      onClick={() =>
                        mutation.mutate({ memberId: row.memberId, status: 'cancelled' })
                      }
                    >
                      Cancel registration
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
