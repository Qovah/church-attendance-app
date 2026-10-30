/**
 * Client-safe React Query options for services and attendance marking.
 *
 * Kept out of `src/lib/server/attendance.ts` deliberately: a server module is
 * only replaced by a client stub when every export is a `createServerFn`, so
 * one plain exported object beside them would drag the database schema into
 * the browser bundle (CLAUDE.md §1). Importing the server functions from here
 * is safe — those are the exports that get stubbed.
 */
import { fetchAttendanceSession, fetchServices } from '@/lib/server/attendance'

export const servicesQueryOptions = {
  queryKey: ['services'],
  queryFn: () => fetchServices(),
}

export const attendanceSessionQueryOptions = (serviceId: string) => ({
  queryKey: ['attendance', serviceId],
  queryFn: () => fetchAttendanceSession({ data: { serviceId } }),
})
