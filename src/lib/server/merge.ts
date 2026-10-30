/**
 * Duplicate merge logic, deliberately separated from the server function that
 * exposes it so it can be exercised directly in tests and scripts without a
 * request context.
 *
 * A merge is always *soft*: the losing record is tombstoned via
 * `mergedIntoId`, never deleted. Nothing is destroyed, so a wrong call is
 * recoverable from `audit_log` — which matters because these are real people
 * and the source data genuinely mixes families sharing a phone with the same
 * person entered twice under a reversed name.
 */
import { and, eq, or } from 'drizzle-orm'
import type { db as Database } from '@/db'
import { members, mergeCandidates } from '@/db/schema'
import { recordAudit } from './audit'

/** Fields copied from the tombstoned record onto the survivor, gaps only. */
export const CARRY_OVER_FIELDS = [
  'givenName',
  'familyName',
  'photoUrl',
  'gender',
  'birthMonth',
  'birthDate',
  'maritalStatus',
  'ageGroupReported',
  'phoneE164',
  'phoneRaw',
  'whatsappE164',
  'residentialAddress',
  'digitalAddress',
  'invitedByText',
  'joinedAt',
] as const

type Tx = Parameters<Parameters<typeof Database.transaction>[0]>[0]

export type MergeResult = {
  keptId: string
  tombstonedId: string
  filledFields: string[]
}

/**
 * Merge `dropId` into `keepId` inside an existing transaction.
 *
 * Returns which fields were back-filled onto the survivor, which the caller
 * surfaces so the person making the decision can see what actually changed.
 */
export async function applyMerge(
  tx: Tx,
  input: { candidateId: string; keepId: string; dropId: string; actorUserId: string | null },
): Promise<MergeResult> {
  // Sequential, not Promise.all: a transaction holds a single connection, and
  // concurrent queries on it are unsafe (and deprecated in pg 8, removed in 9).
  const keep = await tx.query.members.findFirst({ where: eq(members.id, input.keepId) })
  const drop = await tx.query.members.findFirst({ where: eq(members.id, input.dropId) })

  if (!keep) throw new Error('The record you chose to keep no longer exists.')
  if (!drop) throw new Error('The other record no longer exists.')
  if (keep.mergedIntoId)
    throw new Error('The record you chose to keep has itself been merged away.')

  // Fill only the gaps on the survivor — never overwrite a value it already has.
  const fill: Partial<typeof members.$inferInsert> = {}
  const filledFields: string[] = []

  for (const key of CARRY_OVER_FIELDS) {
    if (keep[key] == null && drop[key] != null) {
      Object.assign(fill, { [key]: drop[key] })
      filledFields.push(key)
    }
  }

  // Merge the low-fill form answers, preferring whatever the survivor has.
  fill.profileExtra = { ...drop.profileExtra, ...keep.profileExtra }
  fill.updatedAt = new Date()

  await tx.update(members).set(fill).where(eq(members.id, input.keepId))

  await tx
    .update(members)
    .set({ mergedIntoId: input.keepId, status: 'inactive', updatedAt: new Date() })
    .where(eq(members.id, input.dropId))

  await tx
    .update(mergeCandidates)
    .set({
      status: 'merged',
      mergedIntoId: input.keepId,
      decidedBy: input.actorUserId,
      decidedAt: new Date(),
    })
    .where(eq(mergeCandidates.id, input.candidateId))

  /**
   * Any other pending pair involving the tombstoned record is now moot — but
   * pairs involving the *survivor* stay open, which is how a three-way
   * duplicate resolves correctly over two decisions.
   */
  await tx
    .update(mergeCandidates)
    .set({ status: 'merged', mergedIntoId: input.keepId, decidedAt: new Date() })
    .where(
      and(
        eq(mergeCandidates.status, 'pending'),
        or(
          eq(mergeCandidates.memberAId, input.dropId),
          eq(mergeCandidates.memberBId, input.dropId),
        ),
      ),
    )

  /*
   * Written through `tx`, not `db`: if anything after this throws, the row
   * claiming the merge must disappear with the merge itself.
   */
  await recordAudit(
    {
      actorUserId: input.actorUserId,
      action: 'duplicate.merged',
      entityType: 'member',
      entityId: input.keepId,
      // Full prior state of both records, so the merge can be undone by hand.
      before: { keep, drop },
      after: { keptId: input.keepId, tombstonedId: input.dropId, filledFields },
    },
    tx,
  )

  return { keptId: input.keepId, tombstonedId: input.dropId, filledFields }
}

/** Record that two similar-looking records are genuinely different people. */
export async function applyDistinct(
  tx: Tx,
  input: { candidateId: string; memberAId: string; memberBId: string; actorUserId: string | null },
): Promise<void> {
  await tx
    .update(mergeCandidates)
    .set({ status: 'distinct', decidedBy: input.actorUserId, decidedAt: new Date() })
    .where(eq(mergeCandidates.id, input.candidateId))

  await recordAudit(
    {
      actorUserId: input.actorUserId,
      action: 'duplicate.kept_separate',
      entityType: 'merge_candidate',
      entityId: input.candidateId,
      after: { memberAId: input.memberAId, memberBId: input.memberBId },
    },
    tx,
  )
}
