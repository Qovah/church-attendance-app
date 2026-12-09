import { BackLink } from '@/components/back-link'
/**
 * Service summary and absentee list for one gathering.
 *
 * The door headcount comparison is the point of this screen. "412 present" on
 * its own is unfalsifiable; "412 named against 480 counted at the door" says
 * the rolls are 86% complete and that 68 people walked in unrecorded. That gap
 * is the only honest measure of whether these numbers can be trusted at all.
 */
import { useMutation, useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { ChevronLeft, ChevronRight, FileDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { formatServiceDate } from '@/lib/dates'
import { formatPhoneForDisplay } from '@/lib/phone'
import { servicesQueryOptions } from '@/lib/queries/attendance'
import { saveBase64File } from '@/lib/download'
import { absenteesQueryOptions, serviceSummaryQueryOptions } from '@/lib/queries/reports'
import { downloadAbsenteesPdf } from '@/lib/server/reports'
import { useState } from 'react'
import { z } from 'zod'

const searchSchema = z.object({ serviceId: z.string().uuid().optional() })

/** Matches the member directory's page size, so the two feel the same. */
const PAGE_SIZE = 25

export const Route = createFileRoute('/_app/reports/service')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ serviceId: search.serviceId }),
  loader: async ({ context, deps }) => {
    const list = await context.queryClient.query(servicesQueryOptions)
    const chosen = deps.serviceId ?? list.services.find((s) => s.closedAt)?.id
    if (chosen) {
      await context.queryClient.query(serviceSummaryQueryOptions(chosen))
    }
    return { chosen: chosen ?? null }
  },
  component: ServiceReportPage,
})

/**
 * Never round a real turnout down to "0%".
 *
 * 3 people out of 910 is 0.33%, and `Math.round` turns that into a flat 0% —
 * which reads as "nobody came" when three people did. A nonzero numerator
 * always gets a nonzero reading.
 */
function percent(value: number | null): string {
  if (value === null) return '—'
  if (value === 0) return '0%'
  const pct = value * 100
  if (pct < 1) return '<1%'
  return `${Math.round(pct)}%`
}

function ServiceReportPage() {
  const { chosen } = Route.useLoaderData()
  const navigate = useNavigate({ from: Route.fullPath })
  const { data: list } = useSuspenseQuery(servicesQueryOptions)

  const closed = list.services.filter((s) => s.closedAt)

  if (!chosen) {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <BackLink to="/reports">
            <ChevronLeft className="size-4" />
            Back
          </BackLink>
        </Button>
        <h1 className="mt-4 font-display text-3xl font-light">Service summary</h1>
        <p className="mt-6 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          No gathering has been closed yet, so there is nothing to summarise. Take attendance and
          press &ldquo;Done — close attendance&rdquo; first.
        </p>
      </div>
    )
  }

  return (
    <div className="mx-auto w-full max-w-4xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/reports">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-3xl font-light">Service summary</h1>
        <Select value={chosen} onValueChange={(v) => navigate({ search: { serviceId: v } })}>
          <SelectTrigger className="h-11 w-full sm:w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {closed.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.typeName} · {formatServiceDate(s.date)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <Summary serviceId={chosen} />
      {/* key: changing the service remounts, which resets the page number. */}
      <Absentees key={chosen} serviceId={chosen} />
    </div>
  )
}

