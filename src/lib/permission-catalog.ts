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
 * **Scope.** There was briefly a per-role "their own cell" vs "the whole
 * church" setting. It was removed (DECISIONS.md §5) because it narrowed
 * nothing: every query returned the whole church regardless, so the roles
 * screen was promising something the server did not keep. The old
 * `member:read:group` capability it was modelled on never filtered either.
 *
 * If per-cell limiting is wanted later it should be a permission that is
 * actually enforced at each query — `members.read.own_cell` alongside
 * `members.read` — not a flag that every future query has to remember to
 * consult.
 *
 * **Anything with no code behind it.** Every id below is enforced somewhere.
 * A permission that grants nothing is worse than a missing one: it reads as a
 * promise on the roles screen.
 */

/* ------------------------------------------------------------------ */
/* Permissions                                                        */
/* ------------------------------------------------------------------ */

export const PERMISSIONS = [
  'automations.read',
  'automations.create',
  'automations.update',
  'automations.publish',
  'tasks.read',
  'tasks.create',
  'tasks.update',
  'notifications.read',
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

  /* Cell meetings --------------------------------------------------- */
  /**
   * A cell's own gathering, usually in a home. Separate from `attendance.*`
   * because it is a different event with a different scope: a service is
   * church-wide, a cell meeting is one cell's (see the comment on the
   * `cell_meetings` table).
   */
  'cell_meetings.read',
  'cell_meetings.create',
  'cell_meetings.update',
  'cell_meetings.delete',
  /**
   * Read the offering recorded at a cell meeting.
   *
   * Its own permission, split off from `cell_meetings.read` for the same
   * reason `members.read.address` is split from `members.read`: it is a
   * different kind of exposure. This is cash counted in somebody's living
   * room and attributed to a named host — a figure that will eventually be
   * disputed, and one that nobody needs in order to know who came. Redaction
   * is server-side, so a role without this never receives the number, and it
   * is dropped from exports rather than blanked in the UI.
   */
  'cell_meetings.read.offering',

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

  /* AI assistance --------------------------------------------------- */
  /**
   * Everything where an AI reads something on the church's behalf lives
   * here, under `ai.*`, rather than beside the feature it assists.
   *
   * These permissions are grouped by what they have in common, because what
   * they have in common is the thing worth deciding once: **they are the only
   * features that send this congregation's details to a third party outside
   * Ghana.** That is a cross-border transfer under the Data Protection Act,
   * and it is a different question from "may this person take attendance".
   * An administrator should be able to see every such feature on one screen
   * and switch them on deliberately, one at a time.
   *
   * They are deliberately separate ids rather than a single "AI" switch. The
   * two features carry different payloads — a sign-up sheet of strangers
   * versus a list of names checked against the existing roll — and are used
   * by different people. The secretary who imports a sign-up sheet is not
   * usually the person reading a cell leader's attendance list.
   *
   * Neither id is authority to act on what the AI proposes. The AI only ever
   * proposes; writing is still gated by the ordinary permission, checked at
   * the point of writing. `ai.attendance` in particular does NOT imply
   * `attendance.create` — see the note in PERMISSION_REQUIRES for why
   * declaring it there would turn a role rename into a grant of authority.
   */
  'ai.members_import',
  'ai.attendance',

  /* Reports --------------------------------------------------------- */
  'reports.read',
  /** Download reports or the member directory, which takes names and numbers out of the system. */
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
    key: 'automations',
    label: 'Automations',
    description: 'Build and operate workflows.',
    permissions: [
      { id: 'automations.read', label: 'View workflows' },
      { id: 'automations.create', label: 'Create workflows' },
      { id: 'automations.update', label: 'Edit and pause workflows' },
      { id: 'automations.publish', label: 'Activate workflows' },
    ],
  },
  {
    key: 'tasks',
    label: 'Follow-up tasks',
    description: 'Assigned follow-up work.',
    permissions: [
      { id: 'tasks.read', label: 'View assigned tasks' },
      { id: 'tasks.create', label: 'Create tasks' },
      { id: 'tasks.update', label: 'Update tasks' },
    ],
  },
  {
    key: 'notifications',
    label: 'Notifications',
    description: 'Your staff inbox.',
    permissions: [{ id: 'notifications.read', label: 'Read own inbox' }],
  },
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
    key: 'ai',
    label: 'AI assistance',
    description:
      'Features where an AI reads a list for you. All of them send what you paste or upload to an AI provider outside Ghana, so each is granted on purpose. No member is added and nobody is marked present until somebody has reviewed and confirmed it.',
    permissions: [
      {
        id: 'ai.members_import',
        label: 'Add members in bulk from a rough list',
        description:
          'Paste a WhatsApp list or photograph a sign-up sheet and let an AI read it. What it reads is kept as a draft you can come back to, and nobody joins the roll until you confirm the review.',
      },
      {
        id: 'ai.attendance',
        label: 'Read an attendance list',
        description:
          'Paste or photograph a list of names from a cell leader and let an AI match it against the roll. Every match is confirmed before anybody is marked present. Grant “Take attendance” as well, or the review will have nothing to save to.',
      },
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
    key: 'cell_meetings',
    label: 'Cell meetings',
    description: "A cell's own gathering in a home — who came, who hosted, and what was given.",
    permissions: [
      { id: 'cell_meetings.read', label: 'See cell meetings' },
      { id: 'cell_meetings.create', label: 'Record a meeting and mark who came' },
      {
        id: 'cell_meetings.update',
        label: 'Edit a meeting',
        description: 'Includes reopening one whose roll was finished.',
      },
      { id: 'cell_meetings.delete', label: 'Delete a meeting' },
      {
        id: 'cell_meetings.read.offering',
        label: 'See the offering figure',
        description:
          'Money, not attendance. Held separately so a leader can record who came without the church’s cash being visible to everyone who can read a roll.',
      },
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
        label: 'Export reports and members',
        description:
          'Download reports and the member directory. Includes phone numbers only when permitted. Logged.',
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
  permissions: readonly Permission[]
}[] = [
  {
    slug: 'admin',
    name: 'Administrator',
    description: 'Full access, including logins, roles and imports.',
    permissions: PERMISSIONS,
  },
  {
    slug: 'pastor',
    name: 'Pastor / Leadership',
    description: 'Reads every report and sends SMS. Cannot edit member records.',
    permissions: [
      'members.read',
      'members.read.phone',
      'members.read.address',
      'groups.read',
      /*
       * Leadership reads cell meetings including the offering: "what did the
       * cells give" is a question this role is asked, and withholding it
       * would send them back to asking each leader by phone.
       */
      'cell_meetings.read',
      'cell_meetings.read.offering',
      'cell_meetings.update',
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
      /*
       * The cell leader is the person who actually holds the meeting, so
       * recording one is the core of this role, not an extra. The offering
       * permission comes with it because they are the one who counted the
       * money — hiding their own figure back from them would be theatre.
       * They cannot edit a finished roll; that is `cell_meetings.update`.
       */
      'cell_meetings.read',
      'cell_meetings.create',
      'cell_meetings.read.offering',
      'reports.read',
    ],
  },
  {
    slug: 'secretary',
    name: 'Church Secretary',
    description: 'Keeps the membership roll and takes attendance.',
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
      /*
       * Sees that meetings happened and who came, but not the offering: the
       * secretary keeps the roll, and the money is not part of that job. It
       * is one checkbox away on the Roles screen if the church decides
       * otherwise.
       */
      'cell_meetings.read',
      'cell_meetings.create',
      'cell_meetings.update',
      'duplicates.read',
      'duplicates.resolve',
      'settings.read',
    ],
  },
]

