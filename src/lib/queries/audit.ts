/**
 * Client-safe React Query options for the audit trail.
 *
 * Outside `src/lib/server/audit-log.ts` so that module exports only a server
 * function and is stubbed for the browser (CLAUDE.md §1).
 */
import type { AuditEntityType } from '@/lib/audit'
import { fetchAuditLog } from '@/lib/server/audit-log'

export type AuditFilters = {
  entityType: AuditEntityType | null
  actorUserId: string | null
  offset: number
}

export const auditLogQueryOptions = (filters: AuditFilters) => ({
  queryKey: ['audit', filters.entityType, filters.actorUserId, filters.offset] as const,
  queryFn: () => fetchAuditLog({ data: filters }),
})
