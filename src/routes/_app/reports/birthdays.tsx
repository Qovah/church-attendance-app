import { BackLink } from '@/components/back-link'
/**
 * Birthdays by month — the report that replaces twelve hand-maintained
 * spreadsheet tabs.
 *
 * Month only, never a date, because that is all the source data ever had. A
 * day-level birthday list would be right for new records and silently empty
 * for the 900 imported ones, which is worse than being coarse for everybody.
 */
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import { z } from 'zod'
import { MonthColumns } from '@/components/charts'
import { Button } from '@/components/ui/button'
import { MONTHS } from '@/components/member-form'
import { formatPhoneForDisplay } from '@/lib/phone'
import { birthdaysQueryOptions } from '@/lib/queries/reports'

const searchSchema = z.object({ month: z.coerce.number().int().min(1).max(12).optional() })

export const Route = createFileRoute('/_app/reports/birthdays')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ month: search.month ?? null }),
  loader: ({ context, deps }) => context.queryClient.query(birthdaysQueryOptions(deps.month)),
  component: BirthdaysPage,
})

function BirthdaysPage() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const { data } = useSuspenseQuery(birthdaysQueryOptions(search.month ?? null))

  const known = data.countByMonth.reduce((a, b) => a + b, 0)

  return (
    <div className="mx-auto w-full max-w-4xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/reports">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <header className="mt-4">
        <h1 className="font-display text-3xl font-light">Birthdays</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {/*
           * Says what is missing, not just what is shown. Most records hold a
           * month and no day, so "whose birthday is today?" has no answer for
           * them — and somebody will look for one. The worklist is where that
           * gets fixed.
           */}
          Grouped by month, because most records have no exact day. Days are collected one person at
          a time on the{' '}
          <Link to="/reports/missing-birthdays" className="underline underline-offset-4">
            birthdays still to collect
          </Link>{' '}
          list.
        </p>
      </header>

      <div className="mt-6 rounded-xl border bg-card p-4 sm:p-5">
        <h2 className="text-sm font-medium">Birthdays across the year</h2>
        <p className="mb-4 text-xs text-muted-foreground">
          Tap a month to list it. {known} of {known + data.missingBirthMonth} active members have a
          birth month recorded
          {data.missingBirthMonth > 0
            ? `; ${data.missingBirthMonth} ${data.missingBirthMonth === 1 ? 'does' : 'do'} not`
            : ''}
          .
        </p>
        <MonthColumns
          counts={data.countByMonth}
          selected={data.month}
          onSelect={(m) => navigate({ search: { month: m } })}
        />
      </div>

      <h2 className="mt-8 font-display text-2xl font-light">
        {MONTHS[data.month - 1]}
        <span className="ml-2 text-base text-muted-foreground">({data.rows.length})</span>
      </h2>

      {data.rows.length === 0 ? (
        <p className="mt-3 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          Nobody on the roll has a birthday recorded in {MONTHS[data.month - 1]}.
        </p>
      ) : (
        <ul className="mt-3 divide-y rounded-xl border bg-card">
          {data.rows.map((row) => (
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
                {data.canSeeContacts && row.phoneE164
                  ? ` · ${formatPhoneForDisplay(row.phoneE164)}`
                  : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
