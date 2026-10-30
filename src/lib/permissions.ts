/**
 * Role-based capabilities (ARCHITECTURE.md §5).
 *
 * This module is the single source of truth for "who may do what". It is pure
 * and dependency-free so it can be unit tested and imported on both client and
 * server — but note that client-side checks are for *hiding UI only*. Every
 * server function must authorise independently, because each one is a publicly
 * POST-able RPC endpoint. Route guards are UX, not security.
 */

export const CAPABILITIES = [
  /** Read full member records, including phone numbers and home addresses. */
  'member:read:all',
  /**
   * Read every member's *name* so they can be found and marked present.
   * This is what makes "anyone on staff can take attendance" possible without
   * that also meaning "anyone on staff can read everyone's home address".
   */
  'member:read:roster',
  /**
   * Read phone and WhatsApp numbers.
   *
   * Held by every role, by explicit decision: a cell leader who can see that
   * someone has missed three Sundays but cannot ring them has been handed a
   * problem and no way to act on it. Note this is NOT bundled with home
   * addresses, which stay behind `member:read:all` — a number is what you
   * need to follow somebody up, an address is what you need to turn up at
   * their door, and roughly a third of this roster are minors.
   */
  'member:read:phone',
  /** Read names and attendance for members of your own cell. No contact details. */
  'member:read:group',
  'member:write',

  /**
   * Mark any member present at any gathering, and close the roll when done.
   *
   * Deliberately NOT cell-scoped. Attendance here is taken at the door for
   * whoever walks in, and plenty of people on the roll belong to no cell at
   * all, so a cell-scoped permission would make them permanently unmarkable.
   */
  'attendance:record',
  /** Reopen or edit a roll that has already been closed. */
  'attendance:amend',
  /**
   * Approve a roll somebody has submitted for closing.
   *
   * Separate from `attendance:record` precisely so that the person who marks
   * is not usually the person who signs it off. Anyone may mark and submit;
   * closing is the moment the figures become the ones reports quote, and it
   * gets a second pair of eyes.
   */
  'attendance:approve',

  'report:read:all',
  'report:read:group',

  /** Compose a campaign without sending it. */
  'sms:draft',
  /** Actually send — this spends real SMS credits, so it is deliberately separate. */
  'sms:send',

  'segment:manage',
  'service:manage',
  'group:manage',
  'user:manage',
  'import:run',
  'audit:read',
] as const

export type Capability = (typeof CAPABILITIES)[number]

export const ROLES = ['admin', 'pastor', 'group_leader', 'secretary'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrator',
  pastor: 'Pastor / Leadership',
  group_leader: 'Cell Leader',
  secretary: 'Church Secretary',
}

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  admin: 'Full access, including user management and imports.',
  pastor: 'Reads every report and sends SMS. Cannot edit member records.',
  group_leader: 'Takes attendance and sees their own cell. Cannot see contact details.',
  secretary: 'Keeps the membership roll and takes attendance. No reports, no SMS.',
}

/**
 * Deliberate choices worth not "fixing" later without thinking:
 *
 *  - EVERY role can record attendance. Marking someone present is the one
 *    thing the whole church needs to be able to do on a Sunday morning, and a
 *    missing tick is worse than a stray one: a stray one is visible and
 *    reversible, a missing one quietly reports a member as absent. Every write
 *    is stamped with `attendance.recorded_by`, so this is accountable rather
 *    than anonymous.
 *  - `attendance:amend` is NOT universal, and that is the real guard. Anyone
 *    may mark and close; only leadership may go back and rewrite a roll that
 *    has already been closed, because that edits history rather than recording
 *    it.
 *  - EVERY role can read phone numbers (`member:read:phone`), because a leader
 *    who can see an absence but cannot ring the person has been given a
 *    problem and no way to act on it. Home addresses are a separate question
 *    and stay behind `member:read:all`: a number lets you follow someone up,
 *    an address lets you turn up at their door, and roughly a third of this
 *    roster are minors.
 *  - pastor has no member:write. Leadership reads; the secretary edits.
 *  - secretary has service:manage so the role is self-sufficient on a Sunday:
 *    create today's gathering, mark the roll, close it. Without it the person
 *    actually taking attendance would need an admin to unlock the morning.
 *  - sms:send is split from sms:draft because sending costs money.
 *  - `attendance:approve` is held by admin, pastor and secretary, NOT by
 *    group_leader. A cell leader marks and submits; somebody else signs it
 *    off. Secretary has it because on an ordinary Sunday the secretary is the
 *    person in the office, and an approval nobody present can give is an
 *    approval that gets worked around.
 */
const ROLE_CAPABILITIES: Record<Role, readonly Capability[]> = {
  admin: CAPABILITIES,

  pastor: [
    'member:read:all',
    'member:read:roster',
    'member:read:phone',
    'member:read:group',
    'attendance:record',
    'attendance:amend',
    'attendance:approve',
    'report:read:all',
    'report:read:group',
    'sms:draft',
    'sms:send',
    'segment:manage',
    'service:manage',
  ],

  group_leader: [
    'member:read:roster',
    'member:read:phone',
    'member:read:group',
    'attendance:record',
    'report:read:group',
  ],

  secretary: [
    'member:read:all',
    'member:read:roster',
    'member:read:phone',
    'member:read:group',
    'member:write',
    'attendance:record',
    'attendance:approve',
    'service:manage',
  ],
}

const CAPABILITY_SETS = {
  admin: new Set(ROLE_CAPABILITIES.admin),
  pastor: new Set(ROLE_CAPABILITIES.pastor),
  group_leader: new Set(ROLE_CAPABILITIES.group_leader),
  secretary: new Set(ROLE_CAPABILITIES.secretary),
} satisfies Record<Role, ReadonlySet<Capability>>

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
}

/** Capabilities for a role. Unknown roles get nothing — fail closed. */
export function capabilitiesFor(role: string | null | undefined): ReadonlySet<Capability> {
  return isRole(role) ? CAPABILITY_SETS[role] : new Set<Capability>()
}

export function can(role: string | null | undefined, capability: Capability): boolean {
  return capabilitiesFor(role).has(capability)
}

export function canAny(
  role: string | null | undefined,
  capabilities: readonly Capability[],
): boolean {
  const set = capabilitiesFor(role)
  return capabilities.some((c) => set.has(c))
}

/** True if the role may mark members present and close a roll. */
export function canRecordAttendance(role: string | null | undefined): boolean {
  return can(role, 'attendance:record')
}

/**
 * True if the viewer may see phone and WhatsApp numbers.
 *
 * Everything that redacts a payload should ask these helpers rather than
 * testing the role, so adding a role never accidentally leaks either one.
 */
export function canSeePhone(role: string | null | undefined): boolean {
  return can(role, 'member:read:phone')
}

/** True if the viewer may see home and digital addresses. Narrower than phone. */
export function canSeeAddress(role: string | null | undefined): boolean {
  return can(role, 'member:read:all')
}
