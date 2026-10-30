/**
 * Reading the audit trail.
 *
 * A separate module from `src/lib/server/audit.ts` on purpose. That one is the
 * writer and has plain exports, so a route importing it would pull `@/db` into
 * the browser; this one exports a `createServerFn` and an `export type` and
 * nothing else, which is exactly the shape TanStack Start replaces with a
 * client stub (CLAUDE.md §1).
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { auditLog, user as userTable } from '@/db/schema'
import { AUDIT_ENTITY_TYPES, type AuditLogRow, asJsonValue } from '@/lib/audit'
import { requireCapability } from './middleware'

/** 50 rows is about one screen's scroll on a phone and one query on Workers. */
export const AUDIT_PAGE_SIZE = 50

const auditQueryInput = z.object({
  entityType: z.enum(AUDIT_ENTITY_TYPES).nullable().default(null),
  actorUserId: z.string().trim().min(1).nullable().default(null),
  /** Rows to skip. Page-based rather than cursor-based: this is a list someone reads, not an API. */
  offset: z.number().int().min(0).max(100_000).default(0),
})

export type AuditLogPayload = {
  entries: AuditLogRow[]
  /** True when another page exists, so the UI can offer "older" honestly. */
  hasMore: boolean
  offset: number
  pageSize: number
  /** Everyone who has ever appeared as an actor, for the filter. */
  actors: { id: string; name: string }[]
}

/**
 * The trail, newest first.
 *
 * Gated on `audit:read`, which only `admin` holds — the log names who touched
 * whose record, and `member.updated` rows carry phone numbers and addresses,
 * so it is at least as sensitive as the member directory it describes.
 *
 * Paginated rather than capped: the table grows by a row per mutation forever
 * and "the last 100 things" is exactly the view that hides the thing you are
 * looking for. One extra row is fetched to tell `hasMore` without a count(*).
 */
export const fetchAuditLog = createServerFn({ method: 'GET' })
  .middleware([requireCapability('audit:read')])
  .validator((data: unknown) => auditQueryInput.parse(data ?? {}))
  .handler(async ({ data }): Promise<AuditLogPayload> => {
    const where = and(
      data.entityType ? eq(auditLog.entityType, data.entityType) : undefined,
      data.actorUserId ? eq(auditLog.actorUserId, data.actorUserId) : undefined,
    )

    const rows = await db
      .select({
        id: auditLog.id,
        at: auditLog.at,
        action: auditLog.action,
        entityType: auditLog.entityType,
        entityId: auditLog.entityId,
        actorUserId: auditLog.actorUserId,
        actorName: userTable.name,
        ipAddress: auditLog.ipAddress,
        before: auditLog.before,
        after: auditLog.after,
      })
      .from(auditLog)
      /*
       * Left, not inner: `actor_user_id` is ON DELETE SET NULL and the import
       * script writes rows with no actor at all. An inner join would silently
       * drop precisely the rows whose authorship is already unclear.
       */
      .leftJoin(userTable, eq(userTable.id, auditLog.actorUserId))
      .where(where)
      // `id` breaks ties: two rows written in the same transaction share `at`.
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(AUDIT_PAGE_SIZE + 1)
      .offset(data.offset)

    const actors = await db
      .selectDistinct({ id: userTable.id, name: userTable.name })
      .from(auditLog)
      .innerJoin(userTable, eq(userTable.id, auditLog.actorUserId))
      .orderBy(asc(userTable.name))

    const page = rows.slice(0, AUDIT_PAGE_SIZE)

    return {
      entries: page.map((r) => ({
        ...r,
        at: r.at.toISOString(),
        before: asJsonValue(r.before),
        after: asJsonValue(r.after),
      })),
      hasMore: rows.length > AUDIT_PAGE_SIZE,
      offset: data.offset,
      pageSize: AUDIT_PAGE_SIZE,
      actors,
    }
  })
