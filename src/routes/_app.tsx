import {
  Link,
  Outlet,
  createFileRoute,
  redirect,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Suspense } from 'react'
import { CircleUserRound, KeyRound, LogOut, MoreHorizontal } from 'lucide-react'
import { Mark } from '@/components/brand'
import { RoutePending } from '@/components/route-states'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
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

function AppLayout() {
  const { session } = Route.useLoaderData()
  const router = useRouter()
  const queryClient = useQueryClient()

  const pageTitle = usePageTitle()

  const allowed = allowedPages(session.permissions)

  /*
   * The bottom bar divides the width between its items, so it degrades
   * silently: an administrator sees eight destinations, which on a 375px phone
   * is a 47px tap target with a label too narrow to read. Past five, the tail
   * moves into a "More" menu instead. Four fixed items plus More keeps every
   * target above the ~44px minimum, and the four kept are the ones the nav is
   * ordered by frequency for — the overflow is admin work, which nobody does
   * one-handed in a service.
   */
  const MOBILE_SLOTS = 5
  const overflows = allowed.length > MOBILE_SLOTS
  const primary = overflows ? allowed.slice(0, MOBILE_SLOTS - 1) : allowed
  const overflow = overflows ? allowed.slice(MOBILE_SLOTS - 1) : []

  const signOut = async () => {
    await authClient.signOut()
    /*
     * Empty the cache, not just the router.
     *
     * `router.invalidate()` re-runs loaders, but those loaders read through
     * React Query — and the session is cached for 60s, so the next person to
     * sign in on this device was handed the previous one's session: their
     * name in the corner, their permissions in the menu, and every page they
     * had opened still in memory. On a shared office machine that is one
     * person seeing another's roster.
     *
     * `clear()` rather than invalidating the session alone, because every
     * other cached query belongs to whoever has just left.
     */
    queryClient.clear()
    await router.invalidate()
    router.navigate({ to: '/login' })
  }

  /*
   * Roles are data now and a login may hold several, so this is a list of
   * names rather than a lookup. "Staff" when somebody holds none — which is
   * a real state, and one that grants nothing.
   */
  const roleLabel = session.roles.length > 0 ? session.roles.map((r) => r.name).join(', ') : 'Staff'

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[17rem_1fr]">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh flex-col bg-sidebar px-6 py-7 lg:flex">
        <div className="flex items-center gap-3">
          <Mark className="size-9 shrink-0" />
          <div className="min-w-0">
            <p className="text-[10px] tracking-[0.28em] text-sidebar-foreground/50 uppercase">
              Glory Hope
            </p>
            <p className="font-display text-xl leading-tight font-light text-sidebar-foreground">
              Attendance
            </p>
          </div>
        </div>

        <nav className="mt-10 flex-1 space-y-1">
          {allowed.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="group flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-sidebar-foreground/75 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[status=active]:bg-sidebar-accent data-[status=active]:text-sidebar-accent-foreground data-[status=active]:font-medium"
            >
              <item.icon className="size-[18px] shrink-0 opacity-70 group-data-[status=active]:text-sidebar-primary group-data-[status=active]:opacity-100" />
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="border-t border-sidebar-border pt-4">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-sidebar-accent">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-sidebar-primary font-display text-sm font-medium text-sidebar-primary-foreground">
                  {initialsOf(session.user?.name ?? '?')}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-sidebar-foreground">
                    {session.user?.name}
                  </span>
                  <span className="block truncate text-xs text-sidebar-foreground/55">
                    {roleLabel}
                  </span>
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuLabel className="font-normal">
                <span className="block text-sm font-medium">{session.user?.name}</span>
                <span className="block text-xs text-muted-foreground">{roleLabel}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link to="/change-password">
                  <KeyRound className="size-4" />
                  Change password
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={signOut}>
                <LogOut className="size-4" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      <div className="flex min-h-dvh flex-col">
        {/* Mobile top bar */}
        <header className="flex items-center justify-between border-b border-border bg-card px-5 py-3.5 lg:hidden">
          {/*
           * The page, not the app. `truncate` because "Cells & Ministries"
           * is wider than a narrow phone once the account button has taken
           * its corner.
           */}
          <p className="min-w-0 truncate font-display text-xl font-light">{pageTitle}</p>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Account">
                <CircleUserRound className="size-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="font-normal">
                <span className="block text-sm font-medium">{session.user?.name}</span>
                <span className="block text-xs text-muted-foreground">{roleLabel}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link to="/change-password">
                  <KeyRound className="size-4" />
                  Change password
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={signOut}>
                <LogOut className="size-4" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        {/* pb-24 leaves room for the fixed mobile nav below */}
        <main className="flex-1 px-5 pt-6 pb-24 sm:px-8 lg:px-12 lg:py-10 lg:pb-12">
          {/*
           * The Suspense boundary is load-bearing, not decoration.
           *
           * Pages use `useSuspenseQuery`, which suspends again whenever its
           * query is invalidated — not only on first load. Refreshing the user
           * list after changing a role did exactly that, and with no boundary
           * below the root, React unmounted the entire tree: header, navigation
           * and all, leaving a blank screen until the refetch landed.
           *
           * Putting it here, *inside* the layout and around the Outlet only,
           * means a page can suspend as often as it likes and the chrome around
           * it stays put. The navigation is how somebody leaves a screen that
           * is misbehaving, so it is the last thing that should disappear.
           */}
          <Suspense fallback={<RoutePending />}>
            <Outlet />
          </Suspense>
        </main>

        {/*
         * Bottom navigation on phones, not a hamburger: attendance is taken
         * standing up and one-handed, so the controls belong in thumb reach.
         */}
        <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
          {primary.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="flex flex-1 flex-col items-center gap-1 py-3 text-[11px] text-muted-foreground transition-colors data-[status=active]:text-primary data-[status=active]:font-medium"
            >
              <item.icon className="size-5" />
              {item.short}
            </Link>
          ))}

          {overflow.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger className="flex flex-1 flex-col items-center gap-1 py-3 text-[11px] text-muted-foreground transition-colors">
                <MoreHorizontal className="size-5" />
                More
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="w-48">
                {overflow.map((item) => (
                  <DropdownMenuItem key={item.to} asChild>
                    <Link to={item.to} className="flex items-center gap-2.5">
                      <item.icon className="size-4" />
                      {item.label}
                    </Link>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </nav>
      </div>
    </div>
  )
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : ''
  return (first + last).toUpperCase()
}
