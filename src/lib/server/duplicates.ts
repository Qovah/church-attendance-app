import { createServerFn } from '@tanstack/react-start'
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { attendance, members, mergeCandidates, services } from '@/db/schema'
import { findDuplicatePairs } from '@/lib/duplicate-match'
import { recordAudit } from './audit'
import { type FieldChoices, applyDistinct, applyMerge } from './merge'
import { requirePermission } from './middleware'

const memberSummary = {
  id: members.id,
  displayName: members.displayName,
  givenName: members.givenName,
  familyName: members.familyName,
  gender: members.gender,
  birthMonth: members.birthMonth,
  birthDay: members.birthDay,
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
  .middleware([requirePermission('duplicates.read')])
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

/**
 * Re-examine the whole roster for duplicates nobody has judged yet.
 *
 * This closes two gaps, and the second is the bigger one.
 *
 * 1. **Detection only ever ran during a spreadsheet import.** A duplicate
 *    created any other way — someone registered twice at the desk on a Sunday,
 *    which is the common case — was never compared against anybody and so
 *    never appeared in this queue at all. There was no way to ask the question
 *    again short of re-importing a sheet.
 * 2. **The old queueing bar missed misspellings.** A pair whose names are the
 *    same name spelt two ways scores about 0.42, under the old flat 0.45 cut,
 *    so it was computed and then discarded. See `evaluateMemberPair`.
 *
 * Decided pairs never come back. The unique index on (member_a_id,
 * member_b_id) plus `onConflictDoNothing` means a pair already merged or
 * already marked "different people" is left exactly as it was — so this is
 * safe to run as often as anybody likes, and marking two people as distinct is
 * permanent rather than something a rescan undoes.
 */
export const rescanDuplicates = createServerFn({ method: 'POST' })
  .middleware([requirePermission('duplicates.resolve')])
  .handler(async ({ context }) => {
    const roster = await db
      .select({
        id: members.id,
        displayName: members.displayName,
        phoneE164: members.phoneE164,
        gender: members.gender,
        birthMonth: members.birthMonth,
        residentialAddress: members.residentialAddress,
      })
      .from(members)
      .where(isNull(members.mergedIntoId))

    const pairs = findDuplicatePairs(roster)

    /*
     * Capped. The insert is cheap but a queue of thousands is not a worklist,
     * and a roster that produces one has a data problem this screen cannot
     * fix. Worst-first, so the cap keeps the pairs most likely to be real.
     */
    const rows = pairs.slice(0, 500).map(({ a, b, verdict }) => ({
      memberAId: a.id,
      memberBId: b.id,
      score: verdict.score.toFixed(3),
      reasons: verdict.reasons,
    }))

    const inserted =
      rows.length === 0
        ? []
        : await db
            .insert(mergeCandidates)
            .values(rows)
            .onConflictDoNothing()
            .returning({ id: mergeCandidates.id })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'duplicate.rescanned',
      entityType: 'merge_candidate',
      entityId: 'rescan',
      after: {
        rosterSize: roster.length,
        pairsFound: pairs.length,
        newCandidates: inserted.length,
      },
    })

    return {
      ok: true as const,
      rosterSize: roster.length,
      pairsFound: pairs.length,
      /** Pairs that were not already in the queue or already decided. */
      added: inserted.length,
    }
  })

const decideInput = z.object({
  candidateId: z.string().uuid(),
  decision: z.enum(['merge', 'distinct']),
  /** Which record survives. Required when merging. */
  keepId: z.string().uuid().optional(),
  /**
   * Field values chosen by the reviewer, which beat BOTH records.
   *
   * Absent for a plain one-click merge, which keeps the old gap-filling
   * behaviour. Present when somebody worked through the fields side by side.
   */
  choices: z.record(z.string(), z.string().nullable()).optional(),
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
  .middleware([requirePermission('duplicates.resolve')])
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
        choices: data.choices as FieldChoices | undefined,
      }),
    )

    return {
      ok: true as const,
      merged: true as const,
      keptId: result.keptId,
      droppedId: result.tombstonedId,
      filledFields: result.filledFields,
      editedFields: result.editedFields,
    }
  })

