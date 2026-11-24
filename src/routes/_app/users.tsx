// oxlint-disable jsx-a11y/no-autofocus -- Focusing the first field of a dialog
// the user deliberately opened is expected behaviour, and keeps "Add a person"
// to a single tap before typing.
/**
 * Who can use this — a master/detail screen.
 *
 * It used to be one card per login, each carrying the person's name, number, a
 * truncated roles box and two buttons. With ~30 logins that is ~30 stacked
 * cards and no way to answer "who are the attendance supervisors?" short of
 * reading every one of them. So: a searchable, filterable list on the left and
 * one person's whole record on the right.
 *
 * Nothing about authorisation changed here. Every mutation is the same server
 * function it was, and those are where the capability checks live (CLAUDE.md
 * §2) — a chip that looks tappable is not a permission, and the server refuses
 * the same things it refused before (notably leaving a protected role with no
 * active holder).
 */
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import {
  Check,
  ChevronLeft,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  TriangleAlert,
  UserPlus,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  DELIVERY_CHANNELS,
  DELIVERY_DESCRIPTIONS,
  DELIVERY_LABELS,
  type DeliveryChannel,
} from '@/lib/delivery'
import { formatPhoneForDisplay } from '@/lib/phone'
import { MIN_PASSWORD_LENGTH } from '@/lib/passwords'
import { MemberCombobox } from '@/components/member-combobox'
import { generateTemporaryPassword } from '@/lib/passwords'
import { rolesQueryOptions } from '@/lib/queries/roles'
import {
  deliverySettingQueryOptions,
  grantableMembersQueryOptions,
  usersQueryOptions,
} from '@/lib/queries/users'
import {
  createUser,
  grantMemberAccess,
  resetUserPassword,
  setDeliverySetting,
  setUserBanned,
  setUserRoles,
} from '@/lib/server/users'
import { sessionQueryOptions } from '@/lib/queries/session'
import { createSearcher } from '@/lib/search'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/_app/users')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.query(usersQueryOptions),
      context.queryClient.query(rolesQueryOptions),
      context.queryClient.query(deliverySettingQueryOptions),
    ]),
  component: UsersPage,
})

type UserRow = {
  id: string
  name: string
  email: string
  phoneNumber: string | null
  phoneNumberVerified: boolean
  mustChangePassword: boolean
  banned: boolean
  createdAt: Date
  roles: { id: string; name: string }[]
}

type RoleRow = { id: string; name: string; description: string | null }

/**
 * The placeholder domain used for phone-only accounts.
 *
 * Duplicated from `src/lib/auth.ts` rather than imported, deliberately: that
 * module must never reach a client chunk (CLAUDE.md §1) and `check:client`
 * asserts it. A string literal is the price of keeping the rule.
 */
const SYNTHETIC_EMAIL_DOMAIN = '@ghlc.invalid'

const isPlaceholderEmail = (email: string) => email.endsWith(SYNTHETIC_EMAIL_DOMAIN)

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : ''
  return (first + last).toUpperCase()
}

/*
 * Avatar tints come from the existing chart tokens, at 15% over the card, so
 * the same text colour is legible in both themes. `--chart-3` is left out: it
 * is near-black in light mode and near-white in dark, which is the one pair
 * that cannot share a foreground.
 */
const AVATAR_TINTS = ['bg-chart-1/15', 'bg-chart-2/15', 'bg-chart-4/15', 'bg-chart-5/15'] as const

function tintFor(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) % 997
  return AVATAR_TINTS[hash % AVATAR_TINTS.length] as string
}

