import { BackLink } from '@/components/back-link'
/**
 * Cell comparison — which cells need pastoral help.
 *
 * Sorted worst-rate first, deliberately. A table sorted alphabetically makes
 * you hunt for the problem; the point of this report is that the cell needing
 * attention is the first thing you read.
 *
 * The caveat under the heading is not boilerplate: a cell whose leader never
 * marks anyone looks identical to a cell nobody attends, and conflating those
 * two would send a pastor after the wrong people.
 */
import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import { z } from 'zod'
import { BarRows } from '@/components/charts'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { groupComparisonQueryOptions } from '@/lib/queries/reports'

const searchSchema = z.object({ services: z.coerce.number().int().min(1).max(26).optional() })

export const Route = createFileRoute('/_app/reports/groups')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ services: search.services ?? 8 }),
  loader: ({ context, deps }) =>
    context.queryClient.query(groupComparisonQueryOptions(deps.services)),
  component: GroupComparisonPage,
})

function GroupComparisonPage() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const window = search.services ?? 8
  const { data } = useSuspenseQuery(groupComparisonQueryOptions(window))

  const bars = data.rows.map((r) => ({
    key: r.cellId ?? 'none',
    label: r.cellName,
    sublabel: r.leaderName,
    value: r.rate ?? 0,
    detail:
      r.rate === null
        ? `${r.rosterSize} on the roll`
        : /*
           * Rounded, not `.toFixed(1)`. It is an average of whole people, and
           * "9.0 of 1003" invites the question of what a tenth of a person is.
           * The decimal was never telling anyone anything they could act on.
           */
          `${r.rate > 0 && r.rate * 100 < 1 ? '<1' : Math.round(r.rate * 100)}% · ${Math.round(r.averagePresent).toLocaleString()} of ${r.rosterSize.toLocaleString()}`,
  }))

  return (
    <div className="mx-auto w-full max-w-4xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/reports">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <header className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-light">Cell comparison</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Average attendance rate, lowest first.
          </p>
        </div>

        <Select
          value={String(window)}
          onValueChange={(v) => navigate({ search: { services: Number(v) } })}
        >
          <SelectTrigger className="h-11 w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[4, 8, 13, 26].map((n) => (
              <SelectItem key={n} value={String(n)}>
                Last {n} gatherings
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </header>

      {data.servicesConsidered === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          No qualifying gatherings have been closed, so there is nothing to compare. Cell sizes are
          shown below for reference only.
        </p>
      ) : (
        <p className="mt-5 rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
          Averaged over the last{' '}
          <strong className="text-foreground">{data.servicesConsidered}</strong> closed{' '}
          {data.servicesConsidered === 1 ? 'gathering' : 'gatherings'} that count toward the streak.{' '}
          <strong className="text-foreground">Read a low rate as a question, not a verdict:</strong>{' '}
          a cell whose leader never marks anyone looks exactly like a cell nobody attends. Check the
          service summary for how complete each roll was before drawing a conclusion.
        </p>
      )}

      <div className="mt-6 rounded-xl border bg-card p-4 sm:p-5">
        <BarRows data={bars} max={1} format={(v) => `${Math.round(v * 100)}%`} />
      </div>
    </div>
  )
}
