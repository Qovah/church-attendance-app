/**
 * The one way to write an audit row.
 *
 * Before this, every mutation hand-rolled `db.insert(auditLog).values({…})`,
 * which had three consequences: nobody recorded an IP address, the action
 * strings were invented per call site, and a new mutation was audited only if
 * its author remembered. `recordAudit` makes the call one line and the
 * vocabulary a type error if you get it wrong.
 *
 * WARNING — this module has plain exports, so it must never be imported by a
 * route or a component. It imports `@/db`, and a route that reached it would
 * drag the whole schema into the browser bundle (CLAUDE.md §1). It is for
 * other `src/lib/server/*` modules only. The *viewer's* server function lives
 * in `src/lib/server/audit-log.ts`, which exports nothing but a
 * `createServerFn` and is therefore safe for a route to import; the shared
 * labels and the diff renderer live in the client-safe `src/lib/audit.ts`.
 */
import { getRequest } from '@tanstack/react-start/server'
import { db } from '@/db'
import { auditLog } from '@/db/schema'
import type { AuditAction, AuditEntityType } from '@/lib/audit'

/**
 * A drizzle transaction, or the pool itself.
 *
 * Narrowed to `insert` so a caller inside `db.transaction` can pass its `tx`
 * and have the audit row roll back with the action it describes — the merge in
 * `src/lib/server/merge.ts` depends on exactly that. Writing it through `db`
 * instead would leave a row claiming a merge that a later failure undid.
 */
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
export type AuditWriter = Pick<Transaction, 'insert'>

export type AuditEntry = {
  /**
   * Null only where there genuinely is no person: the import script and the
   * check harnesses call the merge helpers outside any request.
   */
  actorUserId: string | null
  action: AuditAction
  entityType: AuditEntityType
  entityId?: string | null
  /**
   * The prior and resulting state, and nothing else.
   *
   * Record the fields that moved, not whole rows — a `member.updated` row that
   * copies the entire record makes the one changed field unfindable, and this
   * table holds a thousand real people's phone numbers and addresses for as
   * long as the database lives.
   *
   * NEVER a password, a password hash, or an SMS API key. Password actions
   * record that they happened; `after` carries who did it and that sessions
   * were revoked, never the credential.
   */
  before?: unknown
  after?: unknown
}

/**
 * The caller's IP, as Cloudflare reports it.
 *
 * `cf-connecting-ip` is set by the edge and overwrites any inbound copy, so it
 * cannot be spoofed. `x-forwarded-for` deliberately is not consulted: that one
 * is caller-supplied, and an audit trail that records an attacker's chosen
 * address is worse than one that records none. `src/lib/auth.ts` configures
 * Better Auth's rate limiter the same way and for the same reason.
 *
 * Null under `pnpm dev`, which is plain Node with no edge in front of it, and
 * null when there is no request at all (a script). An audit row is never worth
 * failing a mutation over, so this cannot throw.
 */
function clientIp(): string | null {
  try {
    return getRequest().headers.get('cf-connecting-ip') ?? null
  } catch {
    return null
  }
}

/**
 * Write one audit row.
 *
 * Pass `tx` when the mutation is inside a transaction, so the row shares its
 * fate. Omit it otherwise.
 */
export async function recordAudit(entry: AuditEntry, tx?: AuditWriter): Promise<void> {
  const writer: AuditWriter = tx ?? db
  await writer.insert(auditLog).values({
    actorUserId: entry.actorUserId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
    ipAddress: clientIp(),
  })
}
