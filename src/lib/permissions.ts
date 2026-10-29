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
  /** Read names and attendance for members of your own cell. No contact details. */
  'member:read:group',
  'member:write',

  /** Mark attendance for your own cell. */
  'attendance:write:group',
  /** Mark attendance for any cell. */
  'attendance:write:all',
  /** Edit a roll that has already been closed. */
  'attendance:amend',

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

export const ROLES = ['admin', 'pastor', 'group_leader', 'registrar'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrator',
  pastor: 'Pastor / Leadership',
  group_leader: 'Cell Leader',
  registrar: 'Registrar (data entry)',
}

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  admin: 'Full access, including user management and imports.',
  pastor: 'Reads every report and sends SMS. Cannot edit member records.',
  group_leader: 'Marks attendance for their own cell. Cannot see contact details.',
  registrar: 'Registers and edits members. No reports, no SMS.',
}

/**
 * Deliberate choices worth not "fixing" later without thinking:
 *
 *  - group_leader has NO member:read:all. Marking a roll needs names, not
 *    everyone's phone number and home address. This is the separation the old
 *    Google Sheet could not express, and it matters more than usual here
 *    because roughly a third of the roster are minors.
 *  - pastor has no member:write. Leadership reads; registrars edit.
 *  - sms:send is split from sms:draft because sending costs money.
 *  - only admin gets attendance:write:all, so a mis-tap by one leader cannot
 *    silently rewrite another cell's roll.
 */
const ROLE_CAPABILITIES: Record<Role, readonly Capability[]> = {
  admin: CAPABILITIES,

  pastor: [
    'member:read:all',
    'member:read:group',
    'attendance:amend',
    'report:read:all',
    'report:read:group',
    'sms:draft',
    'sms:send',
    'segment:manage',
    'service:manage',
  ],

  group_leader: ['member:read:group', 'attendance:write:group', 'report:read:group'],

  registrar: ['member:read:all', 'member:read:group', 'member:write'],
}

const CAPABILITY_SETS = {
  admin: new Set(ROLE_CAPABILITIES.admin),
  pastor: new Set(ROLE_CAPABILITIES.pastor),
  group_leader: new Set(ROLE_CAPABILITIES.group_leader),
  registrar: new Set(ROLE_CAPABILITIES.registrar),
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

/**
 * True if the role can mark attendance for *any* cell, rather than only the
 * ones it leads. Callers still have to check cell ownership for the narrow case.
 */
export function canMarkAnyCell(role: string | null | undefined): boolean {
  return can(role, 'attendance:write:all')
}