/* ------------------------------------------------------------------ */
/* What a permission cannot work without                              */
/* ------------------------------------------------------------------ */

/**
 * Permissions each permission needs in order to actually function.
 *
 * Every screen loads something before it can show anything, and that load is
 * a server function with its own capability check. "Mark people present"
 * without `services.read` is a menu entry that opens an error page: the
 * person was given the thing they were meant to do, and nothing they need to
 * do it with.
 *
 * So these are not a hierarchy or a convenience — they are the difference
 * between a permission working and a permission looking like it works. They
 * are applied when a role is saved (see `withPrerequisites`), on the server
 * as well as in the editor, because a role saved any other way would have the
 * same hole.
 *
 * Only genuine needs belong here. Granting more than was asked for is its own
 * failure on a roster of real people, so `members.read.phone` and
 * `members.read.address` are deliberately absent from every entry: the roll
 * is legible without contact details, and about a third of it are minors.
 */
export const PERMISSION_REQUIRES: Partial<Record<Permission, Permission[]>> = {
  'automations.read': ['members.read'],
  'automations.create': ['automations.read'],
  'automations.update': ['automations.read'],
  'automations.publish': ['automations.update'],
  'tasks.create': ['tasks.read'],
  'tasks.update': ['tasks.read'],
  /* Writing anything first means seeing it. */
  'members.create': ['members.read'],
  'members.update': ['members.read'],
  'members.delete': ['members.read'],
  /*
   * Reviewing a draft means reading the roster it is compared against — the
   * whole value of the review screen is "this looks like somebody you already
   * have" — and committing it creates members.
   */
  'ai.members_import': ['members.read', 'members.create'],
  /*
   * Only the roster, deliberately — NOT `attendance.create`.
   *
   * It is tempting to declare the whole chain here, since reading a list ends
   * in marking people present. But prerequisites are expanded and persisted
   * on every save of a role (`updateRole` → `withPrerequisites`), so declaring
   * `attendance.create` would mean that merely RENAMING a role that holds
   * `ai.attendance` silently grants it the authority to mark attendance. A
   * role migrated from the old `members.import_ai` would acquire, through a
   * rename, a power nobody chose to give it.
   *
   * So the AI id carries only what it needs to read: the roster it matches
   * names against. Marking remains a separate, deliberate grant, enforced at
   * the point it matters — `ingestAttendanceList` checks `attendance.create`
   * in its handler and refuses without it. The label on the Roles screen says
   * so, so an administrator granting this alone is told what else is needed
   * rather than discovering it at the end of a review.
   */
  'ai.attendance': ['members.read'],
  /*
   * Recording a meeting means picking the cell and its members, so the cell
   * list and the roster are both load-bearing. Without them the screen opens
   * to empty pickers, which reads as a broken feature rather than a missing
   * grant. The offering permission needs only `cell_meetings.read`: it widens
   * what a reader sees, it does not let them record anything.
   */
  'cell_meetings.read': ['groups.read'],
  'cell_meetings.create': ['cell_meetings.read', 'members.read'],
  'cell_meetings.update': ['cell_meetings.read'],
  'cell_meetings.delete': ['cell_meetings.read'],
  'cell_meetings.read.offering': ['cell_meetings.read'],
  'groups.create': ['groups.read'],
  'groups.update': ['groups.read'],
  'groups.delete': ['groups.read'],
  'service_types.create': ['service_types.read'],
  'service_types.update': ['service_types.read'],
  'service_types.delete': ['service_types.read'],
  /*
   * Not `service_types.read`: opening a gathering does need to know the kinds
   * of gathering, but `fetchServices` already returns them. That permission
   * is the admin Services screen, and a cell leader opening Sunday's roll has
   * no business editing what services the church holds.
   */
  'services.create': ['services.read'],
  'services.update': ['services.read'],
  'services.delete': ['services.read'],
  'segments.create': ['segments.read'],
  'segments.update': ['segments.read'],
  'segments.delete': ['segments.read'],
  'roles.create': ['roles.read'],
  'roles.update': ['roles.read'],
  'roles.delete': ['roles.read'],
  'settings.update': ['settings.read'],
  /*
   * The attendance screen lists the gatherings to mark against and the people
   * to tick off. Without both it is an error page.
   */
  'attendance.read': ['services.read', 'members.read'],
  'attendance.create': ['attendance.read', 'services.read', 'members.read'],
  'attendance.update': ['attendance.read', 'services.read', 'members.read'],
  'attendance.delete': ['attendance.read', 'services.read', 'members.read'],
  'attendance.approve': ['attendance.read', 'services.read', 'members.read'],

  /* The duplicate queue compares two member records side by side. */
  'duplicates.read': ['members.read'],
  'duplicates.resolve': ['duplicates.read', 'members.read'],

  /* Drafting a text means choosing who it goes to. */
  'sms.create': ['sms.read', 'members.read'],
  'sms.send': ['sms.read', 'members.read'],

  /* Reports are built from attendance against the roll. */
  'reports.export': ['reports.read'],

  /*
   * The Users screen loads the roles to assign and the password-delivery
   * setting in the same breath as the list of logins.
   */
  'users.read': ['roles.read', 'settings.read'],
  'users.create': ['users.read', 'roles.read', 'settings.read', 'members.read'],
  'users.update': ['users.read', 'roles.read', 'settings.read'],
  'users.delete': ['users.read', 'roles.read', 'settings.read'],
}

