/**
 * The member directory.
 *
 * Two things shape this module.
 *
 * First, contact details are privileged — but not all equally. Every role may
 * read a phone number (`member:read:phone`), because a leader who can see an
 * absence but cannot ring the person has been given a problem and no way to
 * act on it. Home addresses are narrower and stay behind `member:read:all`.
 * Roughly a third of this roster are minors, so redaction happens **server-side** —
 * the narrower role never receives the data at all, rather than receiving it
 * and having the UI decline to draw it.
 *
 * Second, the roster is about a thousand people, which is small enough to send
 * whole and sort and filter in the browser. That keeps the directory instant
 * on a phone with one patchy bar of signal, which is the actual deployment
 * environment. If this ever reaches five figures, paginate server-side; until
 * then a single query beats a round trip per keystroke.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import { db } from '@/db'
import {
  attendance,
  groupMembers,
  groups,
  members,
  memberRegistrations,
  mergeCandidates,
  services,
  serviceTypes,
} from '@/db/schema'
import {
  EDUCATION_LEVELS,
  EMPLOYMENT_STATUSES,
  type EducationLevel,
  type EmploymentStatus,
  followUpFor,
} from '@/lib/employment'
import { can } from '@/lib/permission-catalog'
import {
  SUGGEST_MATCH_THRESHOLD,
  findDuplicatePairs,
  scoreRegistrationMatch,
} from '@/lib/duplicate-match'
import { nameMatchKey } from '@/lib/names'
import { formatPhoneForDisplay, parsePhone } from '@/lib/phone'
import { toCsv } from '@/lib/csv'
import { MONTH_NAMES } from '@/lib/dates'
import { recordAudit } from './audit'
import { unassignedFallbackCellId } from './group-tree'
import { authedMiddleware, ForbiddenError, requirePermission } from './middleware'
import { notMerged, byName } from './roster-filters'

/** The region a cell sits under — joined for its name, never for filtering. */
const cellRegion = alias(groups, 'cell_region')

/**
 * The member who leads a cell, joined only so the picker can show the name.
 *
 * Shown because "which cell is Esi's?" is the question people actually have —
 * the leader is remembered and the cell's own name is not.
 */
const cellLeader = alias(members, 'cell_leader')

export type MemberListRow = {
  id: string
  displayName: string
  gender: 'male' | 'female' | null
  maritalStatus: string | null
  membershipStage: string
  status: string
  ageGroupReported: string | null
  birthMonth: number | null
  cellId: string | null
  cellName: string | null
  /** Null when the viewer lacks `member:read:all`. Not merely hidden — absent. */
  phoneE164: string | null
  residentialAddress: string | null
}

export type MembersPayload = {
  members: MemberListRow[]
  /**
   * Cells to put a member in.
   *
   * `regionId` is what the picker groups by, and `regionName` what it shows:
   * every region has a cell called "Unassigned", and three rows reading
   * "Unassigned" in one flat dropdown is how somebody files a member under the
   * wrong region. `leaderName` is carried so a cell can be found by who leads
   * it, which is the thing people remember.
   */
  cells: {
    id: string
    name: string
    isUnassignedBucket: boolean
    regionId: string | null
    regionName: string | null
    leaderName: string | null
  }[]
  /** Ministries someone can be put in. Overlapping, unlike cells. */
  ministries: { id: string; name: string }[]
  /** Whether the viewer was given contact details, so the UI knows not to offer them. */
  canSeeContacts: boolean
  /** Narrower than `canSeeContacts`: home and digital addresses. */
  canSeeAddress: boolean
}

