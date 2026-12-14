import {
  BarChart3,
  House as HomeIcon,
  CalendarCog,
  CalendarDays,
  HeartHandshake,
  ShieldCheck,
  CircleUserRound,
  ClipboardCheck,
  GitMerge,
  KeyRound,
  LayoutDashboard,
  MessageSquare,
  Network,
  ScrollText,
  Users,
} from 'lucide-react'
import type { Permission } from '@/lib/permission-catalog'

export type NavItem = {
  to: string
  label: string
  short: string
  icon: typeof LayoutDashboard
  /**
   * Everything the destination needs in order to open — not the one
   * permission that names it.
   *
   * A page loads before it shows anything, and each of those loads
   * re-authorises on its own. Gating the menu on a single permission put
   * people in front of screens that then failed: "Mark people present"
   * without `services.read` is a link to an error page, and the person has
   * no way to tell that from a bug.
   *
   * Every permission here is one a loader on that route actually requires,
   * so the rule is simply: if the menu offers it, it opens.
   */
  permissions: Permission[]
}

export const NAV: NavItem[] = [
  {
    to: '/automations',
    label: 'Automations',
    short: 'Automate',
    icon: Network,
    permissions: ['automations.read'],
  },
  {
    to: '/tasks',
    label: 'Follow-up tasks',
    short: 'Tasks',
    icon: ClipboardCheck,
    permissions: ['tasks.read'],
  },
  {
    to: '/notifications',
    label: 'Notifications',
    short: 'Inbox',
    icon: MessageSquare,
    permissions: ['notifications.read'],
  },
  {
    to: '/dashboard',
    label: 'Dashboard',
    short: 'Home',
    icon: LayoutDashboard,
    permissions: ['reports.read', 'members.read'],
  },
  {
    to: '/attendance',
    label: 'Attendance',
    /* Same word as the desktop sidebar. `short` exists for the mobile bar,
       where space is tight, but a different word for the same destination
       costs more than the space it saves. */
    short: 'Attendance',
    icon: ClipboardCheck,
    permissions: ['attendance.read', 'services.read', 'members.read'],
  },
  {
    to: '/members',
    label: 'Members',
    short: 'Members',
    icon: Users,
    permissions: ['members.read'],
  },
  {
    to: '/reports',
    label: 'Reports',
    short: 'Reports',
    icon: BarChart3,
    permissions: ['reports.read', 'services.read', 'members.read'],
  },
  {
    to: '/groups',
    label: 'Cells & Ministries',
    short: 'Groups',
    icon: Network,
    permissions: ['groups.read'],
  },
  {
    to: '/cell-meetings',
    label: 'Cell meetings',
    short: 'Meetings',
    icon: HomeIcon,
    /*
     * Both, because the list screen's loader needs the cell list to offer a
     * picker and `members.read` is a prerequisite of recording one. A menu
     * item that opens an error page is worse than no menu item.
     */
    permissions: ['cell_meetings.read', 'groups.read'],
  },
  {
    to: '/sms',
    label: 'SMS',
    short: 'SMS',
    icon: MessageSquare,
    permissions: ['sms.read'],
  },
  {
    to: '/duplicates',
    label: 'Duplicates',
    short: 'Duplicates',
    icon: GitMerge,
    permissions: ['duplicates.read', 'members.read'],
  },
  {
    to: '/services',
    label: 'Services',
    short: 'Services',
    icon: CalendarCog,
    permissions: ['service_types.read'],
  },
  {
    to: '/roles',
    label: 'Roles',
    short: 'Roles',
    icon: KeyRound,
    permissions: ['roles.read'],
  },
  {
    to: '/users',
    label: 'Users',
    short: 'Users',
    icon: CircleUserRound,
    permissions: ['users.read', 'roles.read', 'settings.read'],
  },
  {
    to: '/audit',
    label: 'Activity log',
    short: 'Log',
    icon: ScrollText,
    permissions: ['audit.read'],
  },
]

/** Use the same page requirements for navigation and automatic landing. */
export function allowedPages(permissions: readonly Permission[]): NavItem[] {
  const held = new Set(permissions)
  return NAV.filter((item) => item.permissions.every((permission) => held.has(permission)))
}

/** Categories arrange the sidebar; page requirements remain the authority for access. */
export const NAV_CATEGORIES = [
  {
    id: 'overview',
    label: 'Overview',
    icon: LayoutDashboard,
    paths: ['/dashboard', '/reports', '/notifications'],
  },
  { id: 'people', label: 'People', icon: Users, paths: ['/members', '/groups', '/duplicates'] },
  {
    id: 'gatherings',
    label: 'Gatherings',
    icon: CalendarDays,
    paths: ['/attendance', '/cell-meetings', '/services'],
  },
  {
    id: 'care',
    label: 'Care & messaging',
    icon: HeartHandshake,
    paths: ['/tasks', '/sms', '/automations'],
  },
  {
    id: 'administration',
    label: 'Administration',
    icon: ShieldCheck,
    paths: ['/users', '/roles', '/audit'],
  },
]
export type NavGroup = Omit<(typeof NAV_CATEGORIES)[number], 'paths'> & { items: NavItem[] }
export function allowedNavGroups(permissions: readonly Permission[]): NavGroup[] {
  const allowed = new Map(allowedPages(permissions).map((item) => [item.to, item]))
  return NAV_CATEGORIES.map(({ paths, ...category }) => ({
    ...category,
    items: paths.flatMap((path) => {
      const item = allowed.get(path)
      return item ? [item] : []
    }),
  })).filter((category) => category.items.length > 0)
}
export function isNavPathActive(path: string, pathname: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`)
}