/**
 * Close a set of permissions over what each one needs.
 *
 * Transitive and order-independent: asking for `users.create` pulls in
 * `users.read`, which pulls in `roles.read` and `settings.read`. Loops cannot
 * hang it — anything already added is never expanded twice.
 */
export function withPrerequisites(chosen: Iterable<Permission>): Permission[] {
  const out = new Set<Permission>()
  const queue = [...chosen]
  while (queue.length > 0) {
    const next = queue.pop() as Permission
    if (out.has(next)) continue
    out.add(next)
    for (const needed of PERMISSION_REQUIRES[next] ?? []) {
      if (!out.has(needed)) queue.push(needed)
    }
  }
  /* Catalogue order, so a saved role reads the same as the editor. */
  return PERMISSIONS.filter((p) => out.has(p))
}

/**
 * Which of these permissions are the reason this one is switched on.
 *
 * Used by the roles editor to say *what* pulled a permission in, by name.
 * "Included because something else needs it" leaves an administrator hunting
 * through ten groups for the tick that did it; naming it ends the hunt.
 *
 * Transitive, so `settings.read` is reported as required by `users.create`
 * even though only `users.read` names it directly. Empty when nothing else
 * requires it, which is how the editor tells a deliberate choice from a
 * consequence.
 */
export function requiredBy(permission: Permission, among: Iterable<Permission>): Permission[] {
  const causes: Permission[] = []
  for (const other of among) {
    if (other === permission) continue
    if (withPrerequisites([other]).includes(permission)) causes.push(other)
  }
  return causes
}

/** Whether anything else in the set is holding this permission up. */
export function isRequiredBy(permission: Permission, among: Iterable<Permission>): boolean {
  return requiredBy(permission, among).length > 0
}