export const fetchMembers = createServerFn({ method: 'GET' })
  /*
   * Whether you may open the list is now a single permission, enforced in
   * middleware rather than by a hand-written check in the handler. Which
   * FIELDS come back is still a separate question, answered by the two flags
   * below — someone can be allowed to see the roll and not the phone numbers.
   */
  .middleware([requirePermission('members.read')])
  .handler(async ({ context }): Promise<MembersPayload> => {
    const canSeeContacts = can(context.permissions, 'members.read.phone')
    const canSeeAddress = can(context.permissions, 'members.read.address')

    const rows = await db
      .select({
        id: members.id,
        displayName: members.displayName,
        gender: members.gender,
        maritalStatus: members.maritalStatus,
        membershipStage: members.membershipStage,
        status: members.status,
        ageGroupReported: members.ageGroupReported,
        birthMonth: members.birthMonth,
        cellId: members.primaryCellId,
        cellName: groups.name,
        phoneE164: members.phoneE164,
        residentialAddress: members.residentialAddress,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .where(notMerged)
      .orderBy(asc(byName))

    const [cells, ministries] = await Promise.all([
      db
        .select({
          id: groups.id,
          name: groups.name,
          isUnassignedBucket: groups.isUnassignedBucket,
          regionId: groups.parentId,
          regionName: cellRegion.name,
          leaderName: cellLeader.displayName,
        })
        .from(groups)
        .leftJoin(cellRegion, eq(cellRegion.id, groups.parentId))
        .leftJoin(cellLeader, eq(cellLeader.id, groups.leaderMemberId))
        .where(and(eq(groups.type, 'cell'), eq(groups.isActive, true)))
        /* Region first, so the picker groups a region's cells together. */
        .orderBy(asc(cellRegion.name), asc(groups.name)),
      db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .where(and(eq(groups.type, 'ministry'), eq(groups.isActive, true)))
        .orderBy(asc(groups.name)),
    ])

    return {
      members: rows.map((r) => ({
        ...r,
        gender: r.gender as 'male' | 'female' | null,
        // Redacted here, not in the component. See the module comment.
        phoneE164: canSeeContacts ? r.phoneE164 : null,
        residentialAddress: canSeeAddress ? r.residentialAddress : null,
      })),
      cells,
      ministries,
      canSeeContacts,
      canSeeAddress,
    }
  })

/** A fresh, permission-redacted snapshot of the complete member directory. */
export const downloadMembersCsv = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.read'), requirePermission('reports.export')])
  .handler(async ({ context }) => {
    const includePhone = can(context.permissions, 'members.read.phone')
    const rows = await db
      .select({
        displayName: members.displayName,
        cellName: groups.name,
        membershipStage: members.membershipStage,
        status: members.status,
        phoneE164: members.phoneE164,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .where(notMerged)
      .orderBy(asc(byName), asc(members.id))
    const title = 'Members'
    const buffer = Buffer.from(
      toCsv([
        ['Name', 'Cell', 'Stage', 'Status', ...(includePhone ? ['Phone'] : [])],
        ...rows.map((r) => [
          r.displayName,
          r.cellName ?? 'Unassigned',
          r.membershipStage,
          r.status,
          ...(includePhone ? [r.phoneE164] : []),
        ]),
      ]),
      'utf8',
    )
    await recordAudit({
      actorUserId: context.user.id,
      action: 'report.exported',
      entityType: 'report_export',
      entityId: 'members',
      after: {
        report: title,
        format: 'csv',
        rows: rows.length,
        includedPhoneNumbers: includePhone,
      },
    })
    return {
      filename: `members-${new Date().toISOString().slice(0, 10)}.csv`,
      base64: buffer.toString('base64'),
      byteLength: buffer.byteLength,
    }
  })

/**
 * One existing member who might be the person being registered.
 *
 * `phoneDisplay` is redacted exactly like every other contact detail: a viewer
 * without `members.read.phone` is told only *that* a number matched, never
 * what it is. Without that, this endpoint would be a phone-number oracle —
 * type numbers until a row lights up.
 */
export type SimilarMember = {
  id: string
  displayName: string
  cellName: string | null
  membershipStage: string
  status: string
  phoneDisplay: string | null
  samePhone: boolean
  /** 0..1, for ordering. Not shown as a percentage: it is not a probability. */
  score: number
  reasons: string[]
}

const similarInput = z.object({
  name: z.string().trim().max(120).default(''),
  phone: z.string().trim().max(40).nullable().default(null),
  gender: z.enum(['male', 'female']).nullable().default(null),
  /** The record being edited, which is never a match for itself. */
  excludeId: z.string().uuid().nullable().default(null),
})

/** How many suggestions a registrar is shown. More than this is a roster dump. */
const MAX_SUGGESTIONS = 5

/**
 * "Is this person already on the roll?", asked while the form is being filled.
 *
 * This exists because the old answer arrived too late to act on: `createMember`
 * returned a `possibleDuplicateOf` note *after* the record had been written,
 * on an exact phone match only, so a name typed a second way created a silent
 * duplicate that surfaced weeks later in the review queue.
 *
 * Matching is order-insensitive and tolerant of spelling and of missing middle
 * names — see `scoreRegistrationMatch`. "Nana Kojo" finds "Kojo Nana", because
 * reversed pairs are a real and common shape in this dataset.
 *
 * It warns; it never blocks. Families share handsets and genuinely distinct
 * people share names here, so refusing a registration on this evidence would
 * turn a good hint into a door somebody cannot get through on a Sunday
 * morning. Creating the member stays the registrar's decision.
 *
 * Scored in JS over the whole roster rather than in SQL: it is ~1,000 rows,
 * the ranking is the same code the importer uses, and expressing
 * token-order-insensitive matching in SQL would be a second implementation to
 * keep in step with the first.
 */
export const findSimilarMembers = createServerFn({ method: 'GET' })
  .middleware([requirePermission('members.read')])
  .validator((data: unknown) => similarInput.parse(data))
  .handler(async ({ data, context }): Promise<SimilarMember[]> => {
    const typedName = data.name.trim()

    /*
     * An unparseable number is simply not matched on, rather than an error:
     * this runs against a field somebody is still typing, and half a phone
     * number is the normal state of it, not a mistake to report.
     */
    let phoneE164: string | null = null
    if (data.phone) {
      const parsed = parsePhone(data.phone)
      if (parsed.ok) phoneE164 = parsed.e164
    }

    /* Nothing to go on yet. A single short token matches half the roster. */
    if (nameMatchKey(typedName).split(' ').filter(Boolean).length === 0 && !phoneE164) {
      return []
    }

    const canSeeContacts = can(context.permissions, 'members.read.phone')

    const rows = await db
      .select({
        id: members.id,
        displayName: members.displayName,
        phoneE164: members.phoneE164,
        gender: members.gender,
        birthMonth: members.birthMonth,
        residentialAddress: members.residentialAddress,
        membershipStage: members.membershipStage,
        status: members.status,
        cellName: groups.name,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .where(notMerged)

    const typed = { displayName: typedName, phoneE164, gender: data.gender }

    return rows
      .filter((row) => row.id !== data.excludeId)
      .map((row) => ({ row, ...scoreRegistrationMatch(typed, row) }))
      .filter((m) => m.score >= SUGGEST_MATCH_THRESHOLD)
      .toSorted((a, b) => b.score - a.score || a.row.displayName.localeCompare(b.row.displayName))
      .slice(0, MAX_SUGGESTIONS)
      .map(({ row, score, reasons }) => ({
        id: row.id,
        displayName: row.displayName,
        cellName: row.cellName,
        membershipStage: row.membershipStage,
        status: row.status,
        /* Redacted here, not in the component. See the module comment. */
        phoneDisplay: canSeeContacts && row.phoneE164 ? formatPhoneForDisplay(row.phoneE164) : null,
        samePhone: phoneE164 !== null && row.phoneE164 === phoneE164,
        score,
        reasons,
      }))
  })

const assignCellInput = z.object({
  memberIds: z.array(z.string().uuid()).min(1).max(1000),
  cellId: z.string().uuid(),
})

/**
 * Put members into a cell — in bulk, because the starting position is 910
 * people in one undifferentiated bucket and doing that one at a time is not a
 * realistic afternoon.
 */
export const assignMembersToCell = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.update')])
  .validator((data: unknown) => assignCellInput.parse(data))
  .handler(async ({ data, context }) => {
    const cell = await db.query.groups.findFirst({ where: eq(groups.id, data.cellId) })
    if (!cell) throw new Error('That cell no longer exists.')
    if (cell.type !== 'cell') {
      throw new Error(
        `${cell.name} is not a cell. Only a cell can be responsible for marking attendance.`,
      )
    }
    if (!cell.isActive) throw new Error(`${cell.name} is archived. Restore it first.`)

    const updated = await db
      .update(members)
      .set({ primaryCellId: data.cellId, updatedAt: new Date() })
      .where(and(inArray(members.id, data.memberIds), notMerged))
      .returning({ id: members.id })

    await recordAudit({
      actorUserId: context.user.id,
      action: 'member.cell_assigned',
      entityType: 'group',
      entityId: data.cellId,
      after: { cellName: cell.name, memberCount: updated.length },
    })

    return { ok: true as const, moved: updated.length, cellName: cell.name }
  })

export type MemberDetail = MemberListRow & {
  registrationServiceId: string | null
  /** Overlapping ministry membership, unlike the single owning cell. */
  ministries: { id: string; name: string }[]
  birthDay: number | null
  birthYear: number | null
  employmentStatus: string | null
  educationLevel: string | null
  jobTitle: string | null
  industry: string | null
  businessType: string | null
  skills: string | null
  otherStatus: string | null
  givenName: string | null
  familyName: string | null
  whatsappE164: string | null
  /** Redacted with the other contact details, same as the phone number. */
  email: string | null
  digitalAddress: string | null
  invitedByText: string | null
  notes: string | null
  source: string
  joinedAt: string | null
  photoUrl: string | null
  /**
   * Whether this member can sign in. A boolean rather than the `user.id`
   * itself: the detail page only needs to know not to offer "Give access"
   * twice, and the id is of no use to it.
   */
  hasLogin: boolean
}

const memberIdInput = z.object({ id: z.string().uuid() })

export const fetchMember = createServerFn({ method: 'GET' })
  .middleware([requirePermission('members.read')])
  .validator((data: unknown) => memberIdInput.parse(data))
  .handler(async ({ data, context }): Promise<MemberDetail> => {
    const canSeeContacts = can(context.permissions, 'members.read.phone')
    const canSeeAddress = can(context.permissions, 'members.read.address')

    const [row] = await db
      .select({
        id: members.id,
        displayName: members.displayName,
        givenName: members.givenName,
        familyName: members.familyName,
        gender: members.gender,
        maritalStatus: members.maritalStatus,
        membershipStage: members.membershipStage,
        status: members.status,
        ageGroupReported: members.ageGroupReported,
        birthMonth: members.birthMonth,
        birthDay: members.birthDay,
        birthYear: members.birthYear,
        employmentStatus: members.employmentStatus,
        educationLevel: members.educationLevel,
        jobTitle: members.jobTitle,
        industry: members.industry,
        businessType: members.businessType,
        skills: members.skills,
        otherStatus: members.otherStatus,
        cellId: members.primaryCellId,
        cellName: groups.name,
        phoneE164: members.phoneE164,
        whatsappE164: members.whatsappE164,
        email: members.email,
        residentialAddress: members.residentialAddress,
        digitalAddress: members.digitalAddress,
        invitedByText: members.invitedByText,
        notes: members.notes,
        source: members.source,
        joinedAt: members.joinedAt,
        photoUrl: members.photoUrl,
        userId: members.userId,
        mergedIntoId: members.mergedIntoId,
        registrationServiceId: memberRegistrations.serviceId,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .leftJoin(memberRegistrations, eq(memberRegistrations.memberId, members.id))
      .where(eq(members.id, data.id))
      .limit(1)

    if (!row) throw new Error('That member no longer exists.')
    if (row.mergedIntoId) {
      throw new Error('That record was merged into another. Open the surviving record instead.')
    }

    const ministryRows = await db
      .select({ id: groups.id, name: groups.name })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(and(eq(groupMembers.memberId, data.id), eq(groups.type, 'ministry')))
      .orderBy(asc(groups.name))

    const { mergedIntoId: _ignored, userId, ...rest } = row
    return {
      ...rest,
      hasLogin: userId !== null,
      ministries: ministryRows,
      gender: rest.gender as 'male' | 'female' | null,
      phoneE164: canSeeContacts ? rest.phoneE164 : null,
      whatsappE164: canSeeContacts ? rest.whatsappE164 : null,
      /*
       * An email address is a contact detail like the others, so it is gated
       * on the same capability. A cell leader may see it; a role that may not
       * see phone numbers may not see this either.
       */
      email: canSeeContacts ? rest.email : null,
      residentialAddress: canSeeAddress ? rest.residentialAddress : null,
      digitalAddress: canSeeAddress ? rest.digitalAddress : null,
    }
  })

/**
 * Replace a member's MINISTRY memberships with exactly `ministryIds`.
 *
 * Scoped to `type = 'ministry'` on purpose. `group_members` also carries
 * departments, age bands and anything else overlapping, and a naive
 * "delete all rows for this member, insert the new ones" would silently wipe
 * those every time somebody edited a name. Only the rows this form actually
 * governs are touched.
 *
 * Also verifies the ids really are active ministries rather than trusting the
 * client: this is a publicly POST-able endpoint, and without the check anyone
 * could file a member under a cell and corrupt attendance ownership.
 */
async function setMinistries(memberId: string, ministryIds: string[]): Promise<string[]> {
  const valid =
    ministryIds.length === 0
      ? []
      : await db
          .select({ id: groups.id })
          .from(groups)
          .where(
            and(
              inArray(groups.id, ministryIds),
              eq(groups.type, 'ministry'),
              eq(groups.isActive, true),
            ),
          )
  const validIds = valid.map((v) => v.id)

  const current = await db
    .select({ groupId: groupMembers.groupId })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groupMembers.memberId, memberId), eq(groups.type, 'ministry')))

  const currentIds = new Set(current.map((c) => c.groupId))
  const wanted = new Set(validIds)

  const toRemove = [...currentIds].filter((id) => !wanted.has(id))
  const toAdd = validIds.filter((id) => !currentIds.has(id))

  if (toRemove.length > 0) {
    await db
      .delete(groupMembers)
      .where(and(eq(groupMembers.memberId, memberId), inArray(groupMembers.groupId, toRemove)))
  }
  if (toAdd.length > 0) {
    await db
      .insert(groupMembers)
      .values(toAdd.map((groupId) => ({ groupId, memberId, role: 'member' as const })))
      .onConflictDoNothing()
  }

  return validIds
}

const updateMemberInput = z.object({
  id: z.string().uuid(),
  displayName: z.string().trim().min(2, 'A name is required.').max(120),
  gender: z.enum(['male', 'female']).nullable(),
  maritalStatus: z.enum(['single', 'married', 'divorced', 'separated', 'widowed']).nullable(),
  membershipStage: z.enum(['first_timer', 'visitor', 'regular', 'member']),
  status: z.enum(['active', 'inactive', 'relocated', 'deceased']),
  birthMonth: z.number().int().min(1).max(12).nullable(),
  birthDay: z.number().int().min(1).max(31).nullable(),
  /*
   * Optional on purpose: people decline to give a year far more readily than
   * a day, and refusing the birthday because of it would lose the part the
   * church actually uses. The bounds catch a mistyped year rather than
   * judging anybody's age — 1900 and "not in the future".
   */
  /*
   * The upper bound is checked in a `refine`, not in `.max()`.
   *
   * `.max(new Date().getUTCFullYear())` reads the clock once, when the module
   * is evaluated — and on Workers there is no clock yet at that point.
   * workerd advances time only on I/O, and module scope runs before any, so
   * `new Date()` there is the Unix epoch and the bound compiles to 1970.
   * Every birthday after it was rejected in production with "expected number
   * to be <=1970", while `pnpm dev` on Node was perfectly happy.
   *
   * A refine runs per request, which is to say after I/O, so it sees the real
   * year. Anything that bakes `Date.now()` into a module-scope constant has
   * this bug.
   */
  birthYear: z
    .number()
    .int()
    .min(1900)
    .refine((y) => y <= new Date().getUTCFullYear(), 'That year is in the future.')
    .nullable(),
  cellId: z.string().uuid().nullable(),
  registrationServiceId: z.string().uuid().nullable().optional(),
  /*
   * Plural, because ministries overlap — someone sings in the choir AND
   * ushers. A cell is singular because exactly one cell owns attendance.
   */
  ministryIds: z.array(z.string().uuid()).max(20).default([]),
  phone: z.string().trim().nullable(),
  /*
   * Nullable and allowed to be empty, like the phone: most members have no
   * email at all. Anything non-empty must look like an address, because this
   * one can become a sign-in identifier and a credential gets sent to it.
   */
  email: z.preprocess(
    /* An empty field means "no email", not "invalid email". */
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().email('That does not look like an email address.').nullable(),
  ),
  residentialAddress: z.string().trim().max(300).nullable(),
  notes: z.string().trim().max(2000).nullable(),

  /*
   * Employment and education. The follow-up fields are free text because no
   * list of trades or industries could be finished, and they are cleared
   * server-side to match the status rather than trusted from the client —
   * see `clearFollowUps` below.
   */
  employmentStatus: z.enum(EMPLOYMENT_STATUSES).nullable().default(null),
  educationLevel: z.enum(EDUCATION_LEVELS).nullable().default(null),
  jobTitle: z.string().trim().max(120).nullable().default(null),
  industry: z.string().trim().max(120).nullable().default(null),
  businessType: z.string().trim().max(200).nullable().default(null),
  skills: z.string().trim().max(500).nullable().default(null),
  otherStatus: z.string().trim().max(120).nullable().default(null),
})

/**
 * Check a birthday is one a calendar can hold.
 *
 * A day with no month is refused: it cannot be reported on, cannot be greeted,
 * and there is no way to guess which month was meant.
 *
 * A month with no day is allowed, because most of the roster is exactly that
 * — imported records that were only ever asked for a month. Refusing it would
 * make those members unsaveable for a reason that has nothing to do with the
 * edit being made. They are not greeted, and the "birthdays still to collect"
 * worklist exists to turn them into whole birthdays one person at a time.
 *
 * The year is dropped unless there is something to attach it to, and the
 * day/month pair is checked against a real calendar so 31 February cannot be
 * stored — it would be a birthday that never arrives.
 */
function normaliseBirthday(data: {
  birthDay: number | null
  birthMonth: number | null
  birthYear: number | null
}) {
  const { birthDay, birthMonth } = data
  if (birthMonth === null) {
    if (birthDay !== null) {
      throw new Error('A day of birth needs a month to go with it.')
    }
    return { birthDay: null, birthMonth: null, birthYear: null }
  }
  if (birthDay !== null) {
    /* 29 February is allowed: it is a real birthday, and the job handles it. */
    const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][birthMonth - 1] as number
    if (birthDay > daysInMonth) {
      throw new Error(`${MONTH_NAMES[birthMonth]} does not have ${birthDay} days.`)
    }
  }
  return { birthDay, birthMonth, birthYear: data.birthYear }
}

/**
 * Keep the branch fields consistent with the status, server-side.
 *
 * The form already hides what does not apply, but the form is not the only
 * caller: every server function is a publicly POST-able endpoint. Without
 * this, a request could store a job title against a student, and nothing
 * downstream would ever notice — the field simply would not be displayed, so
 * the record would be quietly wrong for as long as it existed.
 */
function clearFollowUps<
  T extends {
    employmentStatus: EmploymentStatus | null
    educationLevel: EducationLevel | null
    jobTitle: string | null
    industry: string | null
    businessType: string | null
    skills: string | null
    otherStatus: string | null
  },
>(data: T) {
  const keep = followUpFor(data.employmentStatus)
  return {
    employmentStatus: data.employmentStatus,
    educationLevel: keep.education ? data.educationLevel : null,
    jobTitle: keep.job ? data.jobTitle : null,
    industry: keep.job ? data.industry : null,
    businessType: keep.business ? data.businessType : null,
    skills: keep.skills ? data.skills : null,
    otherStatus: keep.other ? data.otherStatus : null,
  }
}

export const updateMember = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.update')])
  .validator((data: unknown) => updateMemberInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.members.findFirst({ where: eq(members.id, data.id) })
    if (!existing) throw new Error('That member no longer exists.')
    if (existing.mergedIntoId) {
      throw new Error('That record was merged into another and cannot be edited.')
    }

    /*
     * An empty phone field means "this person has no number" — 44 of the
     * imported rows genuinely had none — so it clears rather than failing.
     * Anything non-empty has to parse, because a number that cannot receive
     * an SMS is worse than a blank: it looks like we can reach them.
     */
    let phoneE164: string | null = null
    if (data.phone) {
      const parsed = parsePhone(data.phone)
      if (!parsed.ok) {
        throw new Error(
          `"${data.phone}" is not a valid phone number. For foreign numbers, include the country code (${parsed.reason}).`,
        )
      }
      phoneE164 = parsed.e164
    }

    /* Lower-cased on the way in: it has to match a login's email exactly. */
    const email = data.email?.toLowerCase() ?? null

    /*
     * A date wins over the month picker. The form already keeps them in step,
     * but it is not the only caller and the two columns disagreeing is the one
     * failure that would make a birthday list quietly wrong — the month report
     * covers all ~910 people and the date covers only those collected since.
     */
    const birthday = normaliseBirthday(data)

    if (data.cellId) {
      const cell = await db.query.groups.findFirst({ where: eq(groups.id, data.cellId) })
      if (!cell || cell.type !== 'cell') throw new Error('Pick a valid cell.')
    }

    if (data.registrationServiceId) {
      const service = await db.query.services.findFirst({
        where: eq(services.id, data.registrationServiceId),
        columns: { id: true },
      })
      if (!service) throw new Error('Pick an existing service for this registration.')
    }

    await db.transaction(async (tx) => {
      await tx
        .update(members)
        .set({
          displayName: data.displayName,
          gender: data.gender,
          maritalStatus: data.maritalStatus,
          membershipStage: data.membershipStage,
          status: data.status,
          ...birthday,
          primaryCellId: data.cellId,
          phoneE164,
          email,
          ...clearFollowUps(data),
          residentialAddress: data.residentialAddress,
          notes: data.notes,
          updatedAt: new Date(),
        })
        .where(eq(members.id, data.id))
      if (data.registrationServiceId !== undefined) {
        await tx
          .insert(memberRegistrations)
          .values({
            memberId: data.id,
            serviceId: data.registrationServiceId,
            registeredAt: existing.createdAt,
          })
          .onConflictDoUpdate({
            target: memberRegistrations.memberId,
            set: { serviceId: data.registrationServiceId },
          })
      }
    })

    const appliedMinistries = await setMinistries(data.id, data.ministryIds)

    await recordAudit({
      actorUserId: context.user.id,
      action: 'member.updated',
      entityType: 'member',
      entityId: data.id,
      before: {
        displayName: existing.displayName,
        gender: existing.gender,
        maritalStatus: existing.maritalStatus,
        membershipStage: existing.membershipStage,
        status: existing.status,
        birthMonth: existing.birthMonth,
        birthDay: existing.birthDay,
        birthYear: existing.birthYear,
        primaryCellId: existing.primaryCellId,
        phoneE164: existing.phoneE164,
        email: existing.email,
        employmentStatus: existing.employmentStatus,
        educationLevel: existing.educationLevel,
        jobTitle: existing.jobTitle,
        industry: existing.industry,
        businessType: existing.businessType,
        skills: existing.skills,
        otherStatus: existing.otherStatus,
        residentialAddress: existing.residentialAddress,
      },
      after: {
        displayName: data.displayName,
        gender: data.gender,
        maritalStatus: data.maritalStatus,
        membershipStage: data.membershipStage,
        status: data.status,
        ...birthday,
        primaryCellId: data.cellId,
        ministryIds: appliedMinistries,
        registrationServiceId: data.registrationServiceId,
        phoneE164,
        email,
        ...clearFollowUps(data),
        residentialAddress: data.residentialAddress,
      },
    })

    return { ok: true as const }
  })

const createMemberInput = updateMemberInput.omit({ id: true }).extend({
  registrationServiceId: z.string().uuid().nullable().default(null),
  markPresent: z.boolean().default(false),
})

/** Available to registrars without granting access to the attendance roster. */
export const fetchRegistrationServices = createServerFn({ method: 'GET' })
  .middleware([authedMiddleware])
  .handler(async ({ context }) => {
    if (
      !can(context.permissions, 'members.create') &&
      !can(context.permissions, 'members.update')
    ) {
      throw new ForbiddenError('members.create')
    }
    const rows = await db
      .select({
        id: services.id,
        date: services.serviceDate,
        typeName: serviceTypes.name,
        rollClosedAt: services.rollClosedAt,
        closureRequestedAt: services.closureRequestedAt,
      })
      .from(services)
      .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
      .orderBy(desc(services.serviceDate))
    return rows.map(({ rollClosedAt, closureRequestedAt, ...row }) => ({
      ...row,
      canMarkPresent:
        can(context.permissions, 'attendance.create') && !rollClosedAt && !closureRequestedAt,
    }))
  })

/**
 * Compare one member against the roster and queue anything worth reviewing.
 *
 * Only pairs involving `memberId` are considered, so registering somebody
 * never re-raises a pair between two older records that was decided long ago.
 * `onConflictDoNothing` against the unique (a, b) index means a pair already
 * merged, or already marked "different people", stays decided.
 */
async function queueDuplicatesFor(memberId: string): Promise<number> {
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
    .where(notMerged)

  const pairs = findDuplicatePairs(roster, new Set([memberId]))
  if (pairs.length === 0) return 0

  const inserted = await db
    .insert(mergeCandidates)
    .values(
      pairs.slice(0, 20).map(({ a, b, verdict }) => ({
        memberAId: a.id,
        memberBId: b.id,
        score: verdict.score.toFixed(3),
        reasons: verdict.reasons,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: mergeCandidates.id })

  return inserted.length
}

export const createMember = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.create')])
  .validator((data: unknown) => createMemberInput.parse(data))
  .handler(async ({ data, context }) => {
    let phoneE164: string | null = null
    if (data.phone) {
      const parsed = parsePhone(data.phone)
      if (!parsed.ok) {
        throw new Error(
          `"${data.phone}" is not a valid phone number. For foreign numbers, include the country code (${parsed.reason}).`,
        )
      }
      phoneE164 = parsed.e164
    }

    /*
     * Warn, don't block. Families share handsets and real duplicates exist in
     * this roster; the duplicate queue is where that gets adjudicated by a
     * human, so registration is never the place to refuse someone.
     */
    const possibleDuplicate = phoneE164
      ? await db.query.members.findFirst({
          where: and(eq(members.phoneE164, phoneE164), notMerged),
          columns: { id: true, displayName: true },
        })
      : null

    /*
     * Fall back to the Unassigned bucket so a new member is never invisible.
     * Specifically the Unassigned *region's* bucket: every region has one of
     * these now, and picking whichever row came back first would file a
     * walk-up registration under an arbitrary region.
     */
    const cellId = data.cellId ?? (await unassignedFallbackCellId())

    if (data.registrationServiceId) {
      const service = await db.query.services.findFirst({
        where: eq(services.id, data.registrationServiceId),
        columns: { id: true },
      })
      if (!service) throw new Error('Pick an existing service for this registration.')
    }

    const created = await db.transaction(async (tx) => {
      if (data.markPresent) {
        if (!can(context.permissions, 'attendance.create'))
          throw new ForbiddenError('attendance.create')
        if (!data.registrationServiceId)
          throw new Error('Choose an open service to mark this person present.')
        if (data.status === 'deceased')
          throw new Error('A deceased person cannot be marked present.')
        const [service] = await tx
          .select()
          .from(services)
          .where(eq(services.id, data.registrationServiceId))
          .for('update')
        if (!service || service.rollClosedAt || service.closureRequestedAt)
          throw new Error(
            'This service is no longer open. Clear the attendance option or choose another open service.',
          )
      }
      const [row] = await tx
        .insert(members)
        .values({
          displayName: data.displayName,
          gender: data.gender,
          maritalStatus: data.maritalStatus,
          membershipStage: data.membershipStage,
          status: data.status,
          ...normaliseBirthday(data),
          primaryCellId: cellId,
          phoneE164,
          email: data.email?.toLowerCase() ?? null,
          ...clearFollowUps(data),
          phoneRaw: data.phone ?? null,
          residentialAddress: data.residentialAddress,
          notes: data.notes,
          source: 'app',
        })
        .returning({ id: members.id })
      if (row && data.registrationServiceId) {
        // The database insert trigger creates this registration atomically.
        await tx
          .update(memberRegistrations)
          .set({ serviceId: data.registrationServiceId })
          .where(eq(memberRegistrations.memberId, row.id))
      }
      if (row && data.markPresent && data.registrationServiceId) {
        await tx.insert(attendance).values({
          serviceId: data.registrationServiceId,
          memberId: row.id,
          recordedBy: context.user.id,
          method: 'group_leader',
        })
      }
      return row
    })

    if (!created) throw new Error('Could not save that member.')

    const appliedMinistries = await setMinistries(created.id, data.ministryIds)

    /*
     * Put any look-alike into the duplicate review queue.
     *
     * Until now this only ever happened during a spreadsheet import, so
     * somebody registered twice at the desk — which is how duplicates actually
     * get made here — was never compared against anybody and never surfaced
     * for review. The registrar already saw a live warning while typing, but
     * they can have good reason to continue, and the pair still deserves a
     * second look later by someone who knows both people.
     *
     * Best-effort on purpose: a failure here must never cost somebody their
     * registration on a Sunday morning. The queue is a convenience, the member
     * record is the point, and `rescanDuplicates` will find the pair anyway.
     */
    try {
      await queueDuplicatesFor(created.id)
    } catch (error) {
      console.error('Could not queue duplicate candidates for the new member', error)
    }

    await recordAudit({
      actorUserId: context.user.id,
      action: 'member.created',
      entityType: 'member',
      entityId: created.id,
      after: {
        displayName: data.displayName,
        phoneE164,
        email: data.email?.toLowerCase() ?? null,
        primaryCellId: cellId,
        ministryIds: appliedMinistries,
        registrationServiceId: data.registrationServiceId,
        markedPresent: data.markPresent,
      },
    })

    return {
      id: created.id,
      displayName: data.displayName,
      possibleDuplicateOf: possibleDuplicate?.displayName ?? null,
    }
  })
