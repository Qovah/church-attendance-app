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
 * Cells own attendance (exactly one per member, via members.primaryCellId).
 * Everything else is overlapping segmentation only — see ARCHITECTURE.md §4.3.
 */
export const groupTypeEnum = pgEnum('group_type', [
  'cell',
  'ministry',
  'department',
  'age_band',
  'other',
])

export const groupMemberRoleEnum = pgEnum('group_member_role', ['member', 'leader', 'assistant'])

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
