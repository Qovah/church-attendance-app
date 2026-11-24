/**
 * The audit vocabulary, and how to say an audit row out loud.
 *
 * Client-safe on purpose (CLAUDE.md §1): the /audit screen needs the entity
 * list for its filter and the labels for its rendering, and
 * `src/lib/server/audit.ts` reaches `@/db`. So the words live here — pure, no
 * imports beyond `permissions` — and both the writer and the viewer read them
 * from this one place. `src/lib/dates.ts` is the precedent.
 *
 * The action and entity-type unions are the point of the file. Before this,
 * every call site hand-wrote its own string, so `attendance.closed` and
 * `service_type.absence_counting_enabled` were only consistent by luck and a
 * typo was a silently unfindable row. The strings themselves are unchanged
 * from what was already being written — the check harnesses assert on several
 * of them (`scripts/check-services.ts`, `check-attendance.ts`,
 * `check-merge.ts`), and more importantly the rows already in the database
 * spell them this way.
 */

export const AUDIT_ENTITY_TYPES = [
  'member',
  'group',
  /* One cell's own gathering in a home, separate from a church `service`. */
  'cell_meeting',
  'user',
  'service',
  'event',
  'automation',
  'service_type',
  'sms_campaign',
  'saved_segment',
  'merge_candidate',
  /*
   * A PDF export is not a change to a record, so it has no entity of its own —
   * but it takes hundreds of members' names and phone numbers out of the
   * system, which under Ghana's Data Protection Act is exactly the kind of
   * processing that should be attributable to a person.
   */
  'report_export',
  /* A row of `app_settings`, keyed by its setting name rather than a uuid. */
  'setting',
  /* One run of the daily birthday job, keyed by the date it ran for. */
  'birthday_run',
  /* A role, now that roles are editable data rather than code. */
  'role',
  /* One run of the spreadsheet import, keyed by its batch. */
  'import_batch',
  /*
   * A list an AI read, before it became members. Its own entity because it
   * has a life before any member exists: it is ingested, edited, and then
   * either imported (at which point an `import_batch` takes over) or
   * discarded, and the discard is the one event with no other record.
   */
  'ai_import_draft',
] as const

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number]

export const AUDIT_ENTITY_LABELS: Record<AuditEntityType, string> = {
  member: 'Member',
  group: 'Region, cell or ministry',
  cell_meeting: 'Cell meeting',
  user: 'Login',
  service: 'Gathering',
  event: 'Event or programme',
  automation: 'Workflow',
  service_type: 'Kind of service',
  sms_campaign: 'SMS campaign',
  saved_segment: 'Segment',
  merge_candidate: 'Duplicate pair',
  report_export: 'Report export',
  setting: 'Setting',
  birthday_run: 'Birthday messages',
  role: 'Role',
  import_batch: 'Spreadsheet import',
  ai_import_draft: 'Bulk list read by AI',
}

