// oxlint-disable jsx-a11y/no-autofocus -- Focusing the name field of a dialog
// the user deliberately opened saves a tap before typing, and a screen-reader
// user lands on a labelled input inside a titled dialog.
/**
 * The kinds of gathering the church holds.
 *
 * Mostly an ordinary CRUD screen, with one exception that drives its layout:
 * the "counts toward follow-up" switch edits the past. Everything else here is
 * reversible and local — a rename, a reordering, an archive. That switch
 * silently rewrites the watchlist backwards over every gathering of that kind
 * ever closed, so it is the one control that cannot be a quiet checkbox inside
 * an edit form. It sits on the row where its state is readable at a glance,
 * and it routes through a confirmation that names the number of services it is
 * about to reinterpret.
 */
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronUp,
  CalendarDays,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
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
import { Switch } from '@/components/ui/switch'
import {
  DAY_NAMES,
  type ServiceCadence,
  WEEK_OF_MONTH_LABELS,
  describeSchedule,
  formatServiceDate,
} from '@/lib/dates'
import { serviceTypesQueryOptions } from '@/lib/queries/service-types'
import {
  type ServiceTypeRow,
  createServiceType,
  deleteServiceType,
  reorderServiceType,
  setAbsenceCounting,
  setServiceTypeActive,
  updateServiceType,
} from '@/lib/server/service-types'

export const Route = createFileRoute('/_app/services')({
  loader: ({ context }) => context.queryClient.query(serviceTypesQueryOptions),
  component: ServicesPage,
})

/** Select cannot hold an empty value, so the "unset" options need sentinels. */
const NO_DAY = '__none__'
const ANY_WEEK = '__any__'

