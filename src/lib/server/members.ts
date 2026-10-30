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
import { and, asc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { groupMembers, groups, members } from '@/db/schema'
import {
  EDUCATION_LEVELS,
  EMPLOYMENT_STATUSES,
  type EducationLevel,
  type EmploymentStatus,
  followUpFor,
} from '@/lib/employment'
import { can, canAny } from '@/lib/permissions'
import { parseGhanaPhone } from '@/lib/phone'
import { recordAudit } from './audit'
import { authedMiddleware, requireCapability } from './middleware'
import { notMerged, byName } from './roster-filters'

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
  cells: { id: string; name: string; isUnassignedBucket: boolean }[]
  /** Ministries someone can be put in. Overlapping, unlike cells. */
  ministries: { id: string; name: string }[]
  /** Whether the viewer was given contact details, so the UI knows not to offer them. */
  canSeeContacts: boolean
  /** Narrower than `canSeeContacts`: home and digital addresses. */
  canSeeAddress: boolean
}

export const fetchMembers = createServerFn({ method: 'GET' })
  .middleware([authedMiddleware])
  .handler(async ({ context }): Promise<MembersPayload> => {
    const canSeeContacts = can(context.user.role, 'member:read:phone')
    const canSeeAddress = can(context.user.role, 'member:read:all')
    /* Whether you may open the list at all is a separate question from which
       FIELDS you get back; the two flags above answer the second. */
    if (
      !canAny(context.user.role, ['member:read:all', 'member:read:roster', 'member:read:group'])
    ) {
      throw new Error('You do not have permission to view the member list.')
    }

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
        })
        .from(groups)
        .where(and(eq(groups.type, 'cell'), eq(groups.isActive, true)))
        .orderBy(asc(groups.name)),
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
  .middleware([requireCapability('member:write')])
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
  /** Overlapping ministry membership, unlike the single owning cell. */
  ministries: { id: string; name: string }[]
  birthDate: string | null
  employmentStatus: string | null
  educationLevel: string | null
  jobTitle: string | null
  industry: string | null
  businessType: string | null
  skills: string | null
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
  .middleware([authedMiddleware])
  .validator((data: unknown) => memberIdInput.parse(data))
  .handler(async ({ data, context }): Promise<MemberDetail> => {
    const canSeeContacts = can(context.user.role, 'member:read:phone')
    const canSeeAddress = can(context.user.role, 'member:read:all')
    /* Whether you may open the list at all is a separate question from which
       FIELDS you get back; the two flags above answer the second. */
    if (
      !canAny(context.user.role, ['member:read:all', 'member:read:roster', 'member:read:group'])
    ) {
      throw new Error('You do not have permission to view member records.')
    }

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
        birthDate: members.birthDate,
        employmentStatus: members.employmentStatus,
        educationLevel: members.educationLevel,
        jobTitle: members.jobTitle,
        industry: members.industry,
        businessType: members.businessType,
        skills: members.skills,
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
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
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
  /*
   * ISO YYYY-MM-DD. Refused if it is in the future or absurdly old: a typo in
   * a year is the single most common way a date field goes wrong, and a
   * birthday job would then either never fire or fire for a 150-year-old.
   */
  birthDate: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a real date.')
      .refine((v) => {
        const time = Date.parse(`${v}T00:00:00Z`)
        if (Number.isNaN(time)) return false
        const year = Number(v.slice(0, 4))
        return time <= Date.now() && year >= 1900
      }, 'That date is in the future or impossibly long ago.')
      .nullable(),
  ),
  cellId: z.string().uuid().nullable(),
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
   * Employment and education. The follow-up fields are free text because the
   * form's own examples are not a list anybody could finish, and they are
   * cleared server-side to match the status rather than trusted from the
   * client — see `clearFollowUps` below.
   */
  employmentStatus: z.enum(EMPLOYMENT_STATUSES).nullable().default(null),
  educationLevel: z.enum(EDUCATION_LEVELS).nullable().default(null),
  jobTitle: z.string().trim().max(120).nullable().default(null),
  industry: z.string().trim().max(120).nullable().default(null),
  businessType: z.string().trim().max(200).nullable().default(null),
  skills: z.string().trim().max(500).nullable().default(null),
})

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
  }
}

