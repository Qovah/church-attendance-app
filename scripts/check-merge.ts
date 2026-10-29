/**
 * Exercises the duplicate-merge logic against the real imported data and
 * asserts its invariants, then rolls the transaction back so nothing is
 * actually modified.
 *
 *   pnpm tsx scripts/check-merge.ts
 */
import 'dotenv/config'
import { and, count, desc, eq, isNull, or } from 'drizzle-orm'
import { db, pool } from '../src/db'
import { auditLog, members, mergeCandidates } from '../src/db/schema'
import { applyMerge } from '../src/lib/server/merge'

class Rollback extends Error {}

let failures = 0
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.info(`  PASS  ${label}`)
  } else {
    failures++
    console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

async function main() {
  const candidate = await db.query.mergeCandidates.findFirst({
    where: eq(mergeCandidates.status, 'pending'),
    orderBy: desc(mergeCandidates.score),
  })
  if (!candidate) throw new Error('No pending merge candidates. Run the import first.')

  const [a, b] = await Promise.all([
    db.query.members.findFirst({ where: eq(members.id, candidate.memberAId) }),
    db.query.members.findFirst({ where: eq(members.id, candidate.memberBId) }),
  ])
  if (!a || !b) throw new Error('Candidate references a missing member.')

  // Keep whichever record has more detail, as a human usually would.
  const filled = (m: typeof a) =>
    [
      m.gender,
      m.birthMonth,
      m.maritalStatus,
      m.phoneE164,
      m.residentialAddress,
      m.ageGroupReported,
    ].filter((v) => v != null).length
  const keep = filled(a) >= filled(b) ? a : b
  const drop = keep.id === a.id ? b : a

  const [liveBefore] = await db
    .select({ count: count() })
    .from(members)
    .where(and(eq(members.status, 'active'), isNull(members.mergedIntoId)))

  console.info(`\nMerging "${drop.displayName}" into "${keep.displayName}"`)
  console.info(`  score ${candidate.score} · ${(candidate.reasons as string[]).join('; ')}\n`)

  try {
    await db.transaction(async (tx) => {
      const result = await applyMerge(tx, {
        candidateId: candidate.id,
        keepId: keep.id,
        dropId: drop.id,
        actorUserId: null,
      })

      // Sequential: one connection per transaction (see merge.ts).
      const keepAfter = await tx.query.members.findFirst({ where: eq(members.id, keep.id) })
      const dropAfter = await tx.query.members.findFirst({ where: eq(members.id, drop.id) })
      const candAfter = await tx.query.mergeCandidates.findFirst({
        where: eq(mergeCandidates.id, candidate.id),
      })

      check('survivor is not tombstoned', keepAfter?.mergedIntoId == null)
      check('survivor stays active', keepAfter?.status === 'active')
      check('duplicate points at the survivor', dropAfter?.mergedIntoId === keep.id)
      check('duplicate is marked inactive', dropAfter?.status === 'inactive')
      check('duplicate row still exists (soft merge)', dropAfter != null)
      check('candidate marked merged', candAfter?.status === 'merged')
      check('candidate records the survivor', candAfter?.mergedIntoId === keep.id)

      // No pre-existing value on the survivor may be overwritten.
      const overwritten = (
        [
          'gender',
          'birthMonth',
          'maritalStatus',
          'phoneE164',
          'residentialAddress',
          'joinedAt',
        ] as const
      ).filter((k) => keep[k] != null && keepAfter?.[k] !== keep[k])
      check('no existing field was overwritten', overwritten.length === 0, overwritten.join(', '))

      // Back-filled fields must actually have come from the duplicate.
      const wrongFill = result.filledFields.filter((f) => {
        const key = f as keyof typeof keep
        return keep[key] != null || keepAfter?.[key] !== drop[key]
      })
      check(
        'back-filled fields came from the duplicate',
        wrongFill.length === 0,
        wrongFill.join(', '),
      )

      const [liveInTx] = await tx
        .select({ count: count() })
        .from(members)
        .where(and(eq(members.status, 'active'), isNull(members.mergedIntoId)))
      check(
        'live roster count drops by exactly 1',
        (liveInTx?.count ?? 0) === (liveBefore?.count ?? 0) - 1,
        `${liveBefore?.count} -> ${liveInTx?.count}`,
      )

      const [audit] = await tx
        .select({ count: count() })
        .from(auditLog)
        .where(and(eq(auditLog.action, 'duplicate.merged'), eq(auditLog.entityId, keep.id)))
      check('merge is written to the audit log', (audit?.count ?? 0) >= 1)

      const [orphans] = await tx
        .select({ count: count() })
        .from(mergeCandidates)
        .where(
          and(
            eq(mergeCandidates.status, 'pending'),
            or(eq(mergeCandidates.memberAId, drop.id), eq(mergeCandidates.memberBId, drop.id)),
          ),
        )
      check('no pending pairs still reference the duplicate', (orphans?.count ?? 0) === 0)

      console.info(`\n  back-filled: ${result.filledFields.join(', ') || '(nothing to fill)'}`)

      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }

  // Confirm the rollback really restored everything.
  const [keepFinal, dropFinal, candFinal] = await Promise.all([
    db.query.members.findFirst({ where: eq(members.id, keep.id) }),
    db.query.members.findFirst({ where: eq(members.id, drop.id) }),
    db.query.mergeCandidates.findFirst({ where: eq(mergeCandidates.id, candidate.id) }),
  ])

  console.info('')
  check('rollback restored the duplicate', dropFinal?.mergedIntoId == null)
  check('rollback restored the candidate to pending', candFinal?.status === 'pending')
  check(
    'rollback left the survivor untouched',
    keepFinal?.updatedAt?.getTime() === keep.updatedAt?.getTime(),
  )

  console.info(failures === 0 ? '\nAll merge invariants hold.' : `\n${failures} check(s) failed.`)
  if (failures > 0) process.exitCode = 1
}

main()
  .catch((error: unknown) => {
    console.error('\nCheck failed:', error)
    process.exitCode = 1
  })
  .finally(() => pool.end())