function ServicesPage() {
  const { data } = useSuspenseQuery(serviceTypesQueryOptions)
  const queryClient = useQueryClient()

  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<ServiceTypeRow | null>(null)
  const [deleting, setDeleting] = useState<ServiceTypeRow | null>(null)
  const [togglingAbsence, setTogglingAbsence] = useState<ServiceTypeRow | null>(null)

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['service-types'] })

  /*
   * Also invalidated: the attendance screen's type list and every report that
   * groups by service type. Renaming a service here changes what those screens
   * say, and leaving them on a stale cache would show two different names for
   * the same gathering in one session.
   */
  const refreshAll = async () => {
    await refresh()
    await queryClient.invalidateQueries({ queryKey: ['services'] })
    await queryClient.invalidateQueries({ queryKey: ['report'] })
  }

  const toggleActive = useMutation({
    mutationFn: (t: ServiceTypeRow) =>
      setServiceTypeActive({ data: { id: t.id, isActive: !t.isActive } }),
    onSuccess: async () => {
      await refreshAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const reorder = useMutation({
    mutationFn: (input: { id: string; direction: 'up' | 'down' }) =>
      reorderServiceType({ data: input }),
    onSuccess: async () => {
      await refreshAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const active = data.types.filter((t) => t.isActive)
  const archived = data.types.filter((t) => !t.isActive)
  const counted = active.filter((t) => t.countsTowardAbsenceStreak)

  return (
    <div className="mx-auto w-full max-w-3xl px-5 py-8 pb-28 sm:px-8 lg:pb-12">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="hidden lg:block font-display text-3xl font-light">Services</h1>
          <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
            The kinds of gathering you take attendance for. These are the buttons your team sees on
            a Sunday morning, in this order.
          </p>
        </div>
        <Button onClick={() => setCreating(true)} className="shrink-0">
          <Plus className="size-4" />
          Add a service
        </Button>
      </header>

      {/*
       * The absence rule is the consequence of this screen that nobody would
       * think to look for, so it is stated up front rather than left to be
       * discovered one switch at a time.
       */}
      {active.length > 0 ? (
        <p className="mt-6 rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">
          {counted.length === 0 ? (
            <>
              <TriangleAlert className="mr-1.5 inline size-4 align-text-bottom text-destructive" />
              None of these count toward pastoral follow-up, so the watchlist will stay empty. Turn
              on “Counts toward follow-up” for your main service.
            </>
          ) : (
            <>
              Missing{' '}
              <span className="font-medium text-foreground">
                {counted.map((t) => t.name).join(' or ')}
              </span>{' '}
              is what puts a member on the follow-up list. The others are tracked but never counted
              against anyone.
            </>
          )}
        </p>
      ) : null}

      {data.types.length === 0 ? (
        <p className="mt-8 rounded-xl border border-dashed px-5 py-10 text-center text-sm text-muted-foreground">
          No kinds of service yet. Add your first one — most churches start with the Sunday
          services, then add midweek and prayer meetings.
        </p>
      ) : null}

      {active.length > 0 ? (
        <ul className="mt-6 divide-y rounded-xl border bg-card">
          {active.map((t, i) => (
            <ServiceTypeRowItem
              key={t.id}
              type={t}
              isFirst={i === 0}
              isLast={i === active.length - 1}
              busy={reorder.isPending || toggleActive.isPending}
              onEdit={() => setEditing(t)}
              onDelete={() => setDeleting(t)}
              onToggleAbsence={() => setTogglingAbsence(t)}
              onToggleActive={() => toggleActive.mutate(t)}
              onReorder={(direction) => reorder.mutate({ id: t.id, direction })}
            />
          ))}
        </ul>
      ) : null}

      {archived.length > 0 ? (
        <section className="mt-10">
          <h2 className="font-display text-xl font-light">Archived</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Not offered on the attendance screen any more. Their past figures are untouched and
            still appear in reports.
          </p>
          <ul className="mt-4 divide-y rounded-xl border bg-card">
            {archived.map((t) => (
              <ServiceTypeRowItem
                key={t.id}
                type={t}
                isFirst
                isLast
                busy={reorder.isPending || toggleActive.isPending}
                onEdit={() => setEditing(t)}
                onDelete={() => setDeleting(t)}
                onToggleAbsence={() => setTogglingAbsence(t)}
                onToggleActive={() => toggleActive.mutate(t)}
                onReorder={(direction) => reorder.mutate({ id: t.id, direction })}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {creating ? <CreateDialog onClose={() => setCreating(false)} onDone={refreshAll} /> : null}

      {editing ? (
        <EditDialog type={editing} onClose={() => setEditing(null)} onDone={refreshAll} />
      ) : null}

      {deleting ? (
        <DeleteDialog type={deleting} onClose={() => setDeleting(null)} onDone={refreshAll} />
      ) : null}

      {togglingAbsence ? (
        <AbsenceDialog
          type={togglingAbsence}
          onClose={() => setTogglingAbsence(null)}
          onDone={refreshAll}
        />
      ) : null}
    </div>
  )
}

function ServiceTypeRowItem({
  type: t,
  isFirst,
  isLast,
  busy,
  onEdit,
  onDelete,
  onToggleAbsence,
  onToggleActive,
  onReorder,
}: {
  type: ServiceTypeRow
  isFirst: boolean
  isLast: boolean
  busy: boolean
  onEdit: () => void
  onDelete: () => void
  onToggleAbsence: () => void
  onToggleActive: () => void
  onReorder: (direction: 'up' | 'down') => void
}) {
  const switchId = `counts-${t.id}`

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:flex-nowrap">
      {t.isActive ? (
        <div className="flex shrink-0 flex-col">
          <Button
            variant="ghost"
            size="sm"
            disabled={isFirst || busy}
            onClick={() => onReorder('up')}
            className="h-6 px-1.5"
            title="Move up"
          >
            <ChevronUp className="size-4" />
            <span className="sr-only">Move {t.name} up</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={isLast || busy}
            onClick={() => onReorder('down')}
            className="h-6 px-1.5"
            title="Move down"
          >
            <ChevronDown className="size-4" />
            <span className="sr-only">Move {t.name} down</span>
          </Button>
        </div>
      ) : null}

      {/*
       * `basis-0` would let the name column be squeezed to one word per line
       * on a phone, because the controls beside it do not shrink. Given most
       * of the row, it wraps like a sentence instead.
       */}
      <div className="min-w-0 flex-1 basis-[55%] sm:basis-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className={t.isActive ? 'font-medium' : 'font-medium text-muted-foreground'}>
            {t.name}
          </span>
          {t.openCount > 0 ? (
            <Badge variant="outline" className="text-[10px]">
              {t.openCount} open
            </Badge>
          ) : null}
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <CalendarDays className="size-3" />
            {describeSchedule(t.dayOfWeek, t.defaultStartTime, t.cadence, t.weekOfMonth)}
          </span>
          <span>
            {t.serviceCount === 0
              ? 'Never held'
              : `${t.serviceCount.toLocaleString()} ${t.serviceCount === 1 ? 'gathering' : 'gatherings'}`}
          </span>
          {t.lastHeld ? <span>Last {formatServiceDate(t.lastHeld)}</span> : null}
        </p>
      </div>

      {/* On a phone the controls take their own line under the name. */}
      <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:shrink-0 sm:justify-end">
        {/*
         * Labelled in full rather than left as a bare switch: "counts" alone
         * does not say counts toward *what*, and the thing it counts toward
         * is someone getting a phone call.
         */}
        <label
          htmlFor={switchId}
          className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground"
        >
          <Switch
            id={switchId}
            checked={t.countsTowardAbsenceStreak}
            onCheckedChange={onToggleAbsence}
          />
          <span className="hidden sm:inline">Counts toward follow-up</span>
          <span className="sm:hidden">Follow-up</span>
        </label>

        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={onEdit}>
            <Pencil className="size-4" />
            <span className="sr-only">Edit {t.name}</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={onToggleActive}
            title={t.isActive ? 'Archive' : 'Restore'}
          >
            {t.isActive ? <Archive className="size-4" /> : <ArchiveRestore className="size-4" />}
            <span className="sr-only">
              {t.isActive ? 'Archive' : 'Restore'} {t.name}
            </span>
          </Button>
          {/*
           * Delete is offered only for a type nothing was ever held under —
           * the typo case. Once there is history, archiving is the only
           * non-destructive option and the server refuses anyway.
           */}
          {t.serviceCount === 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={onDelete}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              title="Delete permanently"
            >
              <Trash2 className="size-4" />
              <span className="sr-only">Delete {t.name}</span>
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  )
}

/** The schedule fields, shared by the create and edit dialogs. */
function ScheduleFields({
  name,
  setName,
  cadence,
  setCadence,
  week,
  setWeek,
  day,
  setDay,
  time,
  setTime,
}: {
  name: string
  setName: (v: string) => void
  cadence: ServiceCadence
  setCadence: (v: ServiceCadence) => void
  week: string
  setWeek: (v: string) => void
  day: string
  setDay: (v: string) => void
  time: string
  setTime: (v: string) => void
}) {
  /*
   * An occasional service has no day to ask about, and the week-of-month
   * question only makes sense monthly. Hiding them rather than disabling them
   * keeps the form honest about what it is actually storing — the server
   * drops both in exactly these cases.
   */
  const showDay = cadence !== 'occasional'
  const showWeek = cadence === 'monthly' && day !== NO_DAY

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="st-name">Name</Label>
        <Input
          id="st-name"
          autoFocus
          required
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. First Service"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="st-cadence">How often</Label>
        <Select value={cadence} onValueChange={(v) => setCadence(v as ServiceCadence)}>
          <SelectTrigger id="st-cadence" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="weekly">Every week</SelectItem>
            <SelectItem value="monthly">Once a month</SelectItem>
            <SelectItem value="occasional">Now and then</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {showWeek ? (
          <div className="space-y-2">
            <Label htmlFor="st-week">Which one</Label>
            <Select value={week} onValueChange={setWeek}>
              <SelectTrigger id="st-week" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY_WEEK}>Any</SelectItem>
                {WEEK_OF_MONTH_LABELS.map((w) => (
                  <SelectItem key={w.value} value={String(w.value)}>
                    {w.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {showDay ? (
          <div className="space-y-2">
            <Label htmlFor="st-day">{cadence === 'monthly' ? 'Day' : 'Usual day'}</Label>
            <Select value={day} onValueChange={setDay}>
              <SelectTrigger id="st-day" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_DAY}>No fixed day</SelectItem>
                {DAY_NAMES.map((d, i) => (
                  <SelectItem key={d} value={String(i)}>
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <div className="space-y-2">
          <Label htmlFor="st-time">Usual start time</Label>
          <Input id="st-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
      </div>

      {/*
       * Echoing the stored schedule back in the same words the list uses lets
       * someone check they have said what they meant — "Last Sunday of the
       * month" is easy to pick by accident when you wanted "First".
       */}
      <p className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        This will read as{' '}
        <span className="font-medium text-foreground">
          {describeSchedule(
            day === NO_DAY ? null : Number(day),
            time || null,
            cadence,
            week === ANY_WEEK ? null : Number(week),
          )}
        </span>
        . It is only a hint for the date the app suggests first — a service held on an unusual day
        can still be marked normally.
      </p>
    </>
  )
}

function CreateDialog({
  onClose,
  onDone,
}: {
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const [name, setName] = useState('')
  const [cadence, setCadence] = useState<ServiceCadence>('weekly')
  const [week, setWeek] = useState(ANY_WEEK)
  const [day, setDay] = useState(NO_DAY)
  const [time, setTime] = useState('')
  const [counts, setCounts] = useState(false)

  const mutation = useMutation({
    mutationFn: () =>
      createServiceType({
        data: {
          name,
          cadence,
          weekOfMonth: week === ANY_WEEK ? null : Number(week),
          dayOfWeek: day === NO_DAY ? null : Number(day),
          defaultStartTime: time || null,
          countsTowardAbsenceStreak: counts,
        },
      }),
    onSuccess: async (r) => {
      toast.success(`${r.name} added`)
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
            <DialogTitle>Add a kind of service</DialogTitle>
            <DialogDescription>
              It will appear on the attendance screen straight away, at the bottom of the list.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <ScheduleFields
              name={name}
              setName={setName}
              cadence={cadence}
              setCadence={setCadence}
              week={week}
              setWeek={setWeek}
              day={day}
              setDay={setDay}
              time={time}
              setTime={setTime}
            />

            <label
              htmlFor="st-counts"
              className="flex cursor-pointer items-start gap-3 rounded-lg border p-3"
            >
              <Switch
                id="st-counts"
                checked={counts}
                onCheckedChange={setCounts}
                className="mt-0.5"
                /*
                 * Named by the heading alone and described by the hint.
                 * Without this the wrapping label makes the whole paragraph
                 * the switch's accessible name, so a screen reader announces
                 * three sentences before saying whether it is on.
                 */
                aria-labelledby="st-counts-title"
                aria-describedby="st-counts-hint"
              />
              <span className="min-w-0">
                <span id="st-counts-title" className="block text-sm font-medium">
                  Counts toward follow-up
                </span>
                <span id="st-counts-hint" className="block text-xs text-muted-foreground">
                  Turn this on only for the services everyone is expected at. Missing three in a row
                  puts a member on the pastoral follow-up list — so leaving it on for a prayer
                  meeting flags everybody who simply does not come to prayer meetings.
                </span>
              </span>
            </label>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending || name.trim().length < 2}>
              {mutation.isPending ? 'Adding…' : 'Add service'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function EditDialog({
  type: t,
  onClose,
  onDone,
}: {
  type: ServiceTypeRow
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const [name, setName] = useState(t.name)
  const [cadence, setCadence] = useState<ServiceCadence>(t.cadence)
  const [week, setWeek] = useState(t.weekOfMonth === null ? ANY_WEEK : String(t.weekOfMonth))
  const [day, setDay] = useState(t.dayOfWeek === null ? NO_DAY : String(t.dayOfWeek))
  const [time, setTime] = useState(t.defaultStartTime ?? '')

  const mutation = useMutation({
    mutationFn: () =>
      updateServiceType({
        data: {
          id: t.id,
          name,
          cadence,
          weekOfMonth: week === ANY_WEEK ? null : Number(week),
          dayOfWeek: day === NO_DAY ? null : Number(day),
          defaultStartTime: time || null,
        },
      }),
    onSuccess: async () => {
      toast.success('Saved')
      await onDone()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const renaming = name.trim() !== t.name && t.serviceCount > 0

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
            <DialogTitle>Edit {t.name}</DialogTitle>
            <DialogDescription>
              Changing the name here changes it everywhere, including in past reports.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <ScheduleFields
              name={name}
              setName={setName}
              cadence={cadence}
              setCadence={setCadence}
              week={week}
              setWeek={setWeek}
              day={day}
              setDay={setDay}
              time={time}
              setTime={setTime}
            />

            {/*
             * Shown rather than blocked. A retroactive rename is usually
             * exactly what you want — it is how you fix a typo that has been
             * on every report for a year — but it is worth knowing it is not
             * scoped to future services before you press save.
             */}
            {renaming ? (
              <p className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {t.serviceCount.toLocaleString()} past{' '}
                {t.serviceCount === 1 ? 'gathering' : 'gatherings'} will be relabelled “
                {name.trim()}”. Nothing else about them changes.
              </p>
            ) : null}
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
 * Confirms a change to `countsTowardAbsenceStreak`.
 *
 * The whole reason this dialog exists is the sentence about history. Absence
 * is derived on read, so there is no "from now on" version of this change —
 * the follow-up list is recomputed from scratch every time anyone opens it.
 */
function AbsenceDialog({
  type: t,
  onClose,
  onDone,
}: {
  type: ServiceTypeRow
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const next = !t.countsTowardAbsenceStreak

  const mutation = useMutation({
    mutationFn: () => setAbsenceCounting({ data: { id: t.id, countsTowardAbsenceStreak: next } }),
    onSuccess: async () => {
      toast.success(
        next
          ? `Missing ${t.name} now counts toward follow-up`
          : `Missing ${t.name} no longer counts toward follow-up`,
      )
      await onDone()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {next ? `Count ${t.name} toward follow-up?` : `Stop counting ${t.name}?`}
          </DialogTitle>
          <DialogDescription>
            {next
              ? 'Members who miss three qualifying services in a row are flagged for a pastoral visit.'
              : 'Missing this gathering will no longer contribute to anyone’s absence streak.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2 text-sm">
          {t.closedCount > 0 ? (
            <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5">
              <TriangleAlert className="mr-1.5 inline size-4 align-text-bottom text-destructive" />
              This applies to the past as well as the future.{' '}
              <span className="font-medium">
                {t.closedCount.toLocaleString()} closed{' '}
                {t.closedCount === 1 ? 'gathering' : 'gatherings'}
              </span>{' '}
              will be {next ? 'counted' : 'discounted'} immediately, so the follow-up list will
              change as soon as you save.
            </p>
          ) : (
            <p className="text-muted-foreground">
              {t.name} has no closed gatherings yet, so nothing changes until you start marking and
              closing rolls for it.
            </p>
          )}

          {next ? (
            <p className="text-muted-foreground">
              Only do this for gatherings the whole church is expected at. Turning it on for an
              optional meeting flags everyone who simply does not attend it, which buries the people
              who have actually gone quiet.
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={next ? 'default' : 'outline'}
            disabled={mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? 'Saving…' : next ? 'Yes, count it' : 'Yes, stop counting it'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDialog({
  type: t,
  onClose,
  onDone,
}: {
  type: ServiceTypeRow
  onClose: () => void
  onDone: () => Promise<unknown>
}) {
  const mutation = useMutation({
    mutationFn: () => deleteServiceType({ data: { id: t.id } }),
    onSuccess: async (r) => {
      toast.success(`${r.name} deleted`)
      await onDone()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {t.name}?</DialogTitle>
          <DialogDescription>
            No gathering has ever been held under this one, so there is nothing to lose. This cannot
            be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? 'Deleting…' : 'Delete'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
