/**
 * The permission catalogue: every distinct thing a role can be granted.
 *
 * This replaces the four hardcoded roles (ARCHITECTURE.md §5). Roles now live
 * in the database and an administrator attaches permissions to them, so this
 * file is no longer "who may do what" — it is the *vocabulary* of what can be
 * granted, and the UI's checkbox list is generated from it.
 *
 * Pure and dependency-free, so it is safe on both client and server. As
 * before: client-side checks hide UI only. Every server function authorises
 * independently, because each one is a publicly POST-able RPC endpoint.
 *
 * ## Why `feature.action`
 *
 * One permission per feature per CRUD action, consistently named, because the
 * point of custom roles is to answer questions nobody has asked yet — "let
 * this person add members but never delete one" has to be expressible without
 * a code change. The old list could not do that: `member:write` covered add
 * and edit, and delete was not a permission at all.
 *
 * ## What is NOT in here
 *
 * **Scope.** "Their own cell" versus "the whole church" is a property of the
 * role, not of the permission (see `RoleScope`), so `members.read` means
 * different things for a cell leader and a pastor and there is exactly one
 * checkbox for it. The alternative — paired `members.read.all` and
 * `members.read.own` permissions — doubles the list and makes granting both a
 * silent misconfiguration.
 *
 * **Anything with no code behind it.** Every id below is enforced somewhere.
 * A permission that grants nothing is worse than a missing one: it reads as a
 * promise on the roles screen.
 */

/* ------------------------------------------------------------------ */
/* Scope                                                              */
/* ------------------------------------------------------------------ */

export const ROLE_SCOPES = ['all', 'own_cell'] as const
export type RoleScope = (typeof ROLE_SCOPES)[number]

export const ROLE_SCOPE_LABELS: Record<RoleScope, string> = {
  all: 'The whole church',
  own_cell: 'Only their own cell',
}

export const ROLE_SCOPE_DESCRIPTIONS: Record<RoleScope, string> = {
  all: 'Every member, every gathering, every report.',
  own_cell:
    'Only members of the cell they lead. Note attendance is never scoped — see the note on the attendance permissions.',
}

/* ------------------------------------------------------------------ */
/* Permissions                                                        */
/* ------------------------------------------------------------------ */

export const PERMISSIONS = [
  /* Members --------------------------------------------------------- */
  'members.read',
  'members.create',
  'members.update',
  'members.delete',
  /*
   * Contact details are their own permissions, not part of `members.read`.
   *
   * This is the distinction the whole data model has been built around: a
   * phone number is what you need to follow somebody up, a home address is
   * what you need to turn up at their door, and roughly a third of this
   * roster are minors. A role can see the roll, be able to ring people, and
   * still never see where anybody lives.
   */
  'members.read.phone',
  'members.read.address',

  /* Cells and ministries -------------------------------------------- */
  'groups.read',
  'groups.create',
  'groups.update',
  'groups.delete',

  /* Gatherings ------------------------------------------------------ */
  'services.read',
  'services.create',
  'services.update',
  'services.delete',

  /* The kinds of gathering the church holds ------------------------- */
  'service_types.read',
  'service_types.create',
  'service_types.update',
  'service_types.delete',

  /* Attendance ------------------------------------------------------ */
  /**
   * Mark somebody present, and submit the roll for approval.
   *
   * Deliberately NOT affected by role scope, however the role is configured.
   * Attendance is taken at the door for whoever walks in, and plenty of
   * people on the roll belong to no cell at all — a cell-scoped version of
   * this would make those people permanently unmarkable, which is the one
   * failure that silently reports a member absent.
   */
  'attendance.create',
  'attendance.read',
  /** Edit a roll that has already been closed. This rewrites history. */
  'attendance.update',
  /** Unmark somebody. Separate from amending because it removes a record. */
  'attendance.delete',
  /** Sign off a roll somebody else submitted, which is what closes it. */
  'attendance.approve',

  /* Reports --------------------------------------------------------- */
  'reports.read',
  /** Download a report as a PDF, which takes names and numbers out of the system. */
  'reports.export',

  /* SMS ------------------------------------------------------------- */
  'sms.read',
  'sms.create',
  /** Actually send. Separate from drafting because it spends real money. */
  'sms.send',

  /* Saved segments -------------------------------------------------- */
  'segments.read',
  'segments.create',
  'segments.update',
  'segments.delete',

  /* The duplicate review queue -------------------------------------- */
  'duplicates.read',
  /** Merge two records, or mark the pair as genuinely separate people. */
  'duplicates.resolve',

  /* Logins ---------------------------------------------------------- */
  'users.read',
  'users.create',
  'users.update',
  'users.delete',

  /* Roles ----------------------------------------------------------- */
  'roles.read',
  'roles.create',
  'roles.update',
  'roles.delete',

  /* Settings -------------------------------------------------------- */
  'settings.read',
  'settings.update',

  /* The audit log --------------------------------------------------- */
  'audit.read',

  /* Spreadsheet import --------------------------------------------- */
  'imports.read',
  'imports.create',
] as const

