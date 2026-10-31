/**
 * Client-safe React Query options for every report.
 *
 * `src/lib/server/reports.ts` reaches the whole schema, `pdfkit` and the
 * absence engine, so it must never be evaluated in the browser. It only stays
 * out of the client bundle while every one of its exports is a
 * `createServerFn` or an `export type` — which is why these objects live here
 * instead of beside the functions they call (CLAUDE.md §1).
 */
import {
  fetchAbsentees,
  fetchAttendanceTrend,
  fetchBirthdays,
  fetchMissingBirthdays,
  fetchGroupComparison,
  fetchMemberHistory,
  fetchServiceSummary,
  fetchWatchlist,
} from '@/lib/server/reports'

export const serviceSummaryQueryOptions = (serviceId: string) => ({
  queryKey: ['report', 'service-summary', serviceId] as const,
  queryFn: () => fetchServiceSummary({ data: { serviceId } }),
})

export const absenteesQueryOptions = (serviceId: string) => ({
  queryKey: ['report', 'absentees', serviceId] as const,
  queryFn: () => fetchAbsentees({ data: { serviceId } }),
})

export const watchlistQueryOptions = (threshold: number | null) => ({
  queryKey: ['report', 'watchlist', threshold] as const,
  queryFn: () => fetchWatchlist({ data: { threshold } }),
})

export const trendQueryOptions = (serviceTypeId: string | null, limit = 26) => ({
  queryKey: ['report', 'trend', serviceTypeId, limit] as const,
  queryFn: () => fetchAttendanceTrend({ data: { serviceTypeId, limit } }),
})

export const memberHistoryQueryOptions = (memberId: string) => ({
  queryKey: ['report', 'member-history', memberId] as const,
  queryFn: () => fetchMemberHistory({ data: { memberId } }),
})

export const groupComparisonQueryOptions = (lastNServices = 8) => ({
  queryKey: ['report', 'group-comparison', lastNServices] as const,
  queryFn: () => fetchGroupComparison({ data: { lastNServices } }),
})

export const birthdaysQueryOptions = (month: number | null) => ({
  queryKey: ['report', 'birthdays', month] as const,
  queryFn: () => fetchBirthdays({ data: { month } }),
})

export const missingBirthdaysQueryOptions = (cellId: string | null, page = 1) => ({
  queryKey: ['report', 'missing-birthdays', cellId, page] as const,
  queryFn: () => fetchMissingBirthdays({ data: { cellId, page } }),
})
