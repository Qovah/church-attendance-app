/**
 * The reports hub.
 *
 * Ordered by what someone actually came here to do, not by what was easiest to
 * compute: the watchlist first, because it is the only report that asks you to
 * *act* on a person rather than read a number.
 */
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import {
  BarChart3,
  Cake,
  ChevronRight,
  ClipboardList,
  HeartPulse,
  Network,
  UserMinus,
} from 'lucide-react'
import { servicesQueryOptions } from '@/lib/queries/attendance'
import { watchlistQueryOptions } from '@/lib/queries/reports'

export const Route = createFileRoute('/_app/reports/')({
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.query(servicesQueryOptions),
      context.queryClient.query(watchlistQueryOptions(null)),
    ])
  },
  component: ReportsIndexPage,
})

function ReportsIndexPage() {
  const { data: watchlist } = useSuspenseQuery(watchlistQueryOptions(null))
  const { data: services } = useSuspenseQuery(servicesQueryOptions)

  const closed = services.services.filter((s) => s.closedAt)
  const latest = closed[0]
  const unclosed = services.services.filter((s) => !s.closedAt)

  return (
    <div className="mx-auto w-full max-w-3xl">
      <header>
        <h1 className="font-display text-3xl font-light">Reports</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Everything here counts only rolls that were closed. A gathering nobody marked shows as no
          data, never as everybody absent.
        </p>
      </header>

      {unclosed.length > 0 ? (
        <div className="mt-6 rounded-xl border border-primary/30 bg-primary/5 p-4">
          <p className="text-sm font-medium">
            {unclosed.length} {unclosed.length === 1 ? 'gathering is' : 'gatherings are'} still open
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            They are missing from every report below until someone closes them.
          </p>
          <ul className="mt-3 space-y-1.5">
            {unclosed.slice(0, 4).map((s) => (
              <li key={s.id}>
                <Link
                  to="/attendance/$serviceId"
                  params={{ serviceId: s.id }}
                  className="text-sm text-primary underline-offset-4 hover:underline"
                >
                  {s.typeName} · {s.date}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-8 grid gap-3 sm:grid-cols-2">
        <ReportCard
          to="/reports/watchlist"
          icon={UserMinus}
          title="Absence watchlist"
          blurb={
            watchlist.occasionsConsidered === 0
              ? 'Nothing to measure yet — no Sunday rolls have been closed.'
              : `${watchlist.rows.length} ${
                  watchlist.rows.length === 1 ? 'person has' : 'people have'
                } missed ${watchlist.threshold}+ in a row.`
          }
          emphasis={watchlist.rows.length > 0}
        />

        <ReportCard
          to="/reports/service"
          icon={ClipboardList}
          title="Service summary"
          blurb={
            latest
              ? `Latest: ${latest.typeName} · ${latest.date}, ${latest.presentCount} present.`
              : 'No closed gatherings yet.'
          }
        />

        <ReportCard
          to="/reports/trend"
          icon={BarChart3}
          title="Attendance trend"
          blurb={`${closed.length} closed ${closed.length === 1 ? 'gathering' : 'gatherings'} to chart.`}
        />

        <ReportCard
          to="/reports/groups"
          icon={Network}
          title="Cell comparison"
          blurb="Which cells need pastoral help."
        />

        <ReportCard
          to="/reports/birthdays"
          icon={Cake}
          title="Birthdays by month"
          blurb="Replaces the twelve spreadsheet tabs."
        />

        <ReportCard
          to="/dashboard"
          icon={HeartPulse}
          title="Roster health"
          blurb="Missing phones, unassigned members, pending duplicates."
        />
      </div>
    </div>
  )
}

function ReportCard({
  to,
  icon: Icon,
  title,
  blurb,
  emphasis,
}: {
  to: string
  icon: typeof BarChart3
  title: string
  blurb: string
  emphasis?: boolean
}) {
  return (
    <Link
      to={to}
      className={`group flex items-start gap-3 rounded-xl border p-4 transition-colors hover:bg-accent/5 ${
        emphasis ? 'border-primary/40 bg-card shadow-sm' : 'bg-card'
      }`}
    >
      <Icon
        className={`mt-0.5 size-5 shrink-0 ${emphasis ? 'text-primary' : 'text-muted-foreground'}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        <span className="mt-0.5 block text-sm text-muted-foreground">{blurb}</span>
      </span>
      <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
    </Link>
  )
}
