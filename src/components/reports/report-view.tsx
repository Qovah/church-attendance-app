import { reportDateLabel as reportDate } from '@/lib/reporting'
import { useMutation } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useId, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  BarChart3,
  Cake,
  CalendarPlus,
  ClipboardList,
  Network,
  UserMinus,
  FileSpreadsheet,
  RefreshCw,
} from 'lucide-react'
import { BarRows, TrendChart } from '@/components/charts'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { saveBase64File } from '@/lib/download'
import { reportAreas, reportTitles } from '@/lib/reporting'
import type {
  ChurchReport,
  ReportArea,
  ReportFilters,
  ReportMetric,
  ReportTable,
} from '@/lib/reporting'
import { exportChurchReport } from '@/lib/server/church-reports'
import { ReportFiltersForm } from './report-filters'

const descriptions: Record<ReportArea, string> = {
  overview: 'People, participation, and care at a glance.',
  people: 'Understand your congregation and how membership is changing.',
  services: 'Explore attendance and registrations across your gatherings.',
  visitors: 'See who is new, who returns, and how people are finding a place in the church.',
  groups: 'Understand membership, participation, and people without a group.',
  care: 'Keep track of follow-up, outstanding care, and the people doing the work.',
  quality: 'Find incomplete records and attendance submissions that need attention.',
}

function formatValue(value: number | null, metric?: ReportMetric): string {
  if (value === null) return 'Not available'
  return metric?.unit === 'percent'
    ? `${Math.round(value * 10) / 10}%`
    : value.toLocaleString(undefined, { maximumFractionDigits: 1 })
}