export const AUDIT_ACTIONS = [
  'member.created',
  'member.updated',
  'member.cell_assigned',

  'duplicate.merged',
  'duplicate.kept_separate',
  'duplicate.rescanned',
  'member.deleted',

  'group.created',
  'group.updated',
  'group.archived',
  'group.restored',
  'group.deleted',
  'group.members_reassigned',

  'service.opened',
  'automation.manual_started',
  'event.created',
  'event.updated',
  'event.registration.updated',

  /*
   * Closing now has a request half and an approval half. `attendance.closed`
   * keeps its name and meaning — the roll became closed — because the check
   * harnesses and the rows already in the database spell it that way; what is
   * new is the payload, which records who submitted it and whether the
   * approver was standing there in person.
   */
  'attendance.closure_requested',
  'attendance.closure_withdrawn',
  'attendance.closure_rejected',
  'attendance.closure_approval_failed',

  'attendance.closed',
  'attendance.reopened',
  'attendance.amended.marked',
  'attendance.amended.unmarked',

  /*
   * Per-cell bookkeeping, separate from the service-wide roll above. A cell
   * leader saying "I have walked my people" is a different claim from the
   * secretary closing the whole gathering, and conflating them would make the
   * audit log unable to say which one somebody did.
   */
  'cell_roll.completed',
  'cell_roll.reopened',

  /*
   * A cell's own midweek gathering. Note what is NOT recorded: the offering
   * amount. The audit viewer has no notion of
   * `cell_meetings.read.offering`, so writing the figure here would publish
   * it to every role that can read the log and undo the split that
   * permission exists to make. That a figure was set, and by whom, is
   * recorded; the amount lives in one place.
   */
  'cell_meeting.created',
  'cell_meeting.updated',
  'cell_meeting.completed',
  'cell_meeting.reopened',
  'cell_meeting.deleted',
  'cell_meeting.visitor_added',
  'cell_meeting.visitor_removed',

  'service_type.created',
  'service_type.updated',
  'service_type.absence_counting_enabled',
  'service_type.absence_counting_disabled',
  'service_type.archived',
  'service_type.restored',
  'service_type.deleted',
  'service_type.reordered',

  'sms.campaign.drafted',
  'sms.campaign.sent',
  'sms.campaign.reconciled',

  'report.exported',

  'segment.created',
  'segment.updated',
  'segment.deleted',

  'user.created',
  'user.role_changed',
  'user.deactivated',
  'user.reactivated',
  'user.password_reset',
  'user.password_changed',

  'settings.updated',
  'birthday.greetings_sent',

  'role.created',
  'role.updated',
  'role.deleted',

  'import.ran',

  /*
   * Recorded at ingest and not only at import, because sending member
   * details to a third party is itself the act worth being able to account
   * for — it happened whether or not anybody pressed Import afterwards.
   */
  'ai_import.ingested',
  'ai_import.discarded',
  'ai_import.committed',
] as const

export type AuditAction = (typeof AUDIT_ACTIONS)[number]

/**
 * What each action is called on screen.
 *
 * Written for a church secretary, not a developer: "Roll reopened", not
 * `attendance.reopened`. The raw action string is still shown in the row's
 * disclosure, because the person asking "what exactly happened" is sometimes
 * the person who has to grep for it.
 */
export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  'member.created': 'Member added',
  'member.updated': 'Member edited',
  'member.cell_assigned': 'Members assigned to a cell',

  'report.exported': 'Report exported',

  'duplicate.merged': 'Duplicate records merged',
  'member.deleted': 'Member permanently deleted',
  'duplicate.kept_separate': 'Duplicates kept separate',
  'duplicate.rescanned': 'Roll checked for duplicates',

  'group.created': 'Group created',
  'group.updated': 'Group edited',
  'group.archived': 'Group archived',
  'group.restored': 'Group restored',
  'group.deleted': 'Group deleted',
  'group.members_reassigned': 'Cell members moved',

  'service.opened': 'Gathering opened',
  'automation.manual_started': 'Workflow started manually',
  'event.created': 'Event created',
  'event.updated': 'Event updated',
  'event.registration.updated': 'Event registration updated',
  'attendance.closure_requested': 'Sent for approval',
  'attendance.closure_withdrawn': 'Approval request withdrawn',
  'attendance.closure_rejected': 'Sent back for corrections',
  'attendance.closure_approval_failed': 'Wrong password at approval',
  'attendance.closed': 'Roll closed',
  'attendance.reopened': 'Roll reopened',
  'attendance.amended.marked': 'Closed roll: marked present',
  'attendance.amended.unmarked': 'Closed roll: unmarked',
  'cell_roll.completed': 'Cell reported',
  'cell_roll.reopened': 'Cell report withdrawn',
  'cell_meeting.created': 'Cell meeting recorded',
  'cell_meeting.updated': 'Cell meeting edited',
  'cell_meeting.completed': 'Cell meeting roll finished',
  'cell_meeting.reopened': 'Cell meeting roll reopened',
  'cell_meeting.deleted': 'Cell meeting deleted',
  'cell_meeting.visitor_added': 'Visitor named at a cell meeting',
  'cell_meeting.visitor_removed': 'Visitor removed from a cell meeting',

  'service_type.created': 'Kind of service added',
  'service_type.updated': 'Kind of service edited',
  'service_type.absence_counting_enabled': 'Absence counting turned on',
  'service_type.absence_counting_disabled': 'Absence counting turned off',
  'service_type.archived': 'Kind of service archived',
  'service_type.restored': 'Kind of service restored',
  'service_type.deleted': 'Kind of service deleted',
  'service_type.reordered': 'Services reordered',

  'sms.campaign.drafted': 'SMS campaign drafted',
  'sms.campaign.sent': 'SMS campaign sent',
  'sms.campaign.reconciled': 'SMS delivery re-checked',

  'segment.created': 'Segment saved',
  'segment.updated': 'Segment edited',
  'segment.deleted': 'Segment deleted',

  'user.created': 'Login created',
  'user.role_changed': 'Role changed',
  'user.deactivated': 'Account deactivated',
  'user.reactivated': 'Account restored',
  'user.password_reset': 'Password reset by an administrator',
  'user.password_changed': 'Password changed by its owner',

  'settings.updated': 'Setting changed',
  'birthday.greetings_sent': 'Birthday messages sent',

  'role.created': 'Role created',
  'role.updated': 'Role permissions changed',
  'role.deleted': 'Role deleted',
  'import.ran': 'Spreadsheet imported',
  'ai_import.ingested': 'List sent to AI to be read',
  'ai_import.discarded': 'AI-read list discarded',
  'ai_import.committed': 'Members added from an AI-read list',
}

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action as AuditAction] ?? action
}

