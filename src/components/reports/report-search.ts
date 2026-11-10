import { z } from 'zod'
import { defaultReportFilters, reportAreas, reportFilterSchema } from '@/lib/reporting'

export const reportSearchSchema = z.object({
  area: z.enum(reportAreas).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  compareFrom: z.iso.date().optional(),
  compareTo: z.iso.date().optional(),
  compare: z.boolean().optional(),
  serviceTypeId: z.string().uuid().nullable().optional(),
  groupId: z.string().uuid().nullable().optional(),
  stage: z.enum(['first_timer', 'visitor', 'regular', 'member']).nullable().optional(),
  returnWeeks: z.coerce.number().int().min(1).max(52).optional(),
})

export type ReportSearch = z.infer<typeof reportSearchSchema>

export function filtersFromSearch(search: ReportSearch) {
  const defaults = defaultReportFilters()
  return reportFilterSchema.parse({
    ...defaults,
    ...Object.fromEntries(Object.entries(search).filter(([, v]) => v !== undefined)),
  })
}