export const updateMember = createServerFn({ method: 'POST' })
  .middleware([requireCapability('member:write')])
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
      const parsed = parseGhanaPhone(data.phone)
      if (!parsed.ok) {
        throw new Error(`"${data.phone}" is not a valid Ghana phone number (${parsed.reason}).`)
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
    const birthMonth = data.birthDate ? Number(data.birthDate.slice(5, 7)) : data.birthMonth

    if (data.cellId) {
      const cell = await db.query.groups.findFirst({ where: eq(groups.id, data.cellId) })
      if (!cell || cell.type !== 'cell') throw new Error('Pick a valid cell.')
    }

    await db
      .update(members)
      .set({
        displayName: data.displayName,
        gender: data.gender,
        maritalStatus: data.maritalStatus,
        membershipStage: data.membershipStage,
        status: data.status,
        birthMonth,
        birthDate: data.birthDate,
        primaryCellId: data.cellId,
        phoneE164,
        email,
        ...clearFollowUps(data),
        residentialAddress: data.residentialAddress,
        notes: data.notes,
        updatedAt: new Date(),
      })
      .where(eq(members.id, data.id))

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
        birthDate: existing.birthDate,
        primaryCellId: existing.primaryCellId,
        phoneE164: existing.phoneE164,
        email: existing.email,
        employmentStatus: existing.employmentStatus,
        educationLevel: existing.educationLevel,
        jobTitle: existing.jobTitle,
        industry: existing.industry,
        businessType: existing.businessType,
        skills: existing.skills,
        residentialAddress: existing.residentialAddress,
      },
      after: {
        displayName: data.displayName,
        gender: data.gender,
        maritalStatus: data.maritalStatus,
        membershipStage: data.membershipStage,
        status: data.status,
        birthMonth,
        birthDate: data.birthDate,
        primaryCellId: data.cellId,
        ministryIds: appliedMinistries,
        phoneE164,
        email,
        ...clearFollowUps(data),
        residentialAddress: data.residentialAddress,
      },
    })

    return { ok: true as const }
  })

const createMemberInput = updateMemberInput.omit({ id: true })

export const createMember = createServerFn({ method: 'POST' })
  .middleware([requireCapability('member:write')])
  .validator((data: unknown) => createMemberInput.parse(data))
  .handler(async ({ data, context }) => {
    let phoneE164: string | null = null
    if (data.phone) {
      const parsed = parseGhanaPhone(data.phone)
      if (!parsed.ok) {
        throw new Error(`"${data.phone}" is not a valid Ghana phone number (${parsed.reason}).`)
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

    // Fall back to the Unassigned bucket so a new member is never invisible.
    let cellId = data.cellId
    if (!cellId) {
      const bucket = await db.query.groups.findFirst({
        where: eq(groups.isUnassignedBucket, true),
        columns: { id: true },
      })
      cellId = bucket?.id ?? null
    }

    const [created] = await db
      .insert(members)
      .values({
        displayName: data.displayName,
        gender: data.gender,
        maritalStatus: data.maritalStatus,
        membershipStage: data.membershipStage,
        status: data.status,
        birthMonth: data.birthDate ? Number(data.birthDate.slice(5, 7)) : data.birthMonth,
        birthDate: data.birthDate,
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

    if (!created) throw new Error('Could not save that member.')

    const appliedMinistries = await setMinistries(created.id, data.ministryIds)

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
      },
    })

    return {
      id: created.id,
      displayName: data.displayName,
      possibleDuplicateOf: possibleDuplicate?.displayName ?? null,
    }
  })