export function auditEntityLabel(entityType: string): string {
  return AUDIT_ENTITY_LABELS[entityType as AuditEntityType] ?? entityType
}

/**
 * Anything that survives a round trip through a `jsonb` column.
 *
 * Spelled out rather than left as `unknown` because TanStack Start type-checks
 * a server function's return value for serialisability, and `unknown` fails
 * that check — correctly, since it could be a `Date`, a class or a function.
 * `before`/`after` really are plain JSON: they come straight back out of
 * Postgres, which has already thrown away anything that wasn't.
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

/** Narrow a `jsonb` column read, which drizzle types as `unknown`. */
export function asJsonValue(value: unknown): JsonValue | null {
  return value === undefined || value === null ? null : (value as JsonValue)
}

/** One row of the audit log, as the viewer receives it. */
export type AuditLogRow = {
  id: string
  /** ISO 8601. A `Date` would cross the wire as one too, but explicit beats lucky. */
  at: string
  action: string
  entityType: string
  entityId: string | null
  actorUserId: string | null
  /** Null when the actor's login has since been deleted — the row survives it. */
  actorName: string | null
  ipAddress: string | null
  before: JsonValue | null
  after: JsonValue | null
}

/* ------------------------------------------------------------------ */
/* Rendering a diff                                                    */
/* ------------------------------------------------------------------ */

/**
 * Field names as a human would say them.
 *
 * Anything missing falls back to a de-camelCased version of the key, which is
 * usually good enough — the entries here are the ones where it isn't.
 */
const FIELD_LABELS: Record<string, string> = {
  displayName: 'Name',
  phoneE164: 'Phone',
  phoneNumber: 'Phone',
  membershipStage: 'Stage',
  maritalStatus: 'Marital status',
  birthMonth: 'Birth month',
  birthDay: 'Day of birth',
  birthYear: 'Year of birth',
  employmentStatus: 'Employment',
  educationLevel: 'Level of education',
  jobTitle: 'Job title',
  businessType: 'Business or services',
  otherStatus: 'What they do',
  residentialAddress: 'Home address',
  primaryCellId: 'Cell',
  cellId: 'Cell',
  cellName: 'Cell',
  leaderUserId: 'Leader',
  ministryIds: 'Ministries',
  isActive: 'In use',
  banned: 'Deactivated',
  countsTowardAbsenceStreak: 'Counts toward absence',
  closedServicesReinterpreted: 'Closed gatherings affected',
  rollClosedAt: 'Roll closed at',
  presentCount: 'Present',
  rosterSize: 'Active roster',
  doorHeadcount: 'Door headcount',
  closureRequestedHeadcount: 'Door headcount submitted',
  requestedBy: 'Submitted by',
  approvedInPerson: 'Approved in person',
  identifier: 'Phone or email tried',
  note: 'Note',
  noPhone: 'No phone number',
  alreadyGreeted: 'Already greeted this year',
  overCap: 'Held back by the daily cap',
  forced: 'Sent by hand',
  dailyCap: 'Daily cap',
  sendHour: 'Sends at (Accra)',
  permissions: 'Permissions',
  scope: 'Sees',
  roles: 'Roles',
  delivery: 'Password sent by',
  deliveryFellBackBecause: 'Shown on screen because',
  serviceTypeId: 'Kind of service',
  serviceDate: 'Date',
  memberIds: 'Members',
  memberCount: 'Members',
  messageTemplate: 'Message',
  unitsUsed: 'SMS units used',
  dryRun: 'Dry run (nothing sent)',
  dayOfWeek: 'Day',
  weekOfMonth: 'Week of month',
  defaultStartTime: 'Start time',
  sessionsRevoked: 'Signed out everywhere',
  keptId: 'Record kept',
  tombstonedId: 'Record retired',
  filledFields: 'Fields filled in',
  editedFields: 'Fields set by hand',
  attendanceRowsRemoved: 'Attendance records destroyed',
  permanent: 'Permanent',
  memberAId: 'First record',
  memberBId: 'Second record',
}