/**
 * What permanently deleting a record would take with it.
 *
 * Read before the confirm dialog, because a member row is not an island: the
 * foreign keys cascade, so deleting somebody removes their attendance rows
 * too — and an attendance row inside a CLOSED roll is a published figure.
 * Reports that quoted "412 present" would quietly start saying 411.
 *
 * Nobody should discover that after clicking. Hence a separate call whose
 * only job is to put the number in front of them first.
 */
export const fetchDeletionImpact = createServerFn({ method: 'GET' })
  .middleware([requirePermission('members.delete')])
  .validator((data: unknown) => z.object({ memberId: z.string().uuid() }).parse(data))
  .handler(async ({ data }) => {
    const member = await db.query.members.findFirst({ where: eq(members.id, data.memberId) })
    if (!member) throw new Error('That record no longer exists.')

    const [attendanceRows] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(attendance)
      .where(eq(attendance.memberId, data.memberId))

    const [closedRolls] = await db
      .select({ value: sql<number>`count(distinct ${attendance.serviceId})::int` })
      .from(attendance)
      .innerJoin(services, eq(services.id, attendance.serviceId))
      .where(and(eq(attendance.memberId, data.memberId), isNotNull(services.rollClosedAt)))

    return {
      displayName: member.displayName,
      attendanceRows: attendanceRows?.value ?? 0,
      closedRolls: closedRolls?.value ?? 0,
    }
  })

/**
 * Permanently delete a member record.
 *
 * Asked for deliberately (DECISIONS.md §6) as the alternative to merging:
 * sometimes a row is simply junk — a test entry, a mis-scanned form — and
 * tombstoning it leaves clutter that looks like a real person who left.
 *
 * It is a hard DELETE and the foreign keys cascade, so this is the one
 * destructive action in the app. Three things make that survivable:
 *
 *  - It needs `members.delete`, which no seeded role except Administrator has.
 *  - The complete row, and the counts of what cascaded, go into the audit log
 *    FIRST. The member can be recreated by hand from that row; their
 *    attendance cannot, which is why the dialog says so.
 *  - `fetchDeletionImpact` puts the consequence on screen beforehand.
 *
 * A record that has been merged into another is refused: that is a tombstone
 * carrying somebody's history, and deleting it would take the history with it
 * while the survivor keeps pointing at nothing.
 */
export const deleteMemberPermanently = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.delete')])
  .validator((data: unknown) =>
    z
      .object({
        memberId: z.string().uuid(),
        /** Closes the duplicate pair too, when deleting from that screen. */
        candidateId: z.string().uuid().optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const member = await db.query.members.findFirst({ where: eq(members.id, data.memberId) })
    if (!member) throw new Error('That record no longer exists.')
    if (member.mergedIntoId) {
      throw new Error(
        'That record was merged into another one. It is holding history for the surviving record, so it cannot be deleted.',
      )
    }

    const [attendanceRows] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(attendance)
      .where(eq(attendance.memberId, data.memberId))

    await db.transaction(async (tx) => {
      /*
       * Audited BEFORE the delete, inside the transaction. Afterwards there
       * would be nothing left to describe, and `entityId` deliberately keeps
       * the id of a row that no longer exists — that is what makes the log
       * searchable when somebody asks where a person went.
       */
      await recordAudit(
        {
          actorUserId: context.user.id,
          action: 'member.deleted',
          entityType: 'member',
          entityId: data.memberId,
          before: { ...member, createdAt: null, updatedAt: null },
          after: {
            attendanceRowsRemoved: attendanceRows?.value ?? 0,
            permanent: true,
          },
        },
        tx,
      )

      if (data.candidateId) {
        await tx
          .update(mergeCandidates)
          .set({ status: 'distinct', decidedBy: context.user.id, decidedAt: new Date() })
          .where(eq(mergeCandidates.id, data.candidateId))
      }

      await tx.delete(members).where(eq(members.id, data.memberId))
    })

    return {
      ok: true as const,
      deletedId: data.memberId,
      attendanceRowsRemoved: attendanceRows?.value ?? 0,
    }
  })