export type Permission = (typeof PERMISSIONS)[number]

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSIONS as readonly string[]).includes(value)
}

/* ------------------------------------------------------------------ */
/* How the catalogue is presented                                     */
/* ------------------------------------------------------------------ */

export type PermissionGroup = {
  key: string
  label: string
  /** What this feature is, for somebody who has not used the app much. */
  description: string
  permissions: { id: Permission; label: string; description?: string }[]
}

/**
 * The checkbox list, grouped by feature and ordered by how often a role needs
 * it rather than alphabetically — attendance and members first, because those
 * are what most roles exist to do.
 */
export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    key: 'attendance',
    label: 'Attendance',
    description: 'Marking people present on a Sunday, and closing the roll afterwards.',
    permissions: [
      { id: 'attendance.read', label: 'See attendance' },
      {
        id: 'attendance.create',
        label: 'Mark people present',
        description: 'Includes submitting the roll for approval. Never limited to their own cell.',
      },
      {
        id: 'attendance.approve',
        label: 'Approve and close a roll',
        description: 'Closing is the moment unmarked members become absences.',
      },
      {
        id: 'attendance.update',
        label: 'Edit a closed roll',
        description: 'Rewrites history. Every change is recorded in the audit log.',
      },
      { id: 'attendance.delete', label: 'Unmark people' },
    ],
  },
  {
    key: 'members',
    label: 'Members',
    description: 'The roll itself — about a thousand people, a third of them minors.',
    permissions: [
      { id: 'members.read', label: 'See members' },
      {
        id: 'members.read.phone',
        label: 'See phone numbers',
        description: 'Needed to follow anybody up.',
      },
      {
        id: 'members.read.address',
        label: 'See home addresses',
        description: 'Much more than a phone number. Grant sparingly.',
      },
      { id: 'members.create', label: 'Add members' },
      { id: 'members.update', label: 'Edit members' },
      { id: 'members.delete', label: 'Delete members' },
    ],
  },
  {
    key: 'services',
    label: 'Gatherings',
    description: 'Individual services and meetings on a date.',
    permissions: [
      { id: 'services.read', label: 'See gatherings' },
      {
        id: 'services.create',
        label: 'Open a gathering',
        description: 'Without this, somebody taking attendance needs help to start the morning.',
      },
      { id: 'services.update', label: 'Edit a gathering' },
      { id: 'services.delete', label: 'Delete a gathering' },
    ],
  },
  {
    key: 'service_types',
    label: 'Kinds of gathering',
    description:
      'First Service, Midweek, Prayer Meeting — and whether missing one counts as absence.',
    permissions: [
      { id: 'service_types.read', label: 'See kinds of gathering' },
      { id: 'service_types.create', label: 'Add a kind' },
      { id: 'service_types.update', label: 'Edit a kind' },
      { id: 'service_types.delete', label: 'Delete a kind' },
    ],
  },
  {
    key: 'groups',
    label: 'Cells and ministries',
    description: 'Who belongs where, and who leads.',
    permissions: [
      { id: 'groups.read', label: 'See cells and ministries' },
      { id: 'groups.create', label: 'Create them' },
      { id: 'groups.update', label: 'Edit them, including the leader' },
      { id: 'groups.delete', label: 'Delete them' },
    ],
  },
  {
    key: 'reports',
    label: 'Reports',
    description: 'Attendance trends, absentees, the follow-up watchlist, birthdays.',
    permissions: [
      { id: 'reports.read', label: 'See reports' },
      {
        id: 'reports.export',
        label: 'Download as PDF',
        description: 'Takes names and phone numbers out of the system. Logged.',
      },
    ],
  },
  {
    key: 'sms',
    label: 'SMS',
    description: 'Text messages to the roll. Sending costs real money.',
    permissions: [
      { id: 'sms.read', label: 'See campaigns and what they cost' },
      { id: 'sms.create', label: 'Draft a campaign' },
      {
        id: 'sms.send',
        label: 'Send',
        description: 'Spends credits and reaches real phones. Cannot be undone.',
      },
    ],
  },
  {
    key: 'segments',
    label: 'Segments',
    description: 'Saved rules for picking who a message or report covers.',
    permissions: [
      { id: 'segments.read', label: 'See segments' },
      { id: 'segments.create', label: 'Create segments' },
      { id: 'segments.update', label: 'Edit segments' },
      { id: 'segments.delete', label: 'Delete segments' },
    ],
  },
  {
    key: 'duplicates',
    label: 'Duplicates',
    description: 'The review queue for records that look like the same person.',
    permissions: [
      { id: 'duplicates.read', label: 'See suspected duplicates' },
      {
        id: 'duplicates.resolve',
        label: 'Merge or keep separate',
        description: 'A merge retires one record. Reversible only by hand.',
      },
    ],
  },
  {
    key: 'users',
    label: 'Logins',
    description: 'Who can sign in to this app at all.',
    permissions: [
      { id: 'users.read', label: 'See the list of logins' },
      {
        id: 'users.create',
        label: 'Create logins and give members access',
        description: 'A login can read member data. This is how that is handed out.',
      },
      {
        id: 'users.update',
        label: 'Change roles, reset passwords, deactivate',
        description: 'Includes assigning roles, so it can grant anything.',
      },
      { id: 'users.delete', label: 'Delete logins' },
    ],
  },
  {
    key: 'roles',
    label: 'Roles',
    description: 'This screen. What each role is allowed to do.',
    permissions: [
      { id: 'roles.read', label: 'See roles and their permissions' },
      { id: 'roles.create', label: 'Create roles' },
      {
        id: 'roles.update',
        label: 'Edit roles',
        description:
          'Can grant any permission, including this one. Effectively full control of the app.',
      },
      { id: 'roles.delete', label: 'Delete roles' },
    ],
  },
  {
    key: 'settings',
    label: 'Settings',
    description:
      'Absence thresholds, how a new password is delivered, whether birthday messages send.',
    permissions: [
      { id: 'settings.read', label: 'See settings' },
      {
        id: 'settings.update',
        label: 'Change settings',
        description: 'Includes the switch that sends birthday messages unattended.',
      },
    ],
  },
  {
    key: 'audit',
    label: 'Audit log',
    description: 'Who did what, and when.',
    permissions: [
      {
        id: 'audit.read',
        label: 'Read the audit log',
        description: 'Shows what changed, including values that were edited.',
      },
    ],
  },
  {
    key: 'imports',
    label: 'Imports',
    description: 'Loading the membership spreadsheet.',
    permissions: [
      { id: 'imports.read', label: 'See past imports' },
      { id: 'imports.create', label: 'Run an import' },
    ],
  },
]

