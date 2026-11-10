/** Server-only shared snapshot reader for service summaries and absentee exports. */
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { members, serviceReportingCaptures, serviceRosterSnapshots } from '@/db/schema'

export async function capturedServiceRoster(serviceId: string) {
  const [capture] = await db
    .select()
    .from(serviceReportingCaptures)
    .where(eq(serviceReportingCaptures.serviceId, serviceId))
  if (!capture) return null
  const snapshots = await db
    .select()
    .from(serviceRosterSnapshots)
    .where(eq(serviceRosterSnapshots.serviceId, serviceId))
  const people = await db
    .select({
      id: members.id,
      displayName: members.displayName,
      phoneE164: members.phoneE164,
      mergedIntoId: members.mergedIntoId,
    })
    .from(members)
  const byId = new Map(people.map((m) => [m.id, m]))
  const canonical = (id: string) => {
    const seen = new Set<string>()
    let current = id
    while (byId.get(current)?.mergedIntoId && !seen.has(current)) {
      seen.add(current)
      current = byId.get(current)?.mergedIntoId ?? current
    }
    return current
  }
  const rows = new Map<
    string,
    (typeof snapshots)[number] & { displayName: string; phoneE164: string | null }
  >()
  for (const snapshot of snapshots) {
    const id = canonical(snapshot.memberId)
    const person = byId.get(id)
    if (!person) continue
    const before = rows.get(id)
    rows.set(id, {
      ...(before ?? snapshot),
      memberId: id,
      present: snapshot.present || Boolean(before?.present),
      eligible: snapshot.eligible || Boolean(before?.eligible),
      displayName: person.displayName,
      phoneE164: person.phoneE164,
    })
  }
  return { rows: [...rows.values()], historyComplete: capture.historyComplete }
}
