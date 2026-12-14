import { reportDateLabel as reportDate } from '@/lib/reporting'
import { useMutation } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useId, useState } from 'react'
import {
  ArrowDownToLine,
  ChevronLeft,
  ChevronRight,
  BarChart3,
  Cake,
  CalendarPlus,
  ClipboardList,
  MapPin,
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
import type { ChurchReport, ReportFilters, ReportMetric, ReportTable } from '@/lib/reporting'
import { exportChurchReport } from '@/lib/server/church-reports'
import { ReportFiltersForm } from './report-filters'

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
  const navigate = useNavigate()
  const [detailKey, setDetailKey] = useState('registrations')
  const registrationStages = report.breakdowns.find(
    (breakdown) => breakdown.tableKey === 'registrations',
  )
  const simple = report.area === 'overview' || report.area === 'services'
  /*
   * Present, absent and the list total sit together deliberately: the three
   * numbers are meant to be checked against each other at a glance, and
   * showing attendance without the roll it is drawn from is what made the
   * figures impossible to reconcile.
   */
  const summaryMetrics = simple
    ? report.metrics.filter((metric) =>
        ['registered', 'participants', 'absent', 'registrations'].includes(metric.key),
      )
    : report.metrics
  const labels: Record<string, string> = {
    participants: 'Present',
    absent: 'Absent',
    registrations: 'New registrations',
    registered: 'People on the list',
    first: 'First attendance',
    visits: 'Total attendances',
    average: 'Average attendance',
  }
  const selectedService = report.options.services?.find(
    (service) => service.id === report.filters.serviceId,
  )
  const selectionLabel =
    report.filters.mode === 'service' && selectedService
      ? `${selectedService.name} · ${reportDate(selectedService.date)}`
      : report.filters.from === report.filters.to
        ? reportDate(report.filters.from)
        : `${reportDate(report.filters.from)} – ${reportDate(report.filters.to)}`
  const tableLabels: Record<string, string> = {
    registrations: 'New registrations',
    participants: 'Present',
    absentees: 'Absent',
    services: 'Services',
    population: 'People',
    newcomers: 'First attendance',
  }
  /*
   * An unclosed roll has no absentee list — an empty one would read as
   * "nobody was absent" when the truth is "nobody has been marked yet".
   */
  const absenceKnown =
    report.metrics.find((metric) => metric.key === 'absent')?.value !== null &&
    report.metrics.some((metric) => metric.key === 'absent')
  const availableTables = (
    simple
      ? report.tables.filter((table) =>
          ['registrations', 'participants', 'absentees', 'services'].includes(table.key),
        )
      : report.tables
  ).filter((table) => table.key !== 'absentees' || absenceKnown)
  const selectedTable =
    availableTables.find((table) => table.key === detailKey) ?? availableTables[0]
  const displayTable = selectedTable
    ? {
        ...selectedTable,
        title: tableLabels[selectedTable.key] ?? selectedTable.title,
        columns: selectedTable.columns.filter((column) => column !== 'Date source'),
        rows: selectedTable.rows.map((row) => ({
          ...row,
          cells: row.cells.filter((_, index) => selectedTable.columns[index] !== 'Date source'),
        })),
      }
    : undefined
  const otherBreakdowns = report.breakdowns.filter(
    (breakdown) => breakdown.tableKey !== 'registrations',
  )
  const rangeSearch = { ...report.filters, compare: false }
  const changeArea = (value: string) => {
    const area = reportAreas.find((candidate) => candidate === value)
    if (!area) return
    const filters = {
      ...rangeSearch,
      ...(!['overview', 'services'].includes(area) && rangeSearch.mode === 'service'
        ? { mode: 'day' as const, serviceId: null }
        : {}),
    }
    void navigate({
      to: area === 'overview' ? '/reports' : '/reports/explore',
      search: { ...filters, area: area === 'overview' ? undefined : area },
    })
  }
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
          <h1 className="hidden font-display text-3xl font-light lg:block">Reports</h1>
          <div className="min-w-44 flex-1 sm:max-w-xs">
            <label htmlFor="report-area" className="sr-only">
              Report
            </label>
            <select
              id="report-area"
              value={report.area}
              className="h-11 w-full rounded-lg border bg-background px-3 text-sm"
              onChange={(event) => changeArea(event.target.value)}
            >
              {reportAreas.map((area) => (
                <option value={area} key={area}>
                  {reportTitles[area]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={onRefresh}
            aria-label="Refresh report"
            className="w-11 px-0 sm:w-auto sm:px-3"
          >
            <RefreshCw className={`size-4 ${pending ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
          {report.canExport ? (
            <details className="relative">
              <summary className="inline-flex h-11 cursor-pointer list-none items-center gap-2 rounded-lg border bg-background px-3 text-sm font-medium">
                <ArrowDownToLine className="size-4" />
                Download
              </summary>
              <div className="absolute right-0 z-10 mt-2 grid min-w-44 gap-1 rounded-lg border bg-popover p-2 shadow-md">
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
              </div>
            </details>
          ) : null}
        </div>
      </header>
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
      <section aria-label="Report totals" className="space-y-4">
        <h2 className="text-base font-semibold">{selectionLabel}</h2>
        <dl className="flex flex-wrap gap-x-12 gap-y-5 border-y py-5">
          {summaryMetrics.map((metric) => (
            <div key={metric.key} className="min-w-28">
              <dt className="text-sm text-muted-foreground">
                {labels[metric.key] ?? metric.label}
              </dt>
              <dd
                className="mt-1 font-display text-3xl font-light tabular-nums"
                title={
                  metric.value === null
                    ? 'No registration records linked to this service.'
                    : undefined
                }
              >
                {formatValue(metric.value, metric)}
              </dd>
            </div>
          ))}
        </dl>
      </section>
      {registrationStages &&
      report.metrics.find((metric) => metric.key === 'registrations')?.value !== null ? (
        <section aria-label="Registration breakdown" className="space-y-3">
          <h2 className="text-base font-semibold">Registration breakdown</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {registrationStages.rows.map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-3 border-b pb-3 text-sm"
              >
                <span className="text-muted-foreground">{row.label}</span>
                <strong className="font-display text-xl font-light tabular-nums">
                  {row.value}
                </strong>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {report.trend.length > 0 && report.filters.mode === 'range' && report.area === 'services' ? (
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
      <section className="space-y-3" aria-label="Report records">
        <div className="flex gap-1 overflow-x-auto border-b" aria-label="Choose a list">
          {availableTables.map((table) => (
            <Button
              key={table.key}
              type="button"
              variant="ghost"
              aria-pressed={selectedTable?.key === table.key}
              className={`shrink-0 rounded-none border-b-2 ${selectedTable?.key === table.key ? 'border-b-foreground border-x-transparent border-t-transparent font-semibold' : 'border-transparent text-muted-foreground'}`}
              onClick={() => setDetailKey(table.key)}
            >
              {tableLabels[table.key] ?? table.title}
            </Button>
          ))}
        </div>
        {displayTable ? (
          <DetailTable
            key={`${displayTable.key}-${JSON.stringify(report.filters)}`}
            table={displayTable}
            exporting={exportMutation.isPending}
            onExport={
              report.canExport
                ? (format) => exportMutation.mutate({ format, tableKey: displayTable.key })
                : undefined
            }
          />
        ) : null}
      </section>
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
              to: '/reports/regions',
              icon: MapPin,
              title: 'Regions and reporting',
              description: 'Whether each cell was walked through, by region.',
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
