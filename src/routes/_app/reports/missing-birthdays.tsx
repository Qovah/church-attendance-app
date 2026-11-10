import { BackLink } from '@/components/back-link'
/**
 * Who we still cannot wish a happy birthday.
 *
 * A worklist, not a report: every row is a person to go and ask. It exists
 * because the old registration form only ever captured a month, so automated
 * birthday messages have nobody to send to until somebody collects the days
 * (DECISIONS.md §3).
 *
 * Filterable by cell so a leader can be handed their own dozen names. That is
 * the whole design: a list of 910 gets abandoned, a list of twelve gets done.
 */
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { CakeSlice, ChevronLeft, ChevronRight } from 'lucide-react'
import { z } from 'zod'
import { MONTHS } from '@/components/member-form'
import { Button } from '@/components/ui/button'
import { formatPhoneForDisplay } from '@/lib/phone'
import { missingBirthdaysQueryOptions } from '@/lib/queries/reports'

const searchSchema = z.object({
  cell: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).optional(),
})

export const Route = createFileRoute('/_app/reports/missing-birthdays')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ cell: search.cell ?? null }),
  loader: ({ context, deps }) => context.queryClient.query(missingBirthdaysQueryOptions(deps.cell)),
  component: MissingBirthdaysPage,
})

function MissingBirthdaysPage() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const page = search.page ?? 1
  const { data } = useSuspenseQuery(missingBirthdaysQueryOptions(search.cell ?? null, page))
  const lastPage = Math.max(1, Math.ceil(data.matching / data.pageSize))

  const missing = data.total - data.withDate

  return (
    <div className="mx-auto w-full max-w-4xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/reports">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <header className="mt-4">
        <h1 className="font-display text-3xl font-light">Birthdays still to collect</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {data.withDate} of {data.total} active members have a day and month recorded.{' '}
          {missing === 1 ? 'One person does' : `${missing} do`} not, so a birthday message has
          nobody to reach. Add a date on the member&rsquo;s own page.
        </p>
      </header>

      {data.cells.length > 0 ? (
        <div className="-mx-1 mt-5 flex gap-1.5 overflow-x-auto px-1 pb-1">
          <Chip active={!search.cell} onClick={() => navigate({ search: {} })}>
            Everyone
          </Chip>
          {data.cells.map((c) => (
            <Chip
              key={c.id}
              active={search.cell === c.id}
              onClick={() => navigate({ search: search.cell === c.id ? {} : { cell: c.id } })}
            >
              {c.name}
            </Chip>
          ))}
        </div>
      ) : null}

      {data.rows.length === 0 ? (
        <p className="mt-6 flex items-center gap-3 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          <CakeSlice className="size-4 shrink-0 text-accent" />
          {search.cell
            ? 'Everyone in this cell has a full birthday recorded.'
            : 'Everyone active has a full birthday recorded.'}
        </p>
      ) : (
        <>
          <p className="mt-6 pb-2 text-xs text-muted-foreground">
            {data.rows.length} to ask. Those whose birth month we already know are first — they only
            need the day.
          </p>
          <ul className="divide-y rounded-xl border bg-card">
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
                  {row.birthMonth
                    ? `${MONTHS[row.birthMonth - 1]} — day unknown`
                    : 'Nothing recorded'}
                  {' · '}
                  {row.cellName ?? 'No cell'}
                  {data.canSeeContacts && row.phoneE164
                    ? ` · ${formatPhoneForDisplay(row.phoneE164)}`
                    : ''}
                </span>
              </li>
            ))}
          </ul>

          {lastPage > 1 ? (
            <nav
              aria-label="Pages"
              className="mt-4 flex items-center justify-between gap-3 text-sm"
            >
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() =>
                  navigate({
                    search: { ...(search.cell ? { cell: search.cell } : {}), page: page - 1 },
                  })
                }
              >
                <ChevronLeft className="size-4" />
                Previous
              </Button>

              <span className="text-xs text-muted-foreground tabular-nums">
                Page {page} of {lastPage}
              </span>

              <Button
                variant="outline"
                size="sm"
                disabled={page >= lastPage}
                onClick={() =>
                  navigate({
                    search: { ...(search.cell ? { cell: search.cell } : {}), page: page + 1 },
                  })
                }
              >
                Next
                <ChevronRight className="size-4" />
              </Button>
            </nav>
          ) : null}
        </>
      )}
    </div>
  )
}

function Chip({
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