/**
 * Keys that carry nothing a reader can act on, or that duplicate a sibling.
 *
 * `keep` and `drop` on a merge are entire prior member rows, kept so the merge
 * can be undone by hand — useful in the raw JSON, useless as a diff line.
 */
const OPAQUE_KEYS = new Set(['keep', 'drop', 'segment', 'excluded', 'batches', 'order'])

function fieldLabel(key: string): string {
  const known = FIELD_LABELS[key]
  if (known) return known
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.]/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

const DAY_SHORT = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** A value as a short phrase. Returns null for "there was nothing here". */
function formatValue(key: string, value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value === 'number') {
    if (key === 'dayOfWeek') return DAY_SHORT[value] ?? String(value)
    return value.toLocaleString()
  }
  if (typeof value === 'string') {
    if (value === '') return null
    /*
     * Roles used to be four known strings with nice labels. They are editable
     * rows now, so an audit row records the slug and this renders it as-is —
     * a lookup would be wrong the moment somebody renamed a role, and the
     * historical row should keep saying what it said at the time.
     */
    // A bare uuid tells a reader nothing; a short prefix at least lets them match two rows.
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value)) return `${value.slice(0, 8)}…`
    return value.length > 80 ? `${value.slice(0, 77)}…` : value
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return 'none'
    const simple = value.every((v) => typeof v === 'string' || typeof v === 'number')
    if (simple && value.length <= 4) {
      const joined = value.map((v) => formatValue('', v) ?? '—').join(', ')
      if (joined.length <= 80) return joined
    }
    return `${value.length.toLocaleString()} ${value.length === 1 ? 'item' : 'items'}`
  }
  return 'see details'
}

export type AuditChange = {
  label: string
  /** Null when the field had no value before — i.e. this is new information. */
  from: string | null
  /** Null when the field was cleared, or when the row only records a prior state. */
  to: string | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Turn a before/after pair into sentences a reader can check.
 *
 * Unchanged fields are dropped, because the rows that record a whole object
 * (`member.updated` writes ten fields either side) would otherwise bury the
 * one thing that actually moved. Fields present on only one side still appear:
 * a create has no `before`, a delete has no `after`, and both are worth
 * stating.
 */
export function describeAuditChanges(before: unknown, after: unknown): AuditChange[] {
  const b = asRecord(before)
  const a = asRecord(after)
  if (!b && !a) return []

  const keys = [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])].filter(
    (k) => !OPAQUE_KEYS.has(k),
  )

  const changes: AuditChange[] = []
  for (const key of keys) {
    const from = b ? formatValue(key, b[key]) : null
    const to = a ? formatValue(key, a[key]) : null
    if (from === to) continue
    if (from === null && to === null) continue
    changes.push({ label: fieldLabel(key), from, to })
  }
  return changes
}

/** True when there is a raw payload worth offering behind a disclosure. */
export function hasAuditDetail(entry: Pick<AuditLogRow, 'before' | 'after'>): boolean {
  return entry.before !== null || entry.after !== null
}
