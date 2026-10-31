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
  /*
   * Included for the review screen's benefit rather than for gap-filling:
   * `display_name` is NOT NULL, so the survivor always has one and the
   * gap-fill branch can never fire for it. What it enables is a reviewer
   * overriding it by hand — which is the common case, because the duplicate
   * pairs that reach this screen are routinely one row in shouting capitals
   * and one in normal case.
   */
  'displayName',
  'givenName',
  'familyName',
  'photoUrl',
  'gender',
  'birthMonth',
  'birthDay',
  'birthYear',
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
  /** Fields the decider set by hand, overriding both records. */
  editedFields: string[]
}

/**
 * Values chosen by the person reviewing, keyed by carry-over field name.
 *
 * Only ever supplied from the review screen, where somebody has looked at
 * both records side by side. A value here wins over BOTH records — including
 * over a value the survivor already has, which gap-filling alone can never
 * do. That is the whole point: when a name is recorded in shouting capitals
 * on one row and misspelled on the other, neither is the answer.
 *
 * An explicit `null` means "clear this field", which is different from the
 * key being absent (leave it to the normal gap-fill).
 */
export type FieldChoices = Partial<Record<EditableField, string | null>>

/**
 * The fields a reviewer may set by hand.
 *
 * Deliberately only the text columns. Gender, birth month, marital status and
 * the dates are typed in the database, so accepting a free-text value for
 * them would mean coercing strings at the boundary and failing at insert time
 * on anything unexpected. Where those differ between two records, choosing
 * which record to keep is the honest way to decide — and the review dialog
 * says so rather than offering a box that cannot work.
 */
export const EDITABLE_FIELDS = [
  'displayName',
  'phoneE164',
  'whatsappE164',
  'residentialAddress',
  'digitalAddress',
  'invitedByText',
] as const

export type EditableField = (typeof EDITABLE_FIELDS)[number]

/**
 * Merge `dropId` into `keepId` inside an existing transaction.
 *
 * Returns which fields were back-filled onto the survivor, which the caller
 * surfaces so the person making the decision can see what actually changed.
 */
export async function applyMerge(
  tx: Tx,
  input: {
    candidateId: string
    keepId: string
    dropId: string
    actorUserId: string | null
    choices?: FieldChoices | undefined
  },
): Promise<MergeResult> {
  // Sequential, not Promise.all: a transaction holds a single connection, and
  // concurrent queries on it are unsafe (and deprecated in pg 8, removed in 9).
  const keep = await tx.query.members.findFirst({ where: eq(members.id, input.keepId) })
  const drop = await tx.query.members.findFirst({ where: eq(members.id, input.dropId) })

  if (!keep) throw new Error('The record you chose to keep no longer exists.')
  if (!drop) throw new Error('The other record no longer exists.')
  if (keep.mergedIntoId)
    throw new Error('The record you chose to keep has itself been merged away.')

  const fill: Partial<typeof members.$inferInsert> = {}
  const filledFields: string[] = []
  const editedFields: string[] = []
  const choices = input.choices ?? {}

  for (const key of CARRY_OVER_FIELDS) {
    if (Object.hasOwn(choices, key as EditableField)) {
      /*
       * A reviewed field. Applied even when the survivor already has a value
       * and even when it is being cleared — this is a person who has just
       * read both records deciding what is true, which outranks the
       * gap-filling heuristic below.
       */
      const chosen = choices[key as EditableField] ?? null
      if (keep[key] !== chosen) {
        Object.assign(fill, { [key]: chosen })
        editedFields.push(key)
      }
      continue
    }

    // Otherwise fill only the gaps — never overwrite a value the survivor has.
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
      after: { keptId: input.keepId, tombstonedId: input.dropId, filledFields, editedFields },
    },
    tx,
  )

  return { keptId: input.keepId, tombstonedId: input.dropId, filledFields, editedFields }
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
