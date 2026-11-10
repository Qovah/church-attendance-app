import { type ReportFilters } from '@/lib/reporting'
import { fetchEventDetails, fetchEventMemberChoices, fetchEventReport } from '@/lib/server/events'
export const eventReportQueryOptions = (filters: ReportFilters) => ({
  staleTime: 0,
  queryKey: ['events', 'report', filters],
  queryFn: () => fetchEventReport({ data: filters }),
})
export const eventDetailsQueryOptions = (eventId: string) => ({
  staleTime: 0,
  queryKey: ['events', 'detail', eventId],
  queryFn: () => fetchEventDetails({ data: { eventId } }),
})
export const eventMemberChoicesQueryOptions = {
  staleTime: 0,
  queryKey: ['events', 'member-choices'],
  queryFn: () => fetchEventMemberChoices(),
}
