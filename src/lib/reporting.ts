import { z } from 'zod'

export const reportAreas = [
  'overview',
  'people',
  'services',
  'visitors',
  'groups',
  'care',
  'quality',
] as const
export type ReportArea = (typeof reportAreas)[number]
export const reportTitles: Record<ReportArea, string> = {
  overview: 'Church overview',
  people: 'People and membership',
  services: 'Services and attendance',
  visitors: 'Visitors and integration',
  groups: 'Cells and groups',
  care: 'Pastoral care and follow-up',
  quality: 'Administration and data quality',
}
const dateSchema = z.iso.date()
export const reportStages = z.enum(['first_timer', 'visitor', 'regular', 'member', 'not_visitor'])
/** How a stage filter is written on screen and in an export's header. */
export const reportStageLabels: Record<string, string> = {
  first_timer: 'First timer',
  visitor: 'Visitor',
  regular: 'Regular',
  member: 'Member',
  not_visitor: 'All stages except visitors',
}
export const reportFilterSchema = z
  .object({
    mode: z.enum(['day', 'service', 'range']).optional(),
    serviceId: z.string().uuid().nullable().optional(),
    from: dateSchema,
    to: dateSchema,
    compareFrom: dateSchema.optional(),
    compareTo: dateSchema.optional(),
    compare: z.boolean().default(true),
    serviceTypeId: z.string().uuid().nullable().default(null),
    groupId: z.string().uuid().nullable().default(null),
    /*
     * `not_visitor` is "every stage except visitor", not a stage anybody can
     * hold. It is in the same field because it answers the same question the
     * dropdown asks, and keeping it here means one filter travels through the
     * URL, the model and every export unchanged.
     */
    stage: reportStages.nullable().default(null),
    returnWeeks: z.number().int().min(1).max(52).default(4),
  })
  .superRefine((v, ctx) => {
    if (v.mode === 'day' && v.from !== v.to)
      ctx.addIssue({ code: 'custom', message: 'Choose one date for a day report.' })
    if (v.mode === 'service' && !v.serviceId)
      ctx.addIssue({ code: 'custom', message: 'Choose a service.' })
    if (v.from > v.to || dayDistance(v.from, v.to) > 1095)
      ctx.addIssue({
        code: 'custom',
        message: 'Choose an ordered date range of up to three years.',
      })
    if (
      Boolean(v.compareFrom) !== Boolean(v.compareTo) ||
      (v.compareFrom &&
        v.compareTo &&
        (v.compareFrom > v.compareTo || dayDistance(v.compareFrom, v.compareTo) > 1095))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Choose both comparison dates in order, up to three years apart.',
      })
  })
export type ReportFilters = z.infer<typeof reportFilterSchema>
export type ReportRow = { id: string; cells: (string | number | null)[]; href?: string }
export type ReportTable = { key: string; title: string; columns: string[]; rows: ReportRow[] }
export type ReportMetric = {
  key: string
  label: string
  description?: string
  value: number | null
  previous: number | null
  tableKey: string
  unit?: 'percent'
}
export type ChurchReport = {
  area: ReportArea
  title: string
  filters: ReportFilters
  evaluatedAt: string
  comparison: { from: string; to: string } | null
  metrics: ReportMetric[]
  trend: { label: string; value: number; reference: number | null }[]
  breakdowns: {
    title: string
    description?: string
    tableKey?: string
    rows: { label: string; value: number }[]
  }[]
  tables: ReportTable[]
  notes: string[]
  options: {
    services?: { id: string; date: string; name: string; closed: boolean; submitted: boolean }[]
    serviceTypes: { id: string; name: string }[]
    groups: { id: string; name: string; isUnassignedBucket?: boolean }[]
  }
  canExport: boolean
}
export function dayDistance(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400000)
}
export function shiftDay(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10)
}
export function comparisonRange(filters: ReportFilters): { from: string; to: string } | null {
  if (!filters.compare || (filters.mode && filters.mode !== 'range')) return null
  if (filters.compareFrom && filters.compareTo)
    return { from: filters.compareFrom, to: filters.compareTo }
  return {
    from: shiftDay(filters.from, -(dayDistance(filters.from, filters.to) + 1)),
    to: shiftDay(filters.from, -1),
  }
}
export function defaultReportFilters(now = new Date()): ReportFilters {
  const today = now.toISOString().slice(0, 10)
  return {
    from: `${today.slice(0, 7)}-01`,
    to: today,
    compare: true,
    serviceTypeId: null,
    groupId: null,
    /*
     * Reports open without visitors.
     *
     * A visitor is somebody who came once and has not joined, so they are not
     * part of "how many people do we have" — and these reports are read as
     * exactly that. Counting them inflated the roll the attendance figures are
     * measured against, which made every rate slightly pessimistic for a
     * reason nobody reading the report could see.
     *
     * It is a default, not a rule: "All stages" is one click away and the
     * filter line at the top of the report always says which is in force.
     */
    stage: 'not_visitor',
    returnWeeks: 4,
  }
}
export function returnOutcome(
  firstDate: string,
  laterDates: string[],
  weeks: number,
  asOf: string,
): 'returned' | 'pending' | 'not_returned' {
  const deadline = shiftDay(firstDate, weeks * 7)
  if (laterDates.some((d) => d > firstDate && d <= deadline && d <= asOf)) return 'returned'
  return asOf < deadline ? 'pending' : 'not_returned'
}

export type ReportPeriod = 'month' | 'last-month' | 'quarter' | 'year'
export function reportPeriodRange(
  preset: ReportPeriod,
  evaluatedAt: string,
): { from: string; to: string } {
  const today = evaluatedAt.slice(0, 10),
    year = Number(today.slice(0, 4)),
    month = Number(today.slice(5, 7))
  if (preset === 'last-month') {
    const to = shiftDay(`${today.slice(0, 7)}-01`, -1)
    return { from: `${to.slice(0, 7)}-01`, to }
  }
  if (preset === 'quarter')
    return {
      from: `${year}-${String(Math.floor((month - 1) / 3) * 3 + 1).padStart(2, '0')}-01`,
      to: today,
    }
  if (preset === 'year') return { from: `${year}-01-01`, to: today }
  return { from: `${today.slice(0, 7)}-01`, to: today }
}

/** Select only a permitted section from the already-authorised report. */
export function selectReportExport(report: ChurchReport, tableKey?: string): ChurchReport {
  if (!tableKey) return report
  const table = report.tables.find((table) => table.key === tableKey)
  if (!table) throw new Error('This report section is not available with your access and filters.')
  return {
    ...report,
    title: table.title,
    tables: [table],
    metrics: report.metrics.filter((metric) => metric.tableKey === tableKey),
    trend: [],
    breakdowns: report.breakdowns.filter((breakdown) => breakdown.tableKey === tableKey),
  }
}

/** Calendar-only display, stable in server and browser time zones. */
export function reportDateLabel(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}
export function reportPeriodLabel(from: string, to: string): string {
  return from === to
    ? `on ${reportDateLabel(from)}`
    : `from ${reportDateLabel(from)} to ${reportDateLabel(to)}`
}
