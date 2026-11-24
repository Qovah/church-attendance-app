import { createServerFn } from '@tanstack/react-start'
import { and, count, eq, isNull, or, sql } from 'drizzle-orm'
import { db } from '@/db'
import { aiImportDrafts, groupMembers, groups, members, mergeCandidates } from '@/db/schema'
import { requirePermission } from './middleware'
/*
 * `notMerged` and `liveMember` live in ./roster-filters, and the React Query
 * options in src/lib/queries/roster.ts: this module must export server
 * functions and types only, or a route importing a plain value from it would
 * bundle the schema for the browser (CLAUDE.md §1).
 */
import { liveMember, notMerged } from './roster-filters'

export type RosterHealth = {
  total: number
  active: number
  byStage: { stage: string; count: number }[]
  gender: { male: number; female: number; unknown: number }
  marital: { married: number; single: number; other: number; unknown: number }
  birthdaysThisMonth: number
  /**
   * 1-12, resolved on the server alongside the count above.
   *
   * Returned rather than derived in the component so the label can never
   * disagree with the figure — the client's clock and timezone are not
   * necessarily the server's, and computing it during render is also impure.
   */
  birthdayMonth: number
  /** Things a human needs to act on. */
  issues: {
    pendingDuplicates: number
    missingPhone: number
    /** In no cell AND no ministry — attached to nothing at all. */
    noGroupAtAll: number
    missingBirthMonth: number
    nameNeedsReview: number
    /**
     * People read from a list who are waiting for THIS user to finish
     * reviewing them.
     *
     * Scoped to the caller because a draft is somebody's working state, not
     * a shared queue — the dialog refuses to open another person's. It is on
     * the dashboard because until now the only way to discover an unfinished
     * review was to reopen the Add members dialog and notice it, which means
     * a list somebody half-checked on Sunday is simply forgotten. These are
     * real people who were written down and never added.
     */
    draftsAwaitingReview: number
    /** How many drafts those people are spread across. */
    draftCount: number
  }
}

/**
 * Dashboard figures.
 *
 * Deliberately framed as "things to fix" rather than vanity metrics: the point
 * of this screen is to make data decay visible, because a roster nobody
 * maintains is what turns an attendance report into fiction.
 */
export const fetchRosterHealth = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .handler(async ({ context }): Promise<RosterHealth> => {
    const currentMonth = new Date().getMonth() + 1

    const [
      totals,
      stages,
      genders,
      maritals,
      birthdays,
      pendingDuplicates,
      missingPhone,
      unassigned,
      missingBirthMonth,
      nameReview,
      pendingDrafts,
    ] = await Promise.all([
      db
        .select({
          total: count(),
          active: sql<number>`count(*) filter (where ${members.status} = 'active')`.mapWith(Number),
        })
        .from(members)
        .where(notMerged),

      db
        .select({ stage: members.membershipStage, count: count() })
        .from(members)
        .where(notMerged)
        .groupBy(members.membershipStage),

      db
        .select({ gender: members.gender, count: count() })
        .from(members)
        .where(notMerged)
        .groupBy(members.gender),

      db
        .select({ marital: members.maritalStatus, count: count() })
        .from(members)
        .where(notMerged)
        .groupBy(members.maritalStatus),

      db
        .select({ count: count() })
        .from(members)
        .where(and(eq(members.birthMonth, currentMonth), liveMember)),

      db
        .select({ count: count() })
        .from(mergeCandidates)
        .where(eq(mergeCandidates.status, 'pending')),

      db
        .select({ count: count() })
        .from(members)
        .where(and(isNull(members.phoneE164), liveMember)),

      /*
       * Attached to nothing: no real cell AND no ministry.
       *
       * "No real cell" means the Unassigned bucket or nothing at all — the
       * bucket exists so a new member is never invisible, not as a placement.
       * Ministries count here by decision: somebody in the choir is at least
       * known to a group of people, even though a ministry owns no attendance
       * and gives them no cell leader watching for them specifically.
       */
      db
        .select({ count: count() })
        .from(members)
        .leftJoin(groups, eq(groups.id, members.primaryCellId))
        .where(
          and(
            liveMember,
            or(isNull(members.primaryCellId), eq(groups.isUnassignedBucket, true)),
            sql`not exists (
              select 1 from ${groupMembers}
              inner join ${groups} as ministry on ministry.id = ${groupMembers.groupId}
              where ${groupMembers.memberId} = ${members.id} and ministry.type = 'ministry'
            )`,
          ),
        ),

      db
        .select({ count: count() })
        .from(members)
        .where(and(isNull(members.birthMonth), liveMember)),

      // A family name we couldn't confidently split blocks SMS personalisation.
      db
        .select({ count: count() })
        .from(members)
        .where(and(isNull(members.familyName), liveMember)),

      /*
       * Unreviewed AI/spreadsheet drafts belonging to the caller.
       *
       * The people are counted out of the `rows` JSON rather than stored as
       * a column, because a draft's row count changes as somebody drops
       * people during review and a denormalised count would drift. Dropped
       * rows are excluded — they are not waiting for anything.
       */
      db
        .select({
          drafts: count(),
          people: sql<number>`coalesce(sum((
            select count(*) from jsonb_array_elements(${aiImportDrafts.rows}) as r
            where coalesce((r->>'dropped')::boolean, false) = false
          )), 0)`.mapWith(Number),
        })
        .from(aiImportDrafts)
        .where(
          and(eq(aiImportDrafts.status, 'draft'), eq(aiImportDrafts.createdBy, context.user.id)),
        ),
    ])

    const genderOf = (key: 'male' | 'female') => genders.find((g) => g.gender === key)?.count ?? 0
    const maritalOf = (key: string) => maritals.find((m) => m.marital === key)?.count ?? 0

    return {
      total: totals[0]?.total ?? 0,
      active: totals[0]?.active ?? 0,
      byStage: stages.map((s) => ({ stage: s.stage, count: s.count })),
      gender: {
        male: genderOf('male'),
        female: genderOf('female'),
        unknown: genders.find((g) => g.gender === null)?.count ?? 0,
      },
      marital: {
        married: maritalOf('married'),
        single: maritalOf('single'),
        other: maritalOf('divorced') + maritalOf('separated') + maritalOf('widowed'),
        unknown: maritals.find((m) => m.marital === null)?.count ?? 0,
      },
      birthdaysThisMonth: birthdays[0]?.count ?? 0,
      birthdayMonth: currentMonth,
      issues: {
        pendingDuplicates: pendingDuplicates[0]?.count ?? 0,
        missingPhone: missingPhone[0]?.count ?? 0,
        noGroupAtAll: unassigned[0]?.count ?? 0,
        missingBirthMonth: missingBirthMonth[0]?.count ?? 0,
        nameNeedsReview: nameReview[0]?.count ?? 0,
        draftsAwaitingReview: pendingDrafts[0]?.people ?? 0,
        draftCount: pendingDrafts[0]?.drafts ?? 0,
      },
    }
  })
