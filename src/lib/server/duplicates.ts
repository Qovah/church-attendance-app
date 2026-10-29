import { createServerFn } from '@tanstack/react-start'
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { members, mergeCandidates } from '@/db/schema'
import { applyDistinct, applyMerge } from './merge'
import { requireCapability } from './middleware'

const memberSummary = {
  id: members.id,
  displayName: members.displayName,
  givenName: members.givenName,
  familyName: members.familyName,
  gender: members.gender,
  birthMonth: members.birthMonth,
  maritalStatus: members.maritalStatus,
  ageGroupReported: members.ageGroupReported,
  phoneE164: members.phoneE164,
  phoneRaw: members.phoneRaw,
  whatsappE164: members.whatsappE164,
  residentialAddress: members.residentialAddress,
  membershipStage: members.membershipStage,
  joinedAt: members.joinedAt,
  invitedByText: members.invitedByText,
}

/**
 * The pending duplicate review queue, worst-first.
 *
 * Candidates whose members have already been merged away by another decision
 * are skipped, which is how three-way duplicates resolve correctly: merging
 * A into B leaves the (B, C) pair still reviewable.
 */
export const fetchDuplicates = createServerFn({ method: 'GET' })
  .middleware([requireCapability('member:write')])
  .handler(async () => {
    const rows = await db
      .select({
        id: mergeCandidates.id,
        score: mergeCandidates.score,
        reasons: mergeCandidates.reasons,
        aId: mergeCandidates.memberAId,
        bId: mergeCandidates.memberBId,
      })
      .from(mergeCandidates)
      .where(eq(mergeCandidates.status, 'pending'))
      .orderBy(desc(mergeCandidates.score))
      .limit(200)

    const ids = [...new Set(rows.flatMap((r) => [r.aId, r.bId]))]
    if (ids.length === 0) return { candidates: [], remaining: 0 }

    const people = await db
      .select(memberSummary)
      .from(members)
      .where(and(inArray(members.id, ids), isNull(members.mergedIntoId)))
    const byId = new Map(people.map((p) => [p.id, p]))

    const candidates = rows
      .map((r) => {
        const left = byId.get(r.aId)
        const right = byId.get(r.bId)
        // One side already merged away — nothing left to decide.
        if (!left || !right) return null
        return {
          id: r.id,
          score: Number(r.score),
          reasons: r.reasons,
          a: left,
          b: right,
        }
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)

    return { candidates, remaining: candidates.length }
  })

const decideInput = z.object({
  candidateId: z.string().uuid(),
  decision: z.enum(['merge', 'distinct']),
  /** Which record survives. Required when merging. */
  keepId: z.string().uuid().optional(),
})

/**
 * Record a human decision about a suspected duplicate.
 *
 * A merge is a *soft* merge: the losing record is tombstoned with
 * `mergedIntoId` rather than deleted, missing fields are copied onto the
 * survivor, and the before/after is written to `audit_log`. Nothing is
 * destroyed, so a wrong call is recoverable — which matters because these are
 * real people and the source data genuinely mixes families sharing a phone
 * with the same person entered twice.
 */
export const decideDuplicate = createServerFn({ method: 'POST' })
  .middleware([requireCapability('member:write')])
  .validator((data: unknown) => decideInput.parse(data))
  .handler(async ({ data, context }) => {
    const candidate = await db.query.mergeCandidates.findFirst({
      where: eq(mergeCandidates.id, data.candidateId),
    })
    if (!candidate) throw new Error('That duplicate has already been dealt with.')
    if (candidate.status !== 'pending') throw new Error('That duplicate was already decided.')

    if (data.decision === 'distinct') {
      await db.transaction((tx) =>
        applyDistinct(tx, {
          candidateId: candidate.id,
          memberAId: candidate.memberAId,
          memberBId: candidate.memberBId,
          actorUserId: context.user.id,
        }),
      )
      return { ok: true as const, merged: false as const }
    }

    const keepId = data.keepId
    if (!keepId || (keepId !== candidate.memberAId && keepId !== candidate.memberBId)) {
      throw new Error('Choose which of the two records to keep.')
    }
    const dropId = keepId === candidate.memberAId ? candidate.memberBId : candidate.memberAId

    const result = await db.transaction((tx) =>
      applyMerge(tx, {
        candidateId: candidate.id,
        keepId,
        dropId,
        actorUserId: context.user.id,
      }),
    )

    return {
      ok: true as const,
      merged: true as const,
      keptId: result.keptId,
      droppedId: result.tombstonedId,
      filledFields: result.filledFields,
    }
  })

export const duplicatesQueryOptions = {
  queryKey: ['duplicates'] as const,
  queryFn: () => fetchDuplicates(),
}
