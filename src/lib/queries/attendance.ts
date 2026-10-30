/**
 * Client-safe React Query options for services and attendance marking.
 *
 * Kept out of `src/lib/server/attendance.ts` deliberately: a server module is
 * only replaced by a client stub when every export is a `createServerFn`, so
 * one plain exported object beside them would drag the database schema into
 * the browser bundle (CLAUDE.md §1). Importing the server functions from here
 * is safe — those are the exports that get stubbed.
 */
import {
  fetchAttendanceSession,
  fetchPendingApprovals,
  fetchServices,
} from '@/lib/server/attendance'

export const servicesQueryOptions = {
  queryKey: ['services'],
  queryFn: () => fetchServices(),
}

/**
 * Rolls submitted and waiting for someone to sign them off.
 *
 * Loaded by the dashboard for every role: the server returns an empty list to
 * anybody who is neither an approver nor the submitter, so this is not a
 * permissions decision taken in the browser.
 */
export const pendingApprovalsQueryOptions = {
  queryKey: ['pending-approvals'],
  queryFn: () => fetchPendingApprovals(),
}

export const attendanceSessionQueryOptions = (serviceId: string) => ({
  queryKey: ['attendance', serviceId],
  queryFn: () => fetchAttendanceSession({ data: { serviceId } }),
})
