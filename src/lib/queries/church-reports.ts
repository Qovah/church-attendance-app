import type { ReportArea, ReportFilters } from '@/lib/reporting'
import { fetchChurchReport } from '@/lib/server/church-reports'

export const churchReportQueryOptions = (area: ReportArea, filters: ReportFilters) => ({
  staleTime: 0,
  queryKey: ['report', 'church', area, filters] as const,
  queryFn: () => fetchChurchReport({ data: { area, ...filters } }),
})
