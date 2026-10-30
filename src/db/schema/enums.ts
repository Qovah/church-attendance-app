import { pgEnum } from 'drizzle-orm/pg-core'

export const genderEnum = pgEnum('gender', ['male', 'female'])

export const maritalStatusEnum = pgEnum('marital_status', [
  'single',
  'married',
  'divorced',
  'separated',
  'widowed',
])

/** Where someone is on the journey from first visit to committed member. */
export const membershipStageEnum = pgEnum('membership_stage', [
  'first_timer',
  'visitor',
  'regular',
  'member',
])

export const memberStatusEnum = pgEnum('member_status', [
  'active',
  'inactive',
  'relocated',
  'deceased',
])

export const memberSourceEnum = pgEnum('member_source', [
  'google_form',
  'spreadsheet_import',
  'app',
])

/**
 * Two types, because there are only two behaviours.
 *
 * A `cell` OWNS attendance: exactly one per member, via
 * `members.primaryCellId`, and it is whose roll marks them present. A
 * `ministry` is overlapping segmentation and owns nothing — choir, ushers,
 * media, protocol.
 *
 * An earlier version also had `department`, `age_band` and `other`. They were
 * deleted because nothing anywhere treated them differently from `ministry`:
 * five labels for two behaviours, which only invites someone to file half the
 * choir under one word and half under another. `age_band` was doubly wrong —
 * "youth" is a query over the age column (§4.5), not a list a human has to
 * remember to update as people have birthdays.
 */
export const groupTypeEnum = pgEnum('group_type', ['cell', 'ministry'])

export const groupMemberRoleEnum = pgEnum('group_member_role', ['member', 'leader', 'assistant'])

/**
 * How often a kind of gathering comes round.
 *
 * Needed because a day of the week alone silently asserts "every week". A
 * monthly thanksgiving service held on the first Sunday is a normal thing for
 * a church to have, and describing it as "Sundays" both reads as a lie and
 * makes the app suggest the wrong date to catch up on.
 *
 * `occasional` is the honest default for anything irregular — a convention, a
 * crusade, a funeral service — rather than forcing every gathering into a
 * pattern it does not have. There is deliberately no `fortnightly`: it cannot
 * be derived from a day and a week number alone, it needs an anchor date to
 * count from, and nothing in the app is worth that. Use `occasional`.
 */
export const serviceCadenceEnum = pgEnum('service_cadence', ['weekly', 'monthly', 'occasional'])

/**
 * v1 only ever writes 'present'; absence is derived (ARCHITECTURE.md §4.1).
 * 'excused' is reserved so enabling it later needs no migration.
 */
export const attendanceStatusEnum = pgEnum('attendance_status', ['present', 'excused'])

export const attendanceMethodEnum = pgEnum('attendance_method', [
  'group_leader',
  'usher',
  'self',
  'import',
  'retro',
])

export const smsCampaignStatusEnum = pgEnum('sms_campaign_status', [
  'draft',
  'queued',
  'sending',
  'completed',
  'partial',
  'failed',
])

export const smsBatchStatusEnum = pgEnum('sms_batch_status', [
  'pending',
  'sent',
  'completed',
  'partial',
  'failed',
])

export const mergeStatusEnum = pgEnum('merge_status', ['pending', 'merged', 'distinct'])
