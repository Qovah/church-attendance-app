/**
 * Which gathering are we marking?
 *
 * This screen exists to be skipped. On a Sunday the service that matches
 * today's date and day-of-week is offered as one big button, so the normal
 * path from opening the app to tapping names is a single tap. Everything else
 * on the page is for the less common cases: a midweek meeting, or catching up
 * on a Sunday nobody marked.
 */
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { CalendarPlus, CheckCircle2, ChevronRight, CircleDashed } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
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
  type ServiceCadence,
  formatServiceDate,
  mostRecentOccurrence,
  todayLocal,
} from '@/lib/dates'
import type { Permission } from '@/lib/permission-catalog'
import { servicesQueryOptions } from '@/lib/queries/attendance'
import { openService } from '@/lib/server/attendance'

export const Route = createFileRoute('/_app/attendance/')({
  loader: ({ context }) => context.queryClient.query(servicesQueryOptions),
  component: AttendanceIndexPage,
})

function AttendanceIndexPage() {
  const { data } = useSuspenseQuery(servicesQueryOptions)
  const router = useRouter()
  const queryClient = useQueryClient()
  const { session } = Route.useRouteContext()
  const [pickerOpen, setPickerOpen] = useState(false)

  const canManageServices = (session.permissions as Permission[]).includes('services.create')

  const today = todayLocal()

  const open = useMutation({
    mutationFn: (input: { serviceTypeId: string; serviceDate: string }) =>
      openService({ data: input }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['services'] })
      setPickerOpen(false)
      router.navigate({ to: '/attendance/$serviceId', params: { serviceId: result.id } })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const todaysServices = data.services.filter((s) => s.date === today)
  const earlier = data.services.filter((s) => s.date !== today)

  /*
   * The one-tap path: tapping "First Service" creates today's gathering and
   * goes straight to marking. Offered only for the kinds of gathering that
   * actually fall today — a Sunday service has no business suggesting itself
   * on a Tuesday, and offering it every day taught people to ignore the list.
   *
   * "Due today" is `mostRecentOccurrence` landing on today, which gets the
   * monthly patterns right too: a first-Sunday service is due on the first
   * Sunday and not on the other three.
   *
   * A type with no fixed day (`occasional`, or no `dayOfWeek`) is never due,
   * so it never appears here. That is not a dead end: "Mark another date"
   * offers every type on any date, which is also how a special Sunday
   * service held on a Thursday still gets marked.
   */
  const untouchedToday = data.types.filter(
    (t) =>
      mostRecentOccurrence(t.dayOfWeek, t.cadence, t.weekOfMonth) === today &&
      !todaysServices.some((s) => s.typeName === t.name),
  )

  return (
    <div className="mx-auto w-full max-w-2xl px-5 py-8 pb-28 sm:px-8 lg:pb-12">
      <header>
        <h1 className="hidden lg:block font-display text-3xl font-light">Attendance</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Pick a gathering, then tap everyone who came.
        </p>
      </header>

      {todaysServices.length > 0 ? (
        <section className="mt-8">
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Today
          </h2>
          <ul className="mt-3 space-y-2">
            {todaysServices.map((s) => (
              <li key={s.id}>
                <ServiceRow
                  to={s.id}
                  title={s.typeName}
                  subtitle={
                    s.closedAt
                      ? `Closed · ${s.presentCount} present`
                      : `Open · ${s.presentCount} marked so far`
                  }
                  closed={Boolean(s.closedAt)}
                  emphasis
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {untouchedToday.length > 0 ? (
        <section className="mt-8">
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {todaysServices.length > 0 ? 'Also today' : 'Start marking'}
          </h2>
          <ul className="mt-3 space-y-2">
            {untouchedToday.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  disabled={open.isPending}
                  onClick={() => open.mutate({ serviceTypeId: t.id, serviceDate: today })}
                  className="flex w-full items-center gap-3 rounded-xl border border-dashed bg-card/40 px-4 py-4 text-left transition-colors hover:border-primary/50 hover:bg-accent/5 disabled:opacity-60"
                >
                  <CalendarPlus className="size-5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{t.name}</span>
                    <span className="block text-sm text-muted-foreground">
                      {formatServiceDate(today)} — not started
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/*
       * Most days of the week nothing is due, and an empty screen under
       * "Attendance" reads as a fault rather than as a Tuesday. Say which it
       * is, and point at the way to mark something anyway.
       */}
      {todaysServices.length === 0 && untouchedToday.length === 0 ? (
        <p className="mt-8 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
          Nothing is scheduled for {formatServiceDate(today)}. If a gathering happened anyway, or
          you are catching up on an earlier one, use “Mark another date”.
        </p>
      ) : null}

      <div className="mt-6">
        <Button variant="outline" onClick={() => setPickerOpen(true)} className="h-11">
          <CalendarPlus className="size-4" />
          Mark another date
        </Button>
      </div>

      {earlier.length > 0 ? (
        <section className="mt-10">
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Earlier
          </h2>
          <ul className="mt-3 space-y-2">
            {earlier.map((s) => (
              <li key={s.id}>
                <ServiceRow
                  to={s.id}
                  title={`${s.typeName}`}
                  subtitle={`${formatServiceDate(s.date)} · ${s.presentCount} present${
                    s.closedAt ? '' : ' · still open'
                  }`}
                  closed={Boolean(s.closedAt)}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {data.services.length === 0 && untouchedToday.length === 0 ? (
        <div className="mt-8 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          <p>No kinds of service have been set up yet, so there is nothing to mark against.</p>
          {/*
           * Offer the fix to whoever can apply it, rather than telling
           * everybody to go and find an administrator. Route guards are UX
           * only — `/services` authorises on the server — so showing this
           * link on a capability check is safe.
           */}
          {canManageServices ? (
            <Button asChild variant="outline" className="mt-4">
              <Link to="/services">
                <CalendarPlus className="size-4" />
                Set up your services
              </Link>
            </Button>
          ) : (
            <p className="mt-2">An administrator needs to add them first.</p>
          )}
        </div>
      ) : null}

      <BackdateDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        types={data.types}
        pending={open.isPending}
        onConfirm={(input) => open.mutate(input)}
      />
    </div>
  )
}

function ServiceRow({
  to,
  title,
  subtitle,
  closed,
  emphasis,
}: {
  to: string
  title: string
  subtitle: string
  closed: boolean
  emphasis?: boolean
}) {
  return (
    <Link
      to="/attendance/$serviceId"
      params={{ serviceId: to }}
      className={`flex items-center gap-3 rounded-xl border px-4 py-4 transition-colors hover:bg-accent/5 ${
        emphasis ? 'border-primary/40 bg-card shadow-sm' : 'bg-card'
      }`}
    >
      {closed ? (
        <CheckCircle2 className="size-5 shrink-0 text-accent" />
      ) : (
        <CircleDashed className="size-5 shrink-0 text-primary" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{title}</span>
        <span className="block text-sm text-muted-foreground">{subtitle}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  )
}

function BackdateDialog({
  open,
  onOpenChange,
  types,
  pending,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  types: {
    id: string
    name: string
    dayOfWeek: number | null
    cadence: ServiceCadence
    weekOfMonth: number | null
  }[]
  pending: boolean
  onConfirm: (input: { serviceTypeId: string; serviceDate: string }) => void
}) {
  const [typeId, setTypeId] = useState(types[0]?.id ?? '')
  const [date, setDate] = useState(todayLocal())
  /*
   * Tracks whether the date is still the one we suggested. Picking a service
   * re-suggests its usual day, but only until the user types a date of their
   * own — silently overwriting a date somebody deliberately chose, because
   * they then changed the service, would be worse than not helping at all.
   */
  const [dateTouched, setDateTouched] = useState(false)

  const chooseType = (id: string) => {
    setTypeId(id)
    if (dateTouched) return
    const t = types.find((x) => x.id === id)
    /* No pattern to go on (an occasional service) falls back to today. */
    setDate(
      (t ? mostRecentOccurrence(t.dayOfWeek, t.cadence, t.weekOfMonth) : null) ?? todayLocal(),
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark another date</DialogTitle>
          <DialogDescription>
            For catching up on a gathering nobody marked at the time. If attendance for that date
            already exists, this opens it rather than starting a second one.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2">
          <div className="space-y-2">
            <Label htmlFor="backdate-type">Kind of service</Label>
            <Select value={typeId} onValueChange={chooseType}>
              <SelectTrigger id="backdate-type" className="h-11 w-full">
                <SelectValue placeholder="Pick one" />
              </SelectTrigger>
              <SelectContent>
                {types.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="backdate-date">Date</Label>
            <Input
              id="backdate-date"
              type="date"
              max={todayLocal()}
              value={date}
              onChange={(e) => {
                setDateTouched(true)
                setDate(e.target.value)
              }}
              className="h-11"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={pending || !typeId || !date}
            onClick={() => onConfirm({ serviceTypeId: typeId, serviceDate: date })}
          >
            {pending ? 'Opening…' : 'Open attendance'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