/** Flat lookup of label by id, for rendering a permission outside its group. */
export const PERMISSION_LABELS: Record<Permission, string> = Object.fromEntries(
  PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => [p.id, p.label])),
) as Record<Permission, string>

/**
 * Every id in `PERMISSIONS` must appear in exactly one group, or the roles
 * screen would silently omit a checkbox and the permission would be
 * ungrantable through the UI while still being enforced on the server. Checked
 * at module load because it is cheap and the failure is invisible otherwise.
 */
const grouped = PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => p.id))
if (grouped.length !== PERMISSIONS.length || new Set(grouped).size !== PERMISSIONS.length) {
  const missing = PERMISSIONS.filter((p) => !grouped.includes(p))
  const extra = grouped.filter((p) => !(PERMISSIONS as readonly string[]).includes(p))
  throw new Error(
    `Permission catalogue is inconsistent. Missing from groups: ${missing.join(', ') || 'none'}. Not in PERMISSIONS: ${extra.join(', ') || 'none'}.`,
  )
}

/* ------------------------------------------------------------------ */
/* Checking                                                           */
/* ------------------------------------------------------------------ */

/**
 * A resolved set of permissions, which is what every check works against now.
 *
 * Note the shape change from the old model: checks used to take a role *name*
 * and look it up in a hardcoded table. They cannot any more — a user may hold
 * several roles and the answer lives in the database — so the resolved set
 * travels in the request context instead. That is also why `can()` cannot
 * accidentally be called with a role string: it would not type-check.
 */
export type PermissionSet = ReadonlySet<Permission>

export const NO_PERMISSIONS: PermissionSet = new Set<Permission>()

export function can(permissions: PermissionSet, permission: Permission): boolean {
  return permissions.has(permission)
}

