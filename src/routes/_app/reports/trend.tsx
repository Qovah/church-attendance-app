import { BackLink } from '@/components/back-link'
/**
 * Attendance over time.
 *
 * Shows named attendance against the door headcount on ONE axis — both are
 * counts of people, so a shared scale is honest and the gap between the lines
 * is the thing worth seeing: it is how much of the congregation the rolls
 * actually capture.
 */
import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import { z } from 'zod'
import { TrendChart } from '@/components/charts'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { formatServiceDate } from '@/lib/dates'
import { trendQueryOptions } from '@/lib/queries/reports'

const ALL = '__all__'

const searchSchema = z.object({
  type: z.string().optional(),
  limit: z.coerce.number().int().min(4).max(104).optional(),
})

export const Route = createFileRoute('/_app/reports/trend')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ type: search.type ?? null, limit: search.limit ?? 26 }),
  loader: ({ context, deps }) =>
    context.queryClient.query(trendQueryOptions(deps.type, deps.limit)),
  component: TrendPage,
})

function TrendPage() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const typeId = search.type ?? null
  const limit = search.limit ?? 26
  const { data } = useSuspenseQuery(trendQueryOptions(typeId, limit))

  const points = data.points.map((p) => ({
    label: `${p.typeName} · ${formatServiceDate(p.date)}`,
    sublabel: p.date.slice(5),
    value: p.present,
    reference: p.doorHeadcount,
  }))

  const totalNamed = data.points.reduce((n, p) => n + p.present, 0)
  const average = data.points.length > 0 ? Math.round(totalNamed / data.points.length) : 0
  const best = data.points.reduce<(typeof data.points)[number] | null>(
    (acc, p) => (acc === null || p.present > acc.present ? p : acc),
    null,
  )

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
          <h1 className="font-display text-3xl font-light">Attendance trend</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Closed gatherings only, oldest on the left.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Select
            value={typeId ?? ALL}
            onValueChange={(v) => navigate({ search: { type: v === ALL ? undefined : v, limit } })}
          >
            <SelectTrigger className="h-11 w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All gatherings</SelectItem>
              {data.types.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={String(limit)}
            onValueChange={(v) =>
              navigate({ search: { type: typeId ?? undefined, limit: Number(v) } })
            }
          >
            {/*
             * "Last 26" on its own reads as weeks, which it is not — these are
             * the last N *closed gatherings*, however long that spans. Say the
             * noun. The cell comparison screen already phrases it this way.
             */}
            <SelectTrigger className="h-11 w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[8, 13, 26, 52].map((n) => (
                <SelectItem key={n} value={String(n)}>
                  Last {n} gatherings
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </header>

      {data.points.length === 0 ? (
        <p className="mt-8 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          Nothing has been closed yet for this selection, so there is no trend to draw.
        </p>
      ) : (
        <>
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            <Stat label="Gatherings charted" value={String(data.points.length)} />
            <Stat label="Average present" value={String(average)} />
            <Stat
              label="Best attended"
              value={best ? `${best.present}` : '—'}
              note={best ? formatServiceDate(best.date) : undefined}
            />
          </div>

          <div className="mt-6 rounded-xl border bg-card p-4 sm:p-5">
            <h2 className="text-sm font-medium">People marked present</h2>
            <p className="mb-4 text-xs text-muted-foreground">
              Hover a point for the exact figures.
            </p>
            <TrendChart data={points} />
          </div>

          {/* A table view, so the figures are never available only as a picture. */}
          <details className="mt-4 rounded-xl border bg-card">
            <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
              Show these figures as a table
            </summary>
            <div className="overflow-x-auto border-t">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs uppercase tracking-wider text-muted-foreground">
                    <th className="px-4 py-2 font-medium">Gathering</th>
                    <th className="px-4 py-2 font-medium">Date</th>
                    <th className="px-4 py-2 text-right font-medium">Present</th>
                    <th className="px-4 py-2 text-right font-medium">At the door</th>
                    <th className="px-4 py-2 text-right font-medium">Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {data.points.map((p) => (
                    <tr key={p.serviceId} className="border-b last:border-0">
                      <td className="px-4 py-2">{p.typeName}</td>
                      <td className="px-4 py-2 text-muted-foreground">
                        {formatServiceDate(p.date)}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums">{p.present}</td>
                      <td className="px-4 py-2 text-right tabular-nums text-muted-foreground">
                        {p.doorHeadcount ?? '—'}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums text-muted-foreground">
                        {p.rate === null
                          ? '—'
                          : p.rate > 0 && p.rate * 100 < 1
                            ? '<1%'
                            : `${Math.round(p.rate * 100)}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </div>
  )
}

/*
 * No emphasised variant. These three cards are all just descriptions of what
 * you are looking at — none is a conclusion — so ringing one of them implied a
 * significance that was not there.
 */
function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="font-display text-3xl font-light tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{label}</p>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  )
}
