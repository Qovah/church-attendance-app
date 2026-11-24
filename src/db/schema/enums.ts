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

/**
 * `ai_import` is its own value rather than folded into `app`.
 *
 * A record a model read off a photo of a sign-up sheet and a record a
 * registrar typed in front of the person are not the same kind of fact, and
 * when one of them turns out to be wrong — a misread digit, a name the model
 * tidied — the first question is which batch it came from. Without a distinct
 * source that question has no answer in SQL.
 */
export const memberSourceEnum = pgEnum('member_source', [
  'google_form',
  'spreadsheet_import',
  'app',
  'ai_import',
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
/**
 * What somebody does with their days — the old registration form's second
 * section, which the app never captured.
 *
 * `other` is kept even though it carries no information, because the form
 * offered it and roughly nobody's life fits four boxes. It is the honest
 * answer for a pensioner, a full-time carer or somebody between things, and
 * dropping it would push those people into `unemployed`, which is both wrong
 * and the one value that triggers a skills follow-up.
 */
export const employmentStatusEnum = pgEnum('employment_status', [
  'student',
  'employed',
  'self_employed',
  'unemployed',
  'other',
])

/**
 * Highest level of education reached, in the Ghanaian system.
 *
 * Stored as the form's own ladder rather than normalised to an international
 * scale: JHS and SHS are what people will say, and a mapping to "lower
 * secondary" would make every value a translation nobody asked for. Ordered
 * low to high so a report can sort on it later without a lookup table.
 */
export const educationLevelEnum = pgEnum('education_level', [
  'primary',
  'jhs',
  'shs',
  'diploma',
  'hnd',
  'professional',
  'degree',
  'masters',
  'phd',
])

/**
 * Three kinds, because there are now three behaviours.
 *
 * A `region` CONTAINS CELLS and nothing else: no member ever points at one, it
 * never marks a roll, and its leader is accountable for whether the cells
 * under them reported. A `cell` OWNS attendance — exactly one per member, via
 * `members.primaryCellId`. A `ministry` is overlapping segmentation and owns
 * nothing.
 *
 * The hierarchy is deliberately exactly two deep: a cell's `parentId` is its
 * region, a region's `parentId` is always null, and a ministry has none. The
 * column allows deeper nesting and nothing in the app uses it — a Zone between
 * region and cell is a later decision, not a shape to half-support now.
 *
 * Declared parent-first rather than appended, because Postgres sorts an enum
 * by declaration order: `order by type` then reads region → cell → ministry,
 * which is the order the groups screen wants. Migration 0029 recreates the
 * type instead of `ALTER TYPE ... ADD VALUE` to get it, which it had to do
 * regardless — a value added by `ADD VALUE` cannot be *used* in the same
 * transaction, and that migration inserts a region.
 */
export const groupTypeEnum = pgEnum('group_type', ['region', 'cell', 'ministry'])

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

/**
 * Where an AI-read member list has got to.
 *
 * `imported` and `discarded` are both terminal, and both keep the row: what
 * somebody chose NOT to import is as much a part of the provenance as what
 * they did, and a discarded draft is the only record that a reading was
 * rejected as wrong.
 */
export const aiImportStatusEnum = pgEnum('ai_import_status', ['draft', 'imported', 'discarded'])