export function canAny(permissions: PermissionSet, wanted: readonly Permission[]): boolean {
  return wanted.some((p) => permissions.has(p))
}

export function canAll(permissions: PermissionSet, wanted: readonly Permission[]): boolean {
  return wanted.every((p) => permissions.has(p))
}

/**
 * The effective scope when somebody holds several roles.
 *
 * The widest wins: a person who is both a cell leader (own cell) and a pastor
 * (whole church) sees the whole church. Taking the narrowest instead would
 * mean adding a role could silently take access away, which is the opposite of
 * what granting a role means.
 */
export function widestScope(scopes: readonly RoleScope[]): RoleScope {
  return scopes.includes('all') ? 'all' : 'own_cell'
}

/* ------------------------------------------------------------------ */
/* The roles this church started with                                 */
/* ------------------------------------------------------------------ */

/**
 * The four old hardcoded roles, expressed in the new vocabulary.
 *
 * Used once, by the migration that seeds the roles table, and by the check
 * harnesses so a test can ask for "a cell leader" without hardcoding a list.
 * After seeding these are ordinary editable rows — nothing in the app reads
 * this table at runtime, and nothing should: the database is the source of
 * truth for what a role may do, or "custom roles" would be a lie.
 *
 * Deliberate choices carried over from the old model, worth not "fixing"
 * without thinking:
 *
 *  - Every seeded role can mark attendance. A missing tick is worse than a
 *    stray one: a stray one is visible and reversible, a missing one quietly
 *    reports a member as absent. Every write is stamped with the recorder.
 *  - Every seeded role can see phone numbers. A leader who can see an absence
 *    but cannot ring the person has been handed a problem and no way to act.
 *  - Home addresses are only for roles that keep the roll.
 *  - Pastor cannot edit members. Leadership reads; the secretary edits.
 *  - Secretary can open a gathering and approve a close, so the role is
 *    self-sufficient on a Sunday morning without an administrator on hand.
 *  - Cell leader cannot approve. They mark and submit; somebody else signs off.
 */
export const SEEDED_ROLES: {
  slug: string
  name: string
  description: string
  scope: RoleScope
  permissions: readonly Permission[]
}[] = [
  {
    slug: 'admin',
    name: 'Administrator',
    description: 'Full access, including logins, roles and imports.',
    scope: 'all',
    permissions: PERMISSIONS,
  },
  {
    slug: 'pastor',
    name: 'Pastor / Leadership',
    description: 'Reads every report and sends SMS. Cannot edit member records.',
    scope: 'all',
    permissions: [
      'members.read',
      'members.read.phone',
      'members.read.address',
      'groups.read',
      'services.read',
      'services.create',
      'services.update',
      'services.delete',
      'service_types.read',
      'service_types.create',
      'service_types.update',
      'service_types.delete',
      'attendance.read',
      'attendance.create',
      'attendance.update',
      'attendance.delete',
      'attendance.approve',
      'reports.read',
      'reports.export',
      'sms.read',
      'sms.create',
      'sms.send',
      'segments.read',
      'segments.create',
      'segments.update',
      'segments.delete',
      'duplicates.read',
      'settings.read',
    ],
  },
  {
    slug: 'group_leader',
    name: 'Cell Leader',
    description: 'Takes attendance and sees their own cell.',
    scope: 'own_cell',
    permissions: [
      'members.read',
      'members.read.phone',
      'groups.read',
      'services.read',
      /*
       * Cell leaders can open a gathering. Carried over deliberately: under
       * the old model this was gated on `attendance:record`, which every role
       * held, so a leader arriving first on a Sunday could start the morning
       * without an administrator. Dropping it here would have been a silent
       * behaviour change dressed up as a migration.
       */
      'services.create',
      'attendance.read',
      'attendance.create',
      'attendance.delete',
      'reports.read',
    ],
  },
  {
    slug: 'secretary',
    name: 'Church Secretary',
    description: 'Keeps the membership roll and takes attendance.',
    scope: 'all',
    permissions: [
      'members.read',
      'members.read.phone',
      'members.read.address',
      'members.create',
      'members.update',
      'groups.read',
      'services.read',
      'services.create',
      'services.update',
      'services.delete',
      'service_types.read',
      'service_types.create',
      'service_types.update',
      'service_types.delete',
      'attendance.read',
      'attendance.create',
      'attendance.delete',
      'attendance.approve',
      'duplicates.read',
      'duplicates.resolve',
      'settings.read',
    ],
  },
]