function formatDate(value: Date | string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Unknown'
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * Size a pane against the **visual** viewport, not the window.
 *
 * `100dvh` does not shrink when the on-screen keyboard opens on iOS Safari —
 * the layout viewport is unchanged and only `visualViewport` knows. Without
 * this, tapping the search box on a phone put the keyboard over the list and
 * left the search field floating above nothing, which is the one thing the
 * screen is for.
 *
 * Writes the measured height to a custom property on the element, so only the
 * `max-lg:` height rule consumes it and desktop keeps a plain `h-full`. The
 * reading is "from my top edge down to whichever is higher, the bottom of the
 * visible viewport or the bottom of the scroll container I live in" — the app
 * shell already clips itself to the visual viewport, so both bounds matter.
 *
 * `window.visualViewport` is undefined during SSR and on older browsers; the
 * effect only runs in the browser and falls back to `innerHeight`, and the CSS
 * carries its own `100%` fallback for when the property was never written.
 */
function useVisibleHeight(ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const node = ref.current
    if (!node) return

    let frame = 0
    let settleTimer: ReturnType<typeof setTimeout> | undefined

    const apply = () => {
      frame = 0
      const viewport = window.visualViewport
      /* Pinch-zoom makes every reading meaningless; leave the last one alone. */
      if (viewport && Math.abs(viewport.scale - 1) > 0.01) return

      const top = node.getBoundingClientRect().top
      const visibleBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight
      const scroller = node.parentElement
      const bottom = scroller
        ? Math.min(visibleBottom, scroller.getBoundingClientRect().bottom)
        : visibleBottom

      const available = Math.floor(bottom - top)
      if (!Number.isFinite(available) || available <= 0) {
        node.style.removeProperty('--users-visible-h')
        return
      }
      node.style.setProperty('--users-visible-h', `${available}px`)
    }

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply)
    }
    /* Some browsers finish dismissing the keyboard after focusout fires. */
    const settle = () => {
      schedule()
      clearTimeout(settleTimer)
      settleTimer = setTimeout(schedule, 350)
    }

    schedule()
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    window.addEventListener('orientationchange', settle)
    document.addEventListener('focusin', settle)
    document.addEventListener('focusout', settle)

    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(settleTimer)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('orientationchange', settle)
      document.removeEventListener('focusin', settle)
      document.removeEventListener('focusout', settle)
      node.style.removeProperty('--users-visible-h')
    }
  }, [ref])
}

/** `all`, `temp`, `banned`, or `role:<id>`. Single-select; `all` is the default. */
type Filter = 'all' | 'temp' | 'banned' | `role:${string}`

