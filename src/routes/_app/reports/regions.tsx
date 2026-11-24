/**
 * Region scorecard and the leader accountability grid.
 *
 * The report that answers a question the app could not answer before: for each
 * cell, on each recent Sunday, did somebody actually walk that cell — and if a
 * region's figures look thin, is that the people or the leaders?
 *
 * Two deliberate choices shape what you see:
 *
 *  - **Only closed services appear.** Before a roll closes, "has not reported"
 *    is not a finding, it is a Sunday in progress. A grid that was red every
 *    Sunday morning would teach everyone to ignore it.
 *  - **"Reported" and "present" are shown as separate facts**, never merged
 *    into one number. A cell that reported nobody present is a real zero; a
 *    cell that never reported is an unanswered question. The whole point is
 *    that these stop looking identical.
 */
import { Fragment } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { BackLink } from '@/components/back-link'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Check, ChevronLeft, Minus } from 'lucide-react'
import { z } from 'zod'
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
import { accountabilityQueryOptions } from '@/lib/queries/cell-rolls'

const searchSchema = z.object({ services: z.coerce.number().int().min(1).max(12).optional() })

export const Route = createFileRoute('/_app/reports/regions')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ services: search.services ?? 6 }),
  loader: ({ context, deps }) =>
    context.queryClient.query(accountabilityQueryOptions(deps.services)),
  component: RegionAccountabilityPage,
})

function RegionAccountabilityPage() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const window = search.services ?? 6
  const { data } = useSuspenseQuery(accountabilityQueryOptions(window))

  const totalCells = data.cells.length
  const latest = data.services[0] ?? null

  /* Cells grouped under their region, in the server's region order. */
  const grouped = data.regions.map((region) => ({
    region,
    cells: data.cells.filter((c) => c.regionId === region.regionId),
  }))

  return (
    <div className="mx-auto w-full max-w-5xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/reports">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <header className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-light lg:text-3xl">Regions and reporting</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
            Whether each cell was actually walked through, by region. A cell that{' '}
            <span className="font-medium text-foreground">reported nobody present</span> is a real
            zero; a cell that <span className="font-medium text-foreground">never reported</span> is
            a question for its leader. Only gatherings whose roll has been closed are counted.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="window" className="text-xs text-muted-foreground">
            Last
          </label>
          <Select
            value={String(window)}
            onValueChange={(v) => navigate({ search: { services: Number(v) }, replace: true })}
          >
            <SelectTrigger id="window" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[4, 6, 8, 12].map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n} gatherings
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </header>

      {data.services.length === 0 ? (
        <p className="mt-8 rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
          No gathering has had its roll closed yet, so there is nothing to report on. Close a roll
          on the attendance screen and this fills in.
        </p>
      ) : (
        <>
          {/* --- the scorecard ------------------------------------------- */}
          <section className="mt-8">
            <h2 className="font-display text-xl font-light">Scorecard</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Reporting rate is across all {totalCells.toLocaleString()} cells ×{' '}
              {data.services.length} gatherings in this window.
            </p>

            <ul className="mt-4 divide-y rounded-xl border bg-card">
              {grouped.map(({ region, cells }) => (
                <li
                  key={region.regionId ?? 'none'}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:flex-nowrap"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{region.regionName}</span>
                      {region.regionId === null ? (
                        <Badge variant="outline" className="text-[10px]">
                          Needs filing
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {region.leaderName ?? (
                        <span className="text-destructive">No region leader</span>
                      )}
                      {' · '}
                      {region.cellCount.toLocaleString()}{' '}
                      {region.cellCount === 1 ? 'cell' : 'cells'}
                      {' · '}
                      {region.memberCount.toLocaleString()}{' '}
                      {region.memberCount === 1 ? 'member' : 'members'}
                    </p>
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="text-sm font-medium">
                      {Math.round(region.reportingRate * 100)}% reported
                    </p>
                    {latest ? (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {region.reportedLatest} of {cells.length} last time
                      </p>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {/* --- the grid ------------------------------------------------ */}
          <section className="mt-9">
            <h2 className="font-display text-xl font-light">Who reported, when</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              A tick means the cell was reported; the number under it is how many of its members
              were marked present.
            </p>

            <div className="mt-4 overflow-x-auto rounded-xl border bg-card">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="sticky left-0 z-10 bg-card px-4 py-2.5 text-left font-medium">
                      Cell
                    </th>
                    {data.services.map((s) => (
                      <th key={s.id} className="px-3 py-2.5 text-center font-medium">
                        <span className="block whitespace-nowrap">{formatServiceDate(s.date)}</span>
                        <span className="block text-[10px] font-normal text-muted-foreground">
                          {s.typeName}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {grouped.map(({ region, cells }) => (
                    /* A keyed Fragment, not `<>`: a region contributes a header
                       row plus its cells, and a bare fragment in a map has no
                       key to give React. */
                    <Fragment key={region.regionId ?? 'none'}>
                      <tr className="border-b bg-muted/40">
                        <td
                          colSpan={data.services.length + 1}
                          className="px-4 py-1.5 text-xs font-medium text-muted-foreground"
                        >
                          {region.regionName}
                        </td>
                      </tr>
                      {cells.map((c) => (
                        <tr key={c.cellId} className="border-b last:border-0">
                          <td className="sticky left-0 z-10 bg-card px-4 py-2.5">
                            <span className="block">{c.cellName}</span>
                            <span className="block text-xs text-muted-foreground">
                              {c.leaderName ?? 'No leader'} · {c.rosterSize}
                            </span>
                          </td>
                          {c.reported.map((r) => (
                            <td key={r.serviceId} className="px-3 py-2.5 text-center">
                              {r.completedAt ? (
                                <Check
                                  className="inline size-4 text-primary"
                                  aria-label="Reported"
                                />
                              ) : (
                                <Minus
                                  className="inline size-4 text-destructive/60"
                                  aria-label="Not reported"
                                />
                              )}
                              <span className="mt-0.5 block text-[10px] text-muted-foreground">
                                {r.markedCount}
                              </span>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  )
}