function Summary({ serviceId }: { serviceId: string }) {
  const { data } = useSuspenseQuery(serviceSummaryQueryOptions(serviceId))

  const completeness =
    data.service.doorHeadcount && data.service.doorHeadcount > 0
      ? data.present / data.service.doorHeadcount
      : null

  return (
    <section className="mt-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="New registrations" value={String(data.newRegistrations)} />
        <Stat label="Present" value={String(data.present)} />
        {/*
         * NOT "Absent". This counts the roll that was not ticked at THIS
         * service, which is a measure of how complete this roll is — not a
         * list of people who missed church. Somebody at first service only is
         * in this number for second service, and calling him absent is how a
         * faithful member ends up being asked where he was. The absentee list
         * below is the one that answers that, and it covers the whole day.
         */}
        <Stat
          label="Not marked at this service"
          value={data.absent === null ? 'Not closed' : String(data.absent)}
        />
        <Stat label="On the roll" value={String(data.eligible)} />
        <Stat label="Attendance rate" value={percent(data.attendanceRate)} />
      </div>

      {data.historicalLimited ? (
        <p className="mt-4 text-sm text-muted-foreground">
          Historical detail is limited for this service. Some breakdowns use current profiles
          because earlier history was not recorded.
        </p>
      ) : null}
      {data.service.doorHeadcount !== null ? (
        <div className="mt-3 rounded-xl border bg-card p-4">
          <p className="text-sm">
            <strong>{data.present}</strong> named against{' '}
            <strong>{data.service.doorHeadcount}</strong> counted at the door —{' '}
            {percent(completeness)} of the congregation has a name against it.
          </p>
          {completeness !== null && completeness < 0.9 ? (
            <p className="mt-1.5 text-sm text-muted-foreground">
              {data.service.doorHeadcount - data.present} people were counted at the door but have
              no record in the system — most likely first-timers who have not been added yet.
            </p>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">
          No door headcount was entered, so there is no way to tell how complete this roll is.
        </p>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <Breakdown title="Who came, by stage" rows={data.byStage} total={data.present} />
        <Breakdown title="Who came, by gender" rows={data.byGender} total={data.present} />
      </div>

      {data.firstTimers > 0 ? (
        <p className="mt-4 text-sm">
          <Badge variant="secondary">{data.firstTimers} first-timers</Badge>{' '}
          <span className="text-muted-foreground">came to this gathering.</span>
        </p>
      ) : null}
    </section>
  )
}

/*
 * All four read as peers. "Present" used to carry a primary border, but it
 * was unconditional — a highlight that is always on says nothing, and in this
 * palette a red border reads as a warning about the number rather than
 * emphasis on it. Where emphasis IS used elsewhere it is conditional: the
 * watchlist card lights up only when somebody has actually gone quiet.
 */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="font-display text-3xl font-light tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{label}</p>
    </div>
  )
}

function Breakdown({
  title,
  rows,
  total,
}: {
  title: string
  rows: { label: string; present: number }[]
  total: number
}) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{title}</p>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">Nobody was marked present.</p>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {rows.map((r) => (
            <li key={r.label}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span>{r.label}</span>
                <span className="tabular-nums text-muted-foreground">{r.present}</span>
              </div>
              {/* A bar, because a proportion is easier to compare than a number. */}
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: total > 0 ? `${(r.present / total) * 100}%` : '0%' }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Absentees({ serviceId }: { serviceId: string }) {
  /*
   * `useQuery`, not `useSuspenseQuery`: the absentee list legitimately refuses
   * for an unclosed roll, and a hand-edited `?serviceId=` in the URL should
   * show that refusal in place rather than throw the whole page to the error
   * boundary.
   */
  const { data, error, isPending } = useQuery({
    ...absenteesQueryOptions(serviceId),
    retry: false,
  })

  const pdf = useMutation({
    mutationFn: () => downloadAbsenteesPdf({ data: { serviceId } }),
    onSuccess: (result) => saveBase64File(result.base64, result.filename, 'application/pdf'),
    onError: (e: Error) => toast.error(e.message),
  })

  /*
   * Paginated in the browser, not the server: the list is already here in
   * full (it has to be, for the count and the PDF), so paging it is slicing
   * an array rather than a round trip. A badly marked service can put most of
   * the roll in here, and ~900 rows of DOM is both slow and unreadable.
   *
   * Paging state resets when the service changes because the caller gives
   * this component a `key` of the service id, so picking a different Sunday
   * while on page 12 remounts rather than leaving you on an empty page. That
   * is the reset, done by React, instead of a setState inside an effect.
   */
  const [page, setPage] = useState(0)

  const total = data?.absentees.length ?? 0
  const pageCount = Math.max(Math.ceil(total / PAGE_SIZE), 1)
  /* Clamp rather than trust state: the list can shrink under us if the roll
     is amended in another tab and the query refetches. */
  const safePage = Math.min(page, pageCount - 1)
  const first = safePage * PAGE_SIZE
  const pageRows = data?.absentees.slice(first, first + PAGE_SIZE) ?? []

  if (isPending) {
    return <p className="mt-10 text-sm text-muted-foreground">Working out who was missing…</p>
  }

  if (error) {
    return (
      <section className="mt-10">
        <h2 className="font-display text-2xl font-light">Absentees</h2>
        <p className="mt-3 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          {error.message}
        </p>
      </section>
    )
  }

  if (!data) return null

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-light">
            Absentees
            <span className="ml-2 text-base text-muted-foreground">({data.absentees.length})</span>
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {data.combinesServices
              ? `Nobody marked present at any service on ${formatServiceDate(data.date)} — ${data.countedServices
                  .map((service) => service.typeName)
                  .join(' or ')}. Someone who came to only one of them is not here.`
              : 'Grouped by cell, so follow-up can be handed to whoever leads it.'}
          </p>
        </div>
        <Button
          variant="outline"
          className="h-11"
          disabled={pdf.isPending}
          onClick={() => pdf.mutate()}
        >
          <FileDown className="size-4" />
          {pdf.isPending ? 'Building…' : 'PDF'}
        </Button>
      </div>

      {data.absentees.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          Everybody on the roll was marked present.
        </p>
      ) : (
        <>
          <ul className="mt-4 divide-y rounded-xl border bg-card">
            {pageRows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                <Link
                  to="/members/$memberId"
                  params={{ memberId: row.id }}
                  className="min-w-0 flex-1 truncate text-sm font-medium underline-offset-4 hover:underline"
                >
                  {row.displayName}
                </Link>
                <span className="text-xs text-muted-foreground">
                  {row.cellName ?? 'No cell'}
                  {row.leaderName ? ` · ${row.leaderName}` : ''}
                  {data.canSeeContacts && row.phoneE164
                    ? ` · ${formatPhoneForDisplay(row.phoneE164)}`
                    : ''}
                </span>
              </li>
            ))}
          </ul>

          {pageCount > 1 ? (
            <nav
              aria-label="Absentee list pages"
              className="mt-3 flex flex-wrap items-center justify-between gap-3"
            >
              <p className="text-xs text-muted-foreground">
                Showing {first + 1}–{Math.min(first + PAGE_SIZE, data.absentees.length)} of{' '}
                {data.absentees.length}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={safePage === 0}
                  onClick={() => setPage(Math.max(safePage - 1, 0))}
                >
                  <ChevronLeft className="size-4" />
                  Previous
                </Button>
                <span className="text-xs tabular-nums text-muted-foreground">
                  Page {safePage + 1} of {pageCount}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={safePage >= pageCount - 1}
                  onClick={() => setPage(Math.min(safePage + 1, pageCount - 1))}
                >
                  Next
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            </nav>
          ) : null}

          {/* The PDF is never paginated away — it always contains everybody. */}
          <p className="mt-2 text-xs text-muted-foreground">
            The PDF contains all {data.absentees.length}, not just this page.
          </p>
        </>
      )}
    </section>
  )
}
