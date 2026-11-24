/**
 * Client-safe React Query options for cell meetings.
 *
 * Separate from `src/lib/server/cell-meetings.ts` for the usual reason: that
 * module is only replaced by a client stub while every export is a
 * `createServerFn`, so one plain object beside them would ship the database
 * schema to the browser (CLAUDE.md §1).
 */
import { fetchCellMeeting, fetchCellMeetings } from '@/lib/server/cell-meetings'

export const cellMeetingsQueryOptions = (cellId: string | null = null) => ({
  queryKey: ['cell-meetings', cellId] as const,
  queryFn: () => fetchCellMeetings({ data: { cellId } }),
})

export const cellMeetingQueryOptions = (meetingId: string) => ({
  queryKey: ['cell-meeting', meetingId] as const,
  queryFn: () => fetchCellMeeting({ data: { meetingId } }),
})