type ExportFormat = 'pdf' | 'xlsx' | 'csv'
function DetailTable({
  table,
  onExport,
  exporting,
}: {
  table: ReportTable
  onExport?: (format: ExportFormat) => void
  exporting: boolean
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const searchId = useId()
  const filtered = table.rows.filter((row) =>
    row.cells.some((cell) =>
      String(cell ?? '')
        .toLowerCase()
        .includes(query.toLowerCase()),
    ),
  )
  const pageCount = Math.max(1, Math.ceil(filtered.length / 25))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = filtered.slice(currentPage * 25, (currentPage + 1) * 25)
  return (
    <section
      id={`report-table-${table.key}`}
      tabIndex={-1}
      className="scroll-mt-24 rounded-xl border bg-card"
      aria-labelledby={`${searchId}-title`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4 sm:p-5">
        <div>
          <h2 id={`${searchId}-title`} className="font-medium">
            {table.title}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {table.rows.length.toLocaleString()} records in this selection
          </p>
        </div>
        {onExport ? (
          <div className="flex flex-wrap gap-2" aria-label={`Download ${table.title}`}>
            {(['pdf', 'csv', 'xlsx'] as const).map((format) => (
              <Button
                key={format}
                variant="outline"
                size="sm"
                disabled={exporting}
                onClick={() => onExport(format)}
                aria-label={`Download ${table.title} as ${format.toUpperCase()}`}
              >
                {format === 'xlsx' ? 'Spreadsheet' : format.toUpperCase()}
              </Button>
            ))}
            <p className="w-full text-xs text-muted-foreground">
              Downloads include all records in this section using the report filters.
            </p>
          </div>
        ) : null}
        {table.rows.length > 0 ? (
          <div className="w-full sm:w-60">
            <label htmlFor={searchId} className="sr-only">
              Search {table.title}
            </label>
            <Input
              id={searchId}
              type="search"
              placeholder="Search these records…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setPage(0)
              }}
            />
          </div>
        ) : null}
      </div>
      {visible.length > 0 ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">{table.title}</caption>
              <thead>
                <tr className="border-b bg-muted/30">
                  {table.columns.map((column, i) => (
                    <th
                      key={`${column}-${i}`}
                      scope="col"
                      className="px-4 py-3 font-medium whitespace-nowrap"
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => (
                  <tr key={row.id} className="border-b last:border-0 hover:bg-muted/20">
                    {row.cells.map((cell, i) => (
                      <td key={`${row.id}-${i}`} className="px-4 py-3 align-top tabular-nums">
                        {i === 0 && row.href ? (
                          <Link
                            to={row.href}
                            className="font-medium text-primary underline-offset-4 hover:underline"
                          >
                            {cell ?? 'View record'}
                          </Link>
                        ) : (
                          (cell ?? <span className="text-muted-foreground">Not recorded</span>)
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs text-muted-foreground">
            <span>
              Showing {currentPage * 25 + 1}–{Math.min((currentPage + 1) * 25, filtered.length)} of{' '}
              {filtered.length.toLocaleString()}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-9"
                aria-label={`Previous page of ${table.title}`}
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span>
                {currentPage + 1} / {pageCount}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-9"
                aria-label={`Next page of ${table.title}`}
                disabled={currentPage + 1 >= pageCount}
                onClick={() => setPage(currentPage + 1)}
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        </>
      ) : (
        <div className="p-6 text-sm text-muted-foreground">
          <p>
            {query ? 'No records match your search.' : 'No records match this reporting selection.'}
          </p>
          {query ? (
            <Button
              variant="link"
              className="mt-2 h-auto p-0"
              onClick={() => {
                setQuery('')
                setPage(0)
              }}
            >
              Clear search
            </Button>
          ) : (
            <a
              href="#report-filters"
              className="mt-2 inline-block text-primary underline underline-offset-4"
            >
              Adjust dates and filters
            </a>
          )}
        </div>
      )}
    </section>
  )
}

export function ReportView({
  report,
  onApply,
  pending,
  onRefresh,
}: {
  report: ChurchReport
  onApply: (filters: ReportFilters) => void
  pending: boolean
  onRefresh: () => void
}) {
  const exportMutation = useMutation({
    mutationFn: async ({ format, tableKey }: { format: ExportFormat; tableKey?: string }) => {
      const result = await exportChurchReport({
        data: { area: report.area, ...report.filters, format, tableKey },
      })
      saveBase64File(
        result.base64,
        result.filename,
        format === 'pdf'
          ? 'application/pdf'
          : format === 'csv'
            ? 'text/csv;charset=utf-8'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      )
    },
  })
  const registrationStages = report.breakdowns.find(
    (breakdown) => breakdown.tableKey === 'registrations',
  )
  const otherBreakdowns = report.breakdowns.filter(
    (breakdown) => breakdown.tableKey !== 'registrations',
  )
  const register =
    report.area === 'overview'
      ? report.metrics.find((metric) => metric.key === 'registered')
      : undefined
  const headlineMetrics =
    report.area === 'overview'
      ? report.metrics.filter((metric) => metric.key !== 'registered')
      : report.metrics
  const periodLabel =
    report.filters.from === report.filters.to
      ? reportDate(report.filters.from)
      : `${reportDate(report.filters.from)} – ${reportDate(report.filters.to)}`
  const rangeSearch = {
    from: report.filters.from,
    to: report.filters.to,
    compare: report.filters.compare,
    compareFrom: report.filters.compareFrom,
    compareTo: report.filters.compareTo,
  }
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-widest text-muted-foreground">
            Church reports
          </p>
          <h1 className="font-display text-3xl font-light sm:text-4xl">{report.title}</h1>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground">{descriptions[report.area]}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={pending} onClick={onRefresh}>
            <RefreshCw className={`size-4 ${pending ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {report.canExport ? (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={exportMutation.isPending}
                onClick={() => exportMutation.mutate({ format: 'pdf' })}
              >
                <ArrowDownToLine data-icon="inline-start" />
                PDF summary
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={exportMutation.isPending}
                onClick={() => exportMutation.mutate({ format: 'xlsx' })}
              >
                <FileSpreadsheet data-icon="inline-start" />
                Spreadsheet
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={exportMutation.isPending}
                onClick={() => exportMutation.mutate({ format: 'csv' })}
              >
                CSV
              </Button>
            </>
          ) : null}
        </div>
      </header>
      <nav
        aria-label="Report areas"
        className="flex max-w-full gap-2 overflow-x-auto pb-1 lg:flex-wrap"
      >
        {reportAreas.map((area) => (
          <Link
            key={area}
            to={area === 'overview' ? '/reports' : '/reports/explore'}
            search={{ ...rangeSearch, area: area === 'overview' ? undefined : area }}
            aria-current={report.area === area ? 'page' : undefined}
            className={`inline-flex min-h-11 shrink-0 items-center rounded-full border px-3 text-sm transition-colors ${report.area === area ? 'border-primary/30 bg-primary/10 font-medium text-primary' : 'hover:bg-muted'}`}
          >
            {reportTitles[area]}
          </Link>
        ))}
        <Link
          to="/reports/events"
          className="inline-flex min-h-11 shrink-0 items-center rounded-full border px-3 text-sm transition-colors hover:bg-muted"
        >
          Events and programmes
        </Link>
      </nav>
      {exportMutation.isError ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          Could not export this report.{' '}
          {exportMutation.error instanceof Error ? exportMutation.error.message : 'Try again.'}
        </p>
      ) : null}
      {exportMutation.isPending ? (
        <output className="text-sm text-muted-foreground">Preparing your export…</output>
      ) : null}
      <div id="report-filters" className="scroll-mt-24">
        <ReportFiltersForm
          key={JSON.stringify(report.filters)}
          report={report}
          onApply={onApply}
          pending={pending}
        />
      </div>
      {register ? (
        <section
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 px-5 py-4"
          aria-label="Total names on the list"
        >
          <div>
            <p className="text-sm font-medium">
              Names already on the list by {reportDate(report.filters.to)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Includes earlier dates.{' '}
              {report.filters.stage || report.filters.groupId
                ? 'Only people matching your filters.'
                : 'Everyone on the church list.'}
            </p>
          </div>
          <Link
            to="."
            search={(previous) => previous}
            hash="report-table-population"
            className="inline-flex min-h-11 items-center gap-4 rounded-md px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="text-3xl tabular-nums">{formatValue(register.value)}</span>
            <span className="text-sm text-primary">See names →</span>
          </Link>
        </section>
      ) : null}
      <section aria-label="People during the selected dates" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-xl">During {periodLabel}</h2>
          <p className="text-xs text-muted-foreground">Tap a number to see the names</p>
        </div>
        {report.filters.stage === 'first_timer' ? (
          <p className="text-sm text-muted-foreground">
            Showing people saved as “First timer”. This is their membership stage, not the date of
            their first visit.
          </p>
        ) : null}
        {(report.filters.stage || report.filters.groupId) &&
        report.notes.some((note) => note.includes('Historical coverage is limited')) ? (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm leading-relaxed">
            Some older membership stages or group assignments were not saved. This filtered count
            uses current profile details where past details are missing. To count every name added
            during these dates, choose “All stages” and “All cells and groups”.
          </p>
        ) : null}
        <div
          className={`grid gap-3 sm:grid-cols-2 ${report.area === 'overview' ? 'xl:grid-cols-3' : 'xl:grid-cols-4'}`}
        >
          {headlineMetrics.map((metric) => (
            <Link
              key={metric.key}
              to="."
              search={(previous) => previous}
              hash={`report-table-${metric.tableKey}`}
              className={`group flex flex-col rounded-xl border p-5 transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${metric.key === 'registrations' ? 'border-primary/20 bg-primary/5' : 'bg-card'}`}
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-sm font-medium leading-relaxed">{metric.label}</h3>
                <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
              </div>
              <p className="my-4 font-display text-5xl tabular-nums">
                {formatValue(metric.value, metric)}
              </p>
              {metric.description ? (
                <p className="mb-4 text-sm leading-relaxed text-muted-foreground">
                  {metric.description}
                </p>
              ) : null}
              {metric.key === 'registrations' && registrationStages ? (
                <div className="mb-4 space-y-3" aria-label="Membership stages of these added names">
                  <p className="text-xs font-medium">
                    Of these {formatValue(metric.value)} added names:
                  </p>
                  <ul
                    className="grid grid-cols-2 gap-3"
                    aria-label="Added names by membership stage"
                  >
                    {registrationStages.rows.map((row) => (
                      <li key={row.label}>
                        <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                          <span>{row.label}</span>
                          <strong className="tabular-nums">{row.value}</strong>
                        </div>
                        <div className="h-1 rounded-full bg-muted" aria-hidden="true">
                          <div
                            className="h-1 rounded-full bg-primary/70"
                            style={{
                              width: `${metric.value ? (row.value / metric.value) * 100 : 0}%`,
                            }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {registrationStages.description}
                  </p>
                </div>
              ) : null}
              {report.area === 'overview' && metric.key === 'first' ? (
                <p className="mb-4 text-xs font-medium text-primary">
                  Already included in “People marked present”
                </p>
              ) : null}
              <div className="mt-auto border-t pt-3 text-xs text-muted-foreground">
                {metric.previous === null ? (
                  'See the people behind this number →'
                ) : (
                  <>
                    Previous period:{' '}
                    <strong className="font-medium text-foreground">
                      {formatValue(metric.previous, metric)}
                    </strong>
                  </>
                )}
              </div>
            </Link>
          ))}
        </div>
        {report.comparison ? (
          <p className="text-xs text-muted-foreground">
            Previous period means {reportDate(report.comparison.from)} to{' '}
            {reportDate(report.comparison.to)}.
          </p>
        ) : null}
      </section>
      {report.notes.length > 0 ? (
        <details className="group rounded-xl border bg-card">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
            How we count these people & data limits
          </summary>
          <ul className="space-y-2 border-t px-5 py-4 text-sm leading-relaxed text-muted-foreground">
            {report.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Updated {report.evaluatedAt.slice(0, 16).replace('T', ' ')} UTC
      </p>
      {report.trend.length > 0 && report.area !== 'care' && report.area !== 'quality' ? (
        <section className="rounded-xl border bg-card p-4 sm:p-5">
          <h2 className="mb-4 font-medium">Attendance over the selected period</h2>
          <TrendChart
            data={report.trend.map((point) => ({ ...point, sublabel: point.label.slice(0, 10) }))}
            valueLabel="named present"
            referenceLabel="counted at the door"
            title="Attendance over the selected period; named attendance and door headcount in people."
          />
        </section>
      ) : null}
      {otherBreakdowns.length > 0 ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {otherBreakdowns.map((breakdown) => (
            <section key={breakdown.title} className="rounded-xl border bg-card p-4 sm:p-5">
              <h2 className="mb-5 font-medium">{breakdown.title}</h2>
              {breakdown.title.startsWith('Visitor progression') ? (
                <ol className="space-y-3" aria-label="Visitor progression funnel">
                  {breakdown.rows.map((row, index) => (
                    <li key={`${row.label}-${index}`}>
                      <div className="mb-1.5 flex justify-between gap-3 text-sm">
                        <span>{row.label}</span>
                        <span className="shrink-0 tabular-nums">{row.value.toLocaleString()}</span>
                      </div>
                      <div
                        className="mx-auto h-7 rounded bg-primary/20"
                        style={{
                          width: `${Math.max(2, (row.value / Math.max(breakdown.rows[0]?.value ?? 0, 1)) * 100)}%`,
                        }}
                      />
                    </li>
                  ))}
                </ol>
              ) : (
                <BarRows
                  data={breakdown.rows.map((row, index) => ({
                    ...row,
                    key: `${row.label}-${index}`,
                  }))}
                />
              )}
            </section>
          ))}
        </div>
      ) : null}
      <div className="space-y-5">
        {report.tables.map((table) => (
          <DetailTable
            key={`${table.key}-${JSON.stringify(report.filters)}`}
            table={table}
            exporting={exportMutation.isPending}
            onExport={
              report.canExport
                ? (format) => exportMutation.mutate({ format, tableKey: table.key })
                : undefined
            }
          />
        ))}
      </div>
      <details className="rounded-xl border px-4 py-3 text-sm">
        <summary className="cursor-pointer font-medium">More reports and tools</summary>
        <div className="mt-3 grid gap-3 pb-1 sm:grid-cols-2">
          {[
            {
              to: '/reports/service',
              icon: ClipboardList,
              title: 'Service summary',
              description: 'Attendance and registration details for one service.',
            },
            {
              to: '/reports/watchlist',
              icon: UserMinus,
              title: 'Absence watchlist',
              description: 'People who have missed consecutive gatherings.',
            },
            {
              to: '/reports/trend',
              icon: BarChart3,
              title: 'Attendance trend',
              description: 'Attendance across recent closed gatherings.',
            },
            {
              to: '/reports/groups',
              icon: Network,
              title: 'Cell comparison',
              description: 'Which cells need pastoral help.',
            },
            {
              to: '/reports/birthdays',
              icon: Cake,
              title: 'Birthdays by month',
              description: 'People celebrating a birthday in each month.',
            },
            {
              to: '/reports/missing-birthdays',
              icon: CalendarPlus,
              title: 'Birthdays still to collect',
              description: 'People whose birthday details are incomplete.',
            },
          ].map(({ to, icon: Icon, title, description }) => (
            <Link
              key={to}
              to={to}
              className="group flex items-center gap-3 rounded-xl border bg-card p-4 transition-colors hover:bg-accent/5"
            >
              <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{title}</span>
                <span className="mt-0.5 block text-sm text-muted-foreground">{description}</span>
              </span>
              <ChevronRight
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
              />
            </Link>
          ))}
        </div>
      </details>
    </div>
  )
}
