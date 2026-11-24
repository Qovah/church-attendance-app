import {
  Link,
  Outlet,
  createFileRoute,
  redirect,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Suspense, useSyncExternalStore } from 'react'
import { ChevronUp, CircleUserRound, KeyRound, LogOut, MoreHorizontal } from 'lucide-react'
import { Mark } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { SidebarNavigation } from '@/components/sidebar-navigation'
import { RoutePending } from '@/components/route-states'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar'
import { useAppViewport } from '@/hooks/use-app-viewport'
import { TooltipProvider } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { authClient } from '@/lib/auth-client'
import { NAV, allowedPages } from '@/lib/navigation'
import { sessionQueryOptions } from '@/lib/queries/session'

export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    /*
     * Through the query cache, not `fetchSession()` directly.
     *
     * `beforeLoad` on this layout runs on every navigation under /_app, and a
     * parent's beforeLoad must settle before any child loader starts. Calling
     * the server function straight meant each page change made two sequential
     * round trips — session, then the page's own data — and on Workers each one
     * carried its own database connection. Measured in production: 1,430ms for
     * a 1 KB session response, blocking a 2,941ms members query, for ~4.4s to
     * move between two tabs.
     *
     * `ensureQueryData` reuses cached session data. Sign-in and sign-out clear
     * it; password changes explicitly refetch it before navigating. This is
     * only a UX guard — every server function re-authorises on its own
     * (CLAUDE.md §2).
     */
    const session = await context.queryClient.ensureQueryData(sessionQueryOptions)
    if (!session.user) throw redirect({ to: '/login' })

    /*
     * An administrator-set password is a credential two people know, so the
     * app is unusable until it is replaced. Enforced once here, for every
     * screen under /_app, rather than per route — the failure mode of
     * forgetting it on one new page is an account quietly running on a shared
     * password forever.
     *
     * This is a UX guard like the one above: it stops a person navigating, not
     * a request. It is not a security boundary, and does not need to be — the
     * user is legitimately signed in either way, and every server function
     * authorises independently. What it protects is accountability: actions in
     * the audit log should be attributable to one person.
     */
    if (session.user.mustChangePassword) {
      throw redirect({ to: '/change-password' })
    }

    // UX only — every server function re-checks authorisation independently.
    const page = NAV.find(
      (item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`),
    )
    if (page && !allowedPages(session.permissions).some((item) => item.to === page.to)) {
      throw redirect({ to: '/' })
    }
    return { session }
  },
  loader: ({ context }) => ({ session: context.session }),
  component: AppLayout,
})

/**
 * What to call the page the user is currently on.
 *
 * Longest prefix wins so `/members/$memberId` resolves to Members rather than
 * to whichever shorter path happens to match first. Falls back to the app's
 * own name: this started as an attendance app, but it is becoming the
 * church's management system, so a header that always says "Attendance" is
 * wrong everywhere except one section.
 */
function usePageTitle(): string {
  const pathname = useRouterState({ select: (state) => state.location.pathname })

  const match = NAV.filter((item) => pathname.startsWith(item.to)).toSorted(
    (a, b) => b.to.length - a.to.length,
  )[0]

  return match?.label ?? 'GHLC'
}

// Preserve the established mobile tab order; new destinations remain reachable in More.
const MOBILE_NAV_ORDER = [
  '/dashboard',
  '/attendance',
  '/members',
  '/reports',
  '/groups',
  '/sms',
  '/duplicates',
  '/services',
  '/roles',
  '/users',
  '/audit',
  '/automations',
  '/tasks',
  '/notifications',
]
const SIDEBAR_STORAGE_KEY = 'ghlc.sidebar.expanded'
const SIDEBAR_CHANGE_EVENT = 'ghlc:sidebar-preference'
let sidebarFallback = true

function subscribeSidebarPreference(listener: () => void) {
  window.addEventListener('storage', listener)
  window.addEventListener(SIDEBAR_CHANGE_EVENT, listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener(SIDEBAR_CHANGE_EVENT, listener)
  }
}

function readSidebarPreference(): boolean {
  try {
    const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY)
    if (saved !== null) return saved !== 'false'
  } catch {
    /* Storage can be disabled; the current session still works. */
  }
  return sidebarFallback
}

function saveSidebarPreference(expanded: boolean) {
  sidebarFallback = expanded
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, String(expanded))
  } catch {
    /* Session-only preference. */
  }
  window.dispatchEvent(new Event(SIDEBAR_CHANGE_EVENT))
}

function AppLayout() {
  const viewportRef = useAppViewport()
  const open = useSyncExternalStore(subscribeSidebarPreference, readSidebarPreference, () => true)
  return (
    <TooltipProvider>
      <SidebarProvider
        ref={viewportRef}
        open={open}
        onOpenChange={saveSidebarPreference}
        className="app-shell isolate min-h-0 overflow-hidden"
      >
        <AppShell />
      </SidebarProvider>
    </TooltipProvider>
  )
}

function AppShell() {
  const { session } = Route.useLoaderData()
  const router = useRouter()
  const queryClient = useQueryClient()
  const pageTitle = usePageTitle()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const isWorkflowEditor = /^\/automations\/[^/]+\/?$/.test(pathname)
  /*
   * Pages that lay themselves out edge to edge instead of sitting in the
   * shell's padded, scrolling column.
   *
   * The two list-and-detail screens. Inside the normal column they could only
   * be a bordered card with a capped list height, floating in a page that
   * then scrolled separately — two scrollbars, and a great deal of empty
   * space below a list that stopped half way up the window. Given the whole
   * region they fill it: heading across the top, panes to the bottom edge,
   * scrolling inside each pane rather than on the page.
   *
   * A list rather than a regex because this will grow, and because naming the
   * routes here keeps "which pages do this" answerable in one place. The
   * route still owns its own padding, which is the point — that is what lets
   * a heading be full width and a pane reach the edge.
   */
  const isFullBleed = ['/groups', '/users'].includes(pathname.replace(/\/$/, ''))
  const ownsItsLayout = isWorkflowEditor || isFullBleed
  const { state, isMobile, openMobile, setOpenMobile } = useSidebar()
  const roleLabel = session.roles.length > 0 ? session.roles.map((r) => r.name).join(', ') : 'Staff'
  const expanded = isMobile ? openMobile : state === 'expanded'
  const mobileItems = allowedPages(session.permissions).toSorted(
    (a, b) => MOBILE_NAV_ORDER.indexOf(a.to) - MOBILE_NAV_ORDER.indexOf(b.to),
  )
  const primary = mobileItems.length > 5 ? mobileItems.slice(0, 4) : mobileItems
  const overflow = mobileItems.length > 5 ? mobileItems.slice(4) : []
  const overflowActive = overflow.some(
    (item) => pathname === item.to || pathname.startsWith(`${item.to}/`),
  )

  const signOut = async () => {
    await authClient.signOut()
    // A shared device must not retain the previous account's cached records.
    queryClient.clear()
    setOpenMobile(false)
    await router.invalidate()
    await router.navigate({ to: '/login' })
  }

  return (
    <>
      {!isMobile && (
        <Sidebar collapsible="icon">
          <SidebarHeader className="h-16 justify-center">
            <div className="flex min-w-0 items-center gap-3 px-1.5 group-data-[collapsible=icon]:px-0">
              <Mark className="size-8 shrink-0" />
              <div className="min-w-0 group-data-[collapsible=icon]:hidden">
                <p className="text-[10px] tracking-[0.2em] uppercase text-sidebar-foreground/65">
                  Glory Hope
                </p>
                <p className="truncate font-display text-lg font-light">Attendance</p>
              </div>
              <SidebarTrigger
                className="ml-auto shrink-0 lg:hidden"
                aria-label="Close navigation"
              />
            </div>
          </SidebarHeader>
          <SidebarSeparator />
          <SidebarContent className="min-h-0">
            <SidebarNavigation
              permissions={session.permissions}
              pathname={pathname}
              onNavigate={() => setOpenMobile(false)}
            />
          </SidebarContent>
          <SidebarSeparator />
          <SidebarFooter>
            <SidebarMenu>
              <SidebarMenuItem>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <SidebarMenuButton size="lg" tooltip="Account" aria-label="Account menu">
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-primary font-display text-sm font-medium text-sidebar-primary-foreground">
                        {initialsOf(session.user?.name ?? '?')}
                      </span>
                      <span className="grid min-w-0 flex-1 text-left group-data-[collapsible=icon]:hidden">
                        <span className="truncate text-sm font-medium">{session.user?.name}</span>
                        <span className="truncate text-xs text-sidebar-foreground/65">
                          {roleLabel}
                        </span>
                      </span>
                      <ChevronUp className="ml-auto group-data-[collapsible=icon]:hidden" />
                    </SidebarMenuButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    side={isMobile ? 'top' : 'right'}
                    className="w-56"
                  >
                    <DropdownMenuLabel className="font-normal">
                      <span className="block text-sm font-medium">{session.user?.name}</span>
                      <span className="block text-xs text-muted-foreground">{roleLabel}</span>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuItem asChild>
                        <Link to="/change-password" onClick={() => setOpenMobile(false)}>
                          <KeyRound />
                          Change password
                        </Link>
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => void signOut()}>
                        <LogOut />
                        Sign out
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        </Sidebar>
      )}
      <SidebarInset className="h-full min-h-0 min-w-0 overflow-hidden">
        <header className="relative z-10 flex h-12 shrink-0 items-center gap-3 border-b bg-card px-3 sm:px-4">
          <div className="hidden items-center gap-3 lg:flex">
            <SidebarTrigger
              className="size-9"
              aria-label={expanded ? 'Collapse navigation' : 'Expand navigation'}
              aria-expanded={expanded}
              title="Toggle navigation (Ctrl+B or ⌘B)"
            />
            <span className="hidden text-xs text-muted-foreground lg:inline" aria-hidden="true">
              Ctrl/⌘ B
            </span>
            <span className="h-4 border-l" aria-hidden="true" />
          </div>
          <p className="min-w-0 flex-1 truncate text-sm font-medium">{pageTitle}</p>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button className="lg:hidden" variant="ghost" size="icon" aria-label="Account">
                <CircleUserRound />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="font-normal">
                <span className="block text-sm font-medium">{session.user?.name}</span>
                <span className="block text-xs text-muted-foreground">{roleLabel}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem asChild>
                  <Link to="/change-password">
                    <KeyRound />
                    Change password
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void signOut()}>
                  <LogOut />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>
        {/* This shell owns page padding; route containers only set their width. */}
        <div
          data-app-content={
            isWorkflowEditor ? 'workflow-editor' : isFullBleed ? 'full-bleed' : 'page'
          }
          className={cn(
            'relative isolate z-0 min-h-0 min-w-0 flex-1',
            ownsItsLayout
              ? 'relative overflow-hidden p-0'
              : 'overflow-y-auto px-5 py-6 sm:px-8 lg:px-12 lg:py-10',
          )}
        >
          {/* Keep page suspension inside the shell so navigation remains usable. */}
          <Suspense fallback={<RoutePending />}>
            <Outlet />
          </Suspense>
        </div>
        <nav
          aria-label="Mobile navigation"
          className="relative z-20 isolate flex shrink-0 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] lg:hidden"
        >
          {primary.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              aria-label={item.label}
              aria-current={
                pathname === item.to || pathname.startsWith(`${item.to}/`) ? 'page' : undefined
              }
              className="flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] text-muted-foreground transition-colors data-[status=active]:font-medium data-[status=active]:text-primary"
            >
              <item.icon className="size-5" />
              <span className="max-w-full truncate">{item.short}</span>
            </Link>
          ))}
          {overflow.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="More pages"
                data-active={overflowActive}
                className="flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] text-muted-foreground data-[active=true]:font-medium data-[active=true]:text-primary"
              >
                <MoreHorizontal className="size-5" />
                <span>More</span>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="end"
                sideOffset={8}
                className="max-h-[min(65dvh,480px)] w-56 overflow-y-auto"
              >
                <DropdownMenuLabel>More pages</DropdownMenuLabel>
                <DropdownMenuGroup>
                  {overflow.map((item) => (
                    <DropdownMenuItem key={item.to} asChild>
                      <Link
                        to={item.to}
                        aria-current={
                          pathname === item.to || pathname.startsWith(`${item.to}/`)
                            ? 'page'
                            : undefined
                        }
                      >
                        <item.icon />
                        {item.label}
                      </Link>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </nav>
      </SidebarInset>
    </>
  )
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : ''
  return (first + last).toUpperCase()
}