function UsersPage() {
  const { data: users } = useSuspenseQuery(usersQueryOptions)
  const { data: roles } = useSuspenseQuery(rolesQueryOptions)
  const { data: session } = useSuspenseQuery(sessionQueryOptions)
  const queryClient = useQueryClient()

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /*
   * One pane at a time below `lg`. Same approach as the import review in
   * `src/components/add-members-dialog.tsx`: a single piece of state, ignored
   * entirely at desktop widths, rather than a second route or a sheet.
   */
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')
  const [searchFocused, setSearchFocused] = useState(false)

  const shellRef = useRef<HTMLDivElement>(null)
  useVisibleHeight(shellRef)

  /*
   * While somebody is typing, a phone shows the search box and the results and
   * nothing else. Everything above the field — the page heading, the buttons,
   * the filter chips — folds away, which is what buys the list enough room to
   * stay readable with the keyboard up.
   */
  const searching = searchFocused || query.trim() !== ''

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['users'] })
  }

  const roleMutation = useMutation({
    mutationFn: (input: { userId: string; roleIds: string[] }) => setUserRoles({ data: input }),
    onSuccess: async () => {
      toast.success('Role updated')
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const banMutation = useMutation({
    mutationFn: (input: { userId: string; banned: boolean }) => setUserBanned({ data: input }),
    onSuccess: async (_r, input) => {
      toast.success(input.banned ? 'Account deactivated' : 'Account restored', {
        description: input.banned ? 'They have been signed out everywhere.' : undefined,
      })
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  /*
   * Name, number and role name, through the shared ranked matcher — the same
   * one the member pickers use, so "ama 024" and a misspelled surname behave
   * here the way they behave everywhere else. Role names go in `extra`, which
   * is weighted below the name: searching "attendance" should find the officers
   * without burying somebody actually called that.
   */
  const searcher = useMemo(
    () =>
      createSearcher(users as UserRow[], (u) => ({
        name: u.name,
        extra: u.roles.map((r) => r.name).join(' '),
        phoneDisplay: formatPhoneForDisplay(u.phoneNumber),
      })),
    [users],
  )

  /* Only roles somebody actually holds get a chip; the rest are noise here. */
  const heldRoles = useMemo(() => {
    const counts = new Map<string, number>()
    for (const u of users as UserRow[]) {
      for (const r of u.roles) counts.set(r.id, (counts.get(r.id) ?? 0) + 1)
    }
    return (roles as RoleRow[]).filter((r) => (counts.get(r.id) ?? 0) > 0)
  }, [roles, users])

  const visible = useMemo(() => {
    const found = searcher(query) as UserRow[]
    if (filter === 'all') return found
    if (filter === 'temp') return found.filter((u) => u.mustChangePassword && !u.banned)
    if (filter === 'banned') return found.filter((u) => u.banned)
    const roleId = filter.slice('role:'.length)
    return found.filter((u) => u.roles.some((r) => r.id === roleId))
  }, [searcher, query, filter])

  const selected = (users as UserRow[]).find((u) => u.id === selectedId) ?? null

  function select(id: string) {
    setSelectedId(id)
    setMobilePane('detail')
  }

  return (
    /*
     * This page owns its own layout: the shell hands it the content region
     * unpadded (`isFullBleed` in `src/routes/_app.tsx`). Edge to edge at
     * every width, with the heading across the top and the panes filling
     * everything below it — scrolling inside each pane, never on the page.
     */
    <div
      ref={shellRef}
      className="flex h-full min-h-0 flex-col max-lg:h-[var(--users-visible-h,100%)]"
    >
      <header
        className={cn(
          'shrink-0 border-b border-border px-5 py-4 sm:px-7 sm:py-5',
          searching && 'max-lg:hidden',
        )}
      >
        {/* Stacked on a phone; see the note on the same header in groups.tsx. */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            {/* The top bar already names the page on a phone. */}
            <p className="hidden text-[11px] tracking-[0.24em] text-muted-foreground uppercase lg:block">
              Access
            </p>
            <h1 className="hidden font-display text-2xl font-light tracking-tight lg:mt-1 lg:block">
              Who can use this
            </h1>
            <p className="max-w-[78ch] text-sm leading-relaxed text-muted-foreground lg:mt-1.5">
              People sign in with their phone number or email and a password. You set the first one
              and they must replace it immediately. Nobody can create their own account.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
            {/*
             * What each role can do is editable data, so this is a link to
             * where it is edited rather than a copy that would go stale.
             */}
            <Button asChild variant="outline" className="h-11">
              <Link to="/roles">
                <ShieldCheck className="size-4" />
                Roles
              </Link>
            </Button>
            <DeliverySettingDialog />
            <NewUserDialog onCreated={refresh} roles={roles} />
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* ---------------------------------------------------------- list */}
        <div
          className={cn(
            'min-h-0 min-w-0 flex-1 flex-col bg-muted/20 lg:flex lg:w-[21rem] lg:flex-none lg:border-r lg:border-border',
            mobilePane === 'detail' ? 'hidden lg:flex' : 'flex',
          )}
        >
          {/* The only pinned thing on a phone, by design. */}
          <div className="shrink-0 border-b border-border px-2 py-2 sm:px-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                aria-label="Search people"
                autoComplete="off"
                className="h-10 pr-9 pl-9"
                placeholder="Name, number or role…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  className="absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-accent/10"
                  onClick={() => setQuery('')}
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </div>
            {/*
             * The chips are hidden while typing, so the filter still in force
             * has to say so somewhere — otherwise a search looks like it found
             * nobody when it was the chip that excluded them.
             */}
            {searching && filter !== 'all' ? (
              <button
                type="button"
                className="mt-2 inline-flex items-center gap-1 rounded-full border border-primary bg-primary/10 px-2.5 py-1 text-xs font-medium lg:hidden"
                onClick={() => setFilter('all')}
              >
                {filterLabel(filter, heldRoles)}
                <X className="size-3" />
              </button>
            ) : null}
          </div>

          <div
            className={cn(
              'shrink-0 overflow-x-auto border-b border-border px-2 py-1.5 [scrollbar-width:none] sm:px-3 [&::-webkit-scrollbar]:hidden',
              searching && 'max-lg:hidden',
            )}
          >
            <div className="flex w-max gap-1.5">
              <FilterChip active={filter === 'all'} onClick={() => setFilter('all')}>
                Everyone
              </FilterChip>
              <FilterChip active={filter === 'temp'} onClick={() => setFilter('temp')}>
                Temporary password
              </FilterChip>
              <FilterChip active={filter === 'banned'} onClick={() => setFilter('banned')}>
                Deactivated
              </FilterChip>
              {heldRoles.map((r) => (
                <FilterChip
                  key={r.id}
                  active={filter === `role:${r.id}`}
                  onClick={() => setFilter(`role:${r.id}`)}
                >
                  {r.name}
                </FilterChip>
              ))}
            </div>
          </div>

          {/*
           * `min-h-0` is what makes this the part that scrolls. Without it a
           * flex child refuses to shrink below its content and the whole pane
           * grows instead, pushing the list under the keyboard.
           */}
          <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
            {visible.length === 0 ? (
              <li className="px-5 py-10 text-center text-sm text-muted-foreground">
                {query.trim() ? `Nobody matches “${query.trim()}”.` : 'Nobody here yet.'}
              </li>
            ) : (
              visible.map((u) => (
                <li key={u.id}>
                  <UserListRow
                    user={u}
                    isSelf={u.id === session.user?.id}
                    isSelected={u.id === selectedId}
                    onSelect={() => select(u.id)}
                  />
                </li>
              ))
            )}
          </ul>
        </div>

        {/* -------------------------------------------------------- detail */}
        <div
          className={cn(
            'min-h-0 min-w-0 flex-1 overflow-y-auto bg-background lg:block',
            mobilePane === 'list' ? 'hidden lg:block' : 'block',
          )}
        >
          {selected ? (
            <UserDetail
              user={selected}
              roles={roles}
              isSelf={selected.id === session.user?.id}
              rolePending={roleMutation.isPending}
              banPending={banMutation.isPending}
              onRoles={(roleIds) => roleMutation.mutate({ userId: selected.id, roleIds })}
              onBan={(banned) => banMutation.mutate({ userId: selected.id, banned })}
              onBack={() => setMobilePane('list')}
              onRefresh={refresh}
            />
          ) : (
            <div className="hidden h-full flex-col items-center justify-center gap-2 px-6 text-center lg:flex">
              <p className="font-display text-xl font-light">Pick somebody</p>
              <p className="max-w-xs text-sm text-muted-foreground">
                {users.length} {users.length === 1 ? 'login' : 'logins'} exist. Choose one to see
                its roles and change them.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function filterLabel(filter: Filter, heldRoles: RoleRow[]): string {
  if (filter === 'temp') return 'Temporary password'
  if (filter === 'banned') return 'Deactivated'
  if (filter === 'all') return 'Everyone'
  const id = filter.slice('role:'.length)
  return heldRoles.find((r) => r.id === id)?.name ?? 'Role'
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'h-8 shrink-0 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors',
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border text-muted-foreground hover:bg-accent/10',
      )}
    >
      {children}
    </button>
  )
}

/**
 * One person in the list.
 *
 * Two lines and no controls. The old card carried both buttons and the role
 * box, which is what made the list unreadable; the row's whole job now is to
 * be scanned, and everything you can *do* lives in the detail pane.
 */
function UserListRow({
  user,
  isSelf,
  isSelected,
  onSelect,
}: {
  user: UserRow
  isSelf: boolean
  isSelected: boolean
  onSelect: () => void
}) {
  const phone = formatPhoneForDisplay(user.phoneNumber)
  const roleCount = user.roles.length
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={isSelected ? 'true' : undefined}
      className={cn(
        /*
         * 44px tall, which is both the minimum comfortable tap target and the
         * most a row may cost: with the keyboard up a phone has roughly 230px
         * of list left, and five rows have to fit in it.
         */
        'flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left transition-colors',
        isSelected ? 'bg-primary/8' : 'hover:bg-accent/8',
        user.banned && 'opacity-60',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'grid size-8 shrink-0 place-items-center rounded-full font-display text-[11px] font-medium',
          tintFor(user.id),
        )}
      >
        {initialsOf(user.name)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm leading-4 font-medium">{user.name}</span>
          {isSelf ? (
            <Badge variant="secondary" className="shrink-0 text-[10px]">
              you
            </Badge>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate text-[11px] leading-[14px] text-muted-foreground tabular-nums">
          {phone || 'No phone number'} · {roleCount} {roleCount === 1 ? 'role' : 'roles'}
        </span>
      </span>
      {/*
       * Driven by `mustChangePassword`, not `phoneNumberVerified`: the number
       * is vouched for at creation now, so that flag no longer tells you
       * anything about whether they have been in. This one says something
       * actionable — the password you read out is still live, and still known
       * to whoever set it.
       */}
      {user.banned ? (
        <Badge variant="outline" className="shrink-0 text-[10px]">
          Off
        </Badge>
      ) : user.mustChangePassword ? (
        <Badge variant="outline" className="shrink-0 border-primary/40 text-[10px] text-primary">
          Temp
        </Badge>
      ) : null}
    </button>
  )
}

/**
 * One login, in full.
 *
 * The roles are chips you tap, which is the one real change of interaction on
 * this screen: the whole set is still sent on every toggle, so two
 * administrators editing at once cannot interleave into a third state, and the
 * server still refuses to leave a protected role without an active holder.
 * There is deliberately no client-side guard against removing your own roles —
 * that is DECISIONS.md §5, and it was not a guard before either.
 */
function UserDetail({
  user,
  roles,
  isSelf,
  rolePending,
  banPending,
  onRoles,
  onBan,
  onBack,
  onRefresh,
}: {
  user: UserRow
  roles: RoleRow[]
  isSelf: boolean
  rolePending: boolean
  banPending: boolean
  onRoles: (roleIds: string[]) => void
  onBan: (banned: boolean) => void
  onBack: () => void
  onRefresh: () => Promise<void>
}) {
  const held = user.roles.map((r) => r.id)
  const phone = formatPhoneForDisplay(user.phoneNumber)
  const realEmail = isPlaceholderEmail(user.email) ? null : user.email

  return (
    <div className="px-4 py-4 sm:px-6 sm:py-6">
      <Button variant="ghost" size="sm" className="mb-2 -ml-2 lg:hidden" onClick={onBack}>
        <ChevronLeft className="size-4" />
        Everyone
      </Button>

      <div className="flex items-start gap-3 sm:gap-4">
        <span
          aria-hidden
          className={cn(
            'grid size-12 shrink-0 place-items-center rounded-full font-display text-base font-medium sm:size-14 sm:text-lg',
            tintFor(user.id),
          )}
        >
          {initialsOf(user.name)}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-2xl leading-tight font-light break-words">
            {user.name}
            {isSelf ? (
              <Badge variant="secondary" className="ml-2 align-middle text-[10px]">
                you
              </Badge>
            ) : null}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground tabular-nums">
            {phone || realEmail || 'No way to sign in'}
          </p>
          {/*
           * `fetchUsers` does not return a last-sign-in time, so this says the
           * one thing that is actually known. Claiming "last seen" from
           * `createdAt` would be a confident wrong answer.
           */}
          <p className="mt-0.5 text-xs text-muted-foreground">Added {formatDate(user.createdAt)}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {user.banned ? (
              <Badge variant="outline">Deactivated</Badge>
            ) : (
              <Badge variant="secondary">Active</Badge>
            )}
            {user.mustChangePassword && !user.banned ? (
              <Badge variant="outline" className="border-primary/40 text-primary">
                Temporary password
              </Badge>
            ) : null}
          </div>
        </div>
      </div>

      {user.mustChangePassword && !user.banned ? (
        <div className="mt-5 flex items-start gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-primary" />
          <p className="text-sm leading-relaxed">
            The password somebody read out to {user.name.split(/\s+/)[0]} still works. It stops the
            moment they sign in and choose their own — until then, whoever set it knows a live
            credential.
          </p>
        </div>
      ) : null}

      <section className="mt-6">
        <h3 className="text-sm font-medium">Roles</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Tap to give or take away. Permissions from every role they hold are combined; without at
          least one, the account can sign in and do nothing.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {roles.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No roles exist yet. Create one on the <Link to="/roles">Roles</Link> screen.
            </p>
          ) : (
            roles.map((r) => {
              const on = held.includes(r.id)
              return (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={on}
                  disabled={rolePending}
                  title={r.description ?? undefined}
                  onClick={() => onRoles(on ? held.filter((id) => id !== r.id) : [...held, r.id])}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors disabled:opacity-60',
                    on
                      ? 'border-primary bg-primary/10 font-medium'
                      : 'border-border text-muted-foreground hover:bg-accent/10',
                  )}
                >
                  {on ? (
                    <Check className="size-3.5 shrink-0 text-primary" />
                  ) : (
                    <Plus className="size-3.5 shrink-0" />
                  )}
                  {r.name}
                </button>
              )
            })
          )}
        </div>
      </section>

      <section className="mt-7">
        <h3 className="text-sm font-medium">Account</h3>
        <dl className="mt-3 divide-y divide-border rounded-xl border border-border text-sm">
          <Field label="Signs in with">
            {phone ? (
              <span className="tabular-nums">{phone}</span>
            ) : realEmail ? (
              realEmail
            ) : (
              <span className="text-muted-foreground">Nothing — they cannot sign in</span>
            )}
          </Field>
          <Field label="Email">
            {realEmail ?? (
              <span className="text-muted-foreground">
                None. The account holds a placeholder address only.
              </span>
            )}
          </Field>
          <Field label="Added">{formatDate(user.createdAt)}</Field>
        </dl>
      </section>

      <section className="mt-7 flex flex-wrap gap-2 border-t border-border pt-5">
        <ResetPasswordDialog userId={user.id} name={user.name} onDone={onRefresh} />
        <Button
          variant="outline"
          disabled={isSelf || banPending}
          onClick={() => onBan(!user.banned)}
        >
          {user.banned ? 'Restore' : 'Deactivate'}
        </Button>
      </section>
      {isSelf ? (
        <p className="mt-2 text-xs text-muted-foreground">
          You cannot deactivate your own account.
        </p>
      ) : null}
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

/**
 * The default channel for a new account's first password.
 *
 * It lives on this screen, rather than a settings page of its own: this is the
 * only place in the app that issues a credential, and a setting a page away
 * from the thing it governs is a setting nobody finds. It moved into a dialog
 * when the screen became master/detail — there is no page bottom to put it at
 * any more — but it is the same mutation, and changing it is still audited.
 *
 * Each option says whether its channel is actually configured. A default of
 * "email" while email is unconfigured is not an error — every grant simply
 * falls back to showing the password on screen — but it has to be visible,
 * otherwise it reads as a silent failure.
 */
function DeliverySettingDialog() {
  const { data } = useSuspenseQuery(deliverySettingQueryOptions)
  const queryClient = useQueryClient()

  const save = useMutation({
    mutationFn: (channel: DeliveryChannel) => setDeliverySetting({ data: { channel } }),
    onSuccess: async (result) => {
      toast.success(
        `New passwords will be sent by ${DELIVERY_LABELS[result.channel].toLowerCase()}`,
      )
      await queryClient.invalidateQueries({ queryKey: ['delivery-setting'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-11">
          <Send className="size-4" />
          Passwords
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl font-light">
            How new passwords are sent
          </DialogTitle>
          <DialogDescription>
            The default when you give a member access. You can still choose a different one for an
            individual person at the time.
          </DialogDescription>
        </DialogHeader>

        <div className="mt-4 space-y-2">
          {DELIVERY_CHANNELS.map((channel) => {
            const unconfigured =
              (channel === 'sms' && !data.smsConfigured) ||
              (channel === 'email' && !data.emailConfigured)
            const reason = channel === 'sms' ? data.smsReason : data.emailReason
            return (
              <label
                key={channel}
                className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm has-checked:border-primary has-checked:bg-primary/5"
              >
                <input
                  type="radio"
                  name="password-delivery"
                  className="mt-0.5"
                  checked={data.channel === channel}
                  disabled={save.isPending}
                  onChange={() => save.mutate(channel)}
                />
                <span className="min-w-0">
                  <span className="font-medium">{DELIVERY_LABELS[channel]}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {DELIVERY_DESCRIPTIONS[channel]}
                  </span>
                  {unconfigured ? (
                    <span className="mt-1 block text-xs text-destructive">
                      Not available yet{reason ? ` — ${reason}` : ''}. Passwords will be shown on
                      screen until it is.
                    </span>
                  ) : null}
                </span>
              </label>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Add a person, two ways.
 *
 * Almost everybody who needs a login is already a member — a cell leader, the
 * secretary — so searching the roll is the common path and comes first.
 * Typing a name and number by hand creates a member record that duplicates
 * one already on the roll, which is how the duplicate queue fills up.
 *
 * The two tabs are genuinely different operations, not one form with a
 * toggle: the member path links the login to the existing record and lets the
 * app deliver the password the way the church configured, while the manual
 * path creates a standalone account whose password is read out on the spot.
 */
function NewUserDialog({
  onCreated,
  roles,
}: {
  onCreated: () => Promise<void>
  roles: { id: string; name: string; description: string | null }[]
}) {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'member' | 'manual'>('member')
  const [memberId, setMemberId] = useState<string | null>(null)
  const [granted, setGranted] = useState<{ name: string; password: string | null } | null>(null)
  /* Null means "use the saved default", which is the normal case. */
  const [channel, setChannel] = useState<DeliveryChannel | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [roleIds, setRoleIds] = useState<string[]>([])
  const [password, setPassword] = useState('')

  const { data: delivery } = useQuery(deliverySettingQueryOptions)
  const deliveryDefault = delivery?.channel ?? null

  const { data: grantable } = useQuery({
    ...grantableMembersQueryOptions,
    /* Only fetched once the dialog is open: ~900 rows nobody has asked for. */
    enabled: open,
  })

  const chosen = grantable?.find((m) => m.id === memberId)

  const grant = useMutation({
    mutationFn: () =>
      grantMemberAccess({ data: { memberId: memberId as string, roleIds, channel } }),
    onSuccess: async (result) => {
      setGranted({ name: result.name, password: result.password })
      setMemberId(null)
      setRoleIds([])
      setChannel(null)
      await onCreated()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const create = useMutation({
    mutationFn: () => createUser({ data: { name, phone, roleIds, password } }),
    onSuccess: async (user) => {
      toast.success(`${user.name} can now sign in`, {
        description: `Give them ${formatPhoneForDisplay(user.phoneE164)} and the password you just set. They must change it when they first sign in.`,
      })
      setOpen(false)
      setName('')
      setPhone('')
      setRoleIds([])
      setPassword('')
      await onCreated()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        /*
         * Closing clears the one-time password panel too. It is the only
         * place that password exists, so leaving it on screen for the next
         * person to open the dialog is a credential left lying about.
         */
        if (!next) {
          setGranted(null)
          setMemberId(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button className="h-11">
          <UserPlus className="size-4" />
          Add a person
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl font-light">Add a person</DialogTitle>
          <DialogDescription>
            {tab === 'member'
              ? 'Find them on the roll. Their login is linked to that record, so you are never typing a name the app already knows.'
              : 'For somebody who is not on the roll at all. This creates an account only — no member record.'}
          </DialogDescription>
        </DialogHeader>

        {/* Two operations, not one form with a switch. */}
        <div className="mt-4 flex gap-1 rounded-lg bg-muted p-1">
          {(['member', 'manual'] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                tab === key ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {key === 'member' ? 'From the roll' : 'Someone new'}
            </button>
          ))}
        </div>

        {granted ? (
          <div className="mt-4 space-y-3 rounded-xl border bg-card p-4">
            <p className="text-sm font-medium">{granted.name} can now sign in.</p>
            {granted.password ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Read this out now — it is not saved anywhere and cannot be shown again.
                </p>
                <p className="rounded-lg border bg-muted/50 px-4 py-3 text-center font-mono text-lg tracking-wide select-all">
                  {granted.password}
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Their password was sent to them. It is not shown here.
              </p>
            )}
            <Button variant="outline" className="w-full" onClick={() => setGranted(null)}>
              Add somebody else
            </Button>
          </div>
        ) : tab === 'member' ? (
          <div className="mt-5 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="grant-member">Who</Label>
              <MemberCombobox
                id="grant-member"
                value={memberId}
                onChange={setMemberId}
                options={(grantable ?? []).map((m) => ({
                  id: m.id,
                  name: m.name,
                  cellName: m.cellName,
                  membershipStage: m.membershipStage,
                  /*
                   * Passed here and not in the leader pickers: this is the
                   * flow that mails a first password to whoever is chosen, so
                   * picking the wrong duplicate has a credential consequence.
                   */
                  phoneDisplay: m.phoneDisplay,
                }))}
                emptyLabel="Search the roll…"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                Only members without a login are listed.
                {chosen && !chosen.hasPhone && !chosen.hasEmail
                  ? ' This one has no phone number and no email, so they have nothing to sign in with — add one to their record first.'
                  : ''}
              </p>
            </div>

            <RoleChecklist roles={roles} roleIds={roleIds} setRoleIds={setRoleIds} />

            {/*
             * The password itself is generated on the server and never typed
             * here — this is the only decision left: send it, or read it out.
             * "Show on screen" is not an edge case; with SMS in dry run and
             * nobody on the roll holding an email, it is today's normal path.
             */}
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Their first password</legend>
              <div className="space-y-1.5">
                <ChannelChoice
                  checked={channel === null}
                  onSelect={() => setChannel(null)}
                  label="However this screen is set"
                  description={
                    deliveryDefault
                      ? `Currently ${DELIVERY_LABELS[deliveryDefault].toLowerCase()}.`
                      : 'Uses the saved default.'
                  }
                />
                {DELIVERY_CHANNELS.map((c) => (
                  <ChannelChoice
                    key={c}
                    checked={channel === c}
                    onSelect={() => setChannel(c)}
                    label={DELIVERY_LABELS[c]}
                    description={DELIVERY_DESCRIPTIONS[c]}
                    warning={
                      (c === 'sms' && delivery && !delivery.smsConfigured) ||
                      (c === 'email' && delivery && !delivery.emailConfigured)
                        ? 'Not available yet, so the password will be shown to you here instead.'
                        : null
                    }
                  />
                ))}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                It is generated for them, and they must choose their own the first time they sign
                in.
              </p>
            </fieldset>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                disabled={
                  grant.isPending ||
                  !memberId ||
                  roleIds.length === 0 ||
                  Boolean(chosen && !chosen.hasPhone && !chosen.hasEmail)
                }
                onClick={() => grant.mutate()}
              >
                {grant.isPending ? 'Giving access…' : 'Give access'}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              create.mutate()
            }}
          >
            <div className="mt-5 space-y-5">
              <div className="space-y-2">
                <Label htmlFor="new-name">Full name</Label>
                <Input
                  id="new-name"
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Grace Tetteh"
                  className="h-11"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="new-phone">Phone number</Label>
                <Input
                  id="new-phone"
                  required
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="024 123 4567 or +44…"
                  className="h-11 tabular-nums"
                />
              </div>

              <RoleChecklist roles={roles} roleIds={roleIds} setRoleIds={setRoleIds} />

              <div className="space-y-2">
                <Label htmlFor="new-password">Temporary password</Label>
                <div className="flex gap-2">
                  <Input
                    id="new-password"
                    required
                    /*
                     * Deliberately not type="password". You are about to read this
                     * aloud or type it into WhatsApp, so hiding it from the person
                     * choosing it only invites a typo that locks somebody out —
                     * and it is a throwaway credential by design.
                     */
                    autoComplete="off"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="at least 10 characters"
                    className="h-11 flex-1"
                  />
                  {/*
                   * One tap beats inventing one. An administrator making up
                   * passwords on the spot picks a weak one and then reuses it
                   * across people, which is the whole reason this button exists.
                   */}
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 shrink-0"
                    onClick={() => setPassword(generateTemporaryPassword())}
                  >
                    <RefreshCw className="size-4" />
                    Generate
                  </Button>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Read this out to them. They will have to choose their own password the first time
                  they sign in, so it stops working straight away.
                </p>
              </div>
            </div>

            <DialogFooter className="mt-7">
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? 'Adding…' : 'Add person'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

/**
 * The roles to give somebody, as checkboxes.
 *
 * Shared by both tabs of the dialog because the question is identical whether
 * the person came off the roll or was typed in from scratch, and two copies of
 * it drifted apart the first time this screen changed. The detail pane uses
 * toggle chips instead: there, every tap is a saved change to a live account,
 * not a field in a form that has not been submitted yet.
 */
function RoleChecklist({
  roles,
  roleIds,
  setRoleIds,
}: {
  roles: { id: string; name: string; description: string | null }[]
  roleIds: string[]
  setRoleIds: React.Dispatch<React.SetStateAction<string[]>>
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Roles</legend>
      <div className="space-y-1.5">
        {roles.map((r) => (
          <label
            key={r.id}
            aria-label={r.name}
            className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm has-checked:border-primary has-checked:bg-primary/5"
          >
            <input
              type="checkbox"
              className="mt-1"
              checked={roleIds.includes(r.id)}
              onChange={(e) =>
                setRoleIds((prev) =>
                  e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id),
                )
              }
            />
            <span className="min-w-0">
              <span className="font-medium">{r.name}</span>
              {r.description ? (
                <span className="mt-0.5 block text-xs text-muted-foreground">{r.description}</span>
              ) : null}
            </span>
          </label>
        ))}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Permissions from every role they hold are combined. Without at least one, the account can
        sign in and do nothing.
      </p>
    </fieldset>
  )
}

/**
 * One way of getting the first password to the person.
 *
 * A radio rather than a select because there are four and each needs a line of
 * explanation — "Text message" and "Email" both silently fall back to the
 * other, and that is exactly the thing somebody needs told before they pick.
 */
function ChannelChoice({
  checked,
  onSelect,
  label,
  description,
  warning,
}: {
  checked: boolean
  onSelect: () => void
  label: string
  description: string
  warning?: string | null
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm has-checked:border-primary has-checked:bg-primary/5">
      <input
        type="radio"
        name="grant-delivery"
        className="mt-1"
        checked={checked}
        onChange={onSelect}
      />
      <span className="min-w-0">
        <span className="font-medium">{label}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
        {warning ? <span className="mt-1 block text-xs text-destructive">{warning}</span> : null}
      </span>
    </label>
  )
}

/**
 * Reset somebody's password.
 *
 * Kept as a per-person dialog rather than a row of buttons because this is a
 * destructive act dressed as a convenience: it signs the person out
 * everywhere, immediately. Naming them in the dialog is the confirmation step
 * — a generic "Are you sure?" on a list of similar rows is how the wrong
 * person gets reset on a busy Sunday.
 */
function ResetPasswordDialog({
  userId,
  name,
  onDone,
}: {
  userId: string
  name: string
  onDone: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')

  const reset = useMutation({
    mutationFn: () => resetUserPassword({ data: { userId, password } }),
    onSuccess: async (result) => {
      toast.success(`Password reset for ${result.name}`, {
        description: 'Read it out to them. They must choose their own when they sign in.',
      })
      setOpen(false)
      setPassword('')
      await onDone()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <KeyRound className="size-4" />
          Reset password
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            reset.mutate()
          }}
        >
          <DialogHeader>
            <DialogTitle className="font-display text-2xl font-light">
              Reset {name}&rsquo;s password
            </DialogTitle>
            <DialogDescription>
              This signs {name} out on every device straight away, and they will have to choose a
              new password the next time they sign in.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-6 space-y-2">
            <Label htmlFor={`reset-${userId}`}>New temporary password</Label>
            <Input
              id={`reset-${userId}`}
              required
              autoFocus
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={`at least ${MIN_PASSWORD_LENGTH} characters`}
              className="h-11"
            />
          </div>

          <DialogFooter className="mt-7">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={reset.isPending}>
              {reset.isPending ? 'Resetting…' : 'Reset password'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
