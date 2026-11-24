import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import {
  ArrowRight,
  CakeSlice,
  ClipboardCheck,
  ClipboardList,
  PhoneOff,
  SignpostBig,
  TriangleAlert,
  UserRoundSearch,
} from 'lucide-react'
import { formatServiceDate } from '@/lib/dates'
import type { PendingApprovalRow } from '@/lib/server/attendance'
import type { RosterHealth } from '@/lib/server/roster'
import { pendingApprovalsQueryOptions } from '@/lib/queries/attendance'
import { rosterHealthQueryOptions } from '@/lib/queries/roster'

export const Route = createFileRoute('/_app/dashboard')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.query(rosterHealthQueryOptions),
      context.queryClient.query(pendingApprovalsQueryOptions),
    ]),
  component: Dashboard,
})

const MONTH_NAMES = [
  '',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

function Dashboard() {
  const { data } = useSuspenseQuery(rosterHealthQueryOptions)
  const { data: pending } = useSuspenseQuery(pendingApprovalsQueryOptions)
  // Month comes from the server with the count, so the two can never disagree.
  const thisMonth = MONTH_NAMES[data.birthdayMonth] ?? ''

  return (
    <div className="mx-auto max-w-5xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[11px] tracking-[0.24em] text-muted-foreground uppercase">
            Roster overview
          </p>
          <h1 className="mt-2 font-display text-4xl leading-tight font-light sm:text-5xl">
            {data.active.toLocaleString()} active members
          </h1>
        </div>
        {/*
         * "Active" is a status on the member record, not a guess from
         * attendance — so it has to be said, or the headline number is a
         * word nobody can check. The other statuses are named rather than
         * summarised as "others" for the same reason.
         */}
        <p className="max-w-xs text-sm leading-relaxed text-muted-foreground">
          Not marked inactive, relocated or deceased.
          {data.total > data.active ? ` ${(data.total - data.active).toLocaleString()} are.` : ''}
        </p>
      </header>

      {/*
       * Above the roster to-do list on purpose: a roll waiting for approval is
       * frozen, so somebody is standing still until this is cleared. The
       * duplicates and missing phone numbers have waited months and can wait
       * another hour.
       */}
      <ApprovalQueue rows={pending} />

      {/* What needs a human. Deliberately the first thing on the page. */}
      <TodoSection issues={data.issues} />

      <section className="mt-12">
        <h2 className="font-display text-2xl font-light">The congregation</h2>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <SplitCard
            title="Gender"
            rows={[
              { label: 'Male', value: data.gender.male },
              { label: 'Female', value: data.gender.female },
              ...(data.gender.unknown
                ? [{ label: 'Not recorded', value: data.gender.unknown, muted: true }]
                : []),
            ]}
          />
          <SplitCard
            title="Marital status"
            rows={[
              { label: 'Single', value: data.marital.single },
              { label: 'Married', value: data.marital.married },
              ...(data.marital.other ? [{ label: 'Other', value: data.marital.other }] : []),
              ...(data.marital.unknown
                ? [{ label: 'Not recorded', value: data.marital.unknown, muted: true }]
                : []),
            ]}
            footnote={
              data.marital.unknown > 0
                ? `${data.marital.unknown} unknown, so a "married" or "single" SMS group misses them.`
                : undefined
            }
          />
        </div>
      </section>

      <section className="mt-10 grid gap-5 sm:grid-cols-2">
        <StageCard byStage={data.byStage} />
        <article className="rounded-xl border border-border bg-card p-6">
          <div className="flex items-start gap-3">
            <CakeSlice className="mt-0.5 size-5 shrink-0 text-accent" />
            <div>
              <h3 className="text-sm font-medium">Birthdays in {thisMonth}</h3>
              <p className="mt-3 font-display text-4xl font-light">{data.birthdaysThisMonth}</p>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                From month of birth, so it cannot tell you the day.
              </p>
            </div>
          </div>
        </article>
      </section>
    </div>
  )
}

/**
 * Rolls waiting to be signed off.
 *
 * Renders nothing when the list is empty, which is the normal state — an
 * always-present "0 waiting" card would train everybody to ignore the one
 * place this appears.
 */
function ApprovalQueue({ rows }: { rows: PendingApprovalRow[] }) {
  if (rows.length === 0) return null

  return (
    <section className="mt-10">
      <h2 className="font-display text-2xl font-light">Waiting for approval</h2>
      <ul className="mt-5 space-y-3">
        {rows.map((row) => (
          <li
            key={row.id}
            className="flex flex-col gap-4 rounded-xl border border-primary/30 bg-primary/5 p-5 sm:flex-row sm:items-center sm:gap-5"
          >
            <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <ClipboardCheck className="size-5" />
            </span>

            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">
                {row.typeName} · {formatServiceDate(row.date)}
              </span>
              <span className="mt-1.5 block text-sm leading-relaxed text-muted-foreground">
                {row.presentCount} marked present
                {row.doorHeadcount !== null
                  ? `, ${row.doorHeadcount} counted at the door`
                  : ''}.{' '}
                {row.requestedByMe
                  ? 'You sent this; it is locked until someone approves it.'
                  : `Sent by ${row.requestedByName ?? 'someone whose login has since been removed'}.`}
              </span>
            </span>

            <Link
              to="/attendance/$serviceId"
              params={{ serviceId: row.id }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              {row.requestedByMe ? 'Open it' : 'Review and approve'}
              <ArrowRight className="size-4" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

function TodoSection({ issues }: { issues: RosterHealth['issues'] }) {
  const items = [
    {
      /*
       * First, above even duplicates: these are people somebody has already
       * written down and started adding, who are on no roll at all until
       * the review is finished. Every other item here is about a record
       * that exists and is merely incomplete.
       *
       * Until this card existed the only way to discover an unfinished
       * review was to reopen the Add members dialog and happen to notice
       * it — so a list half-checked on a Sunday was simply forgotten.
       */
      key: 'drafts',
      count: issues.draftsAwaitingReview,
      icon: ClipboardList,
      title:
        issues.draftsAwaitingReview === 1
          ? 'Person waiting to be added'
          : 'People waiting to be added',
      body:
        issues.draftCount === 1
          ? 'A list you started reviewing is unfinished. They are not on the roll yet.'
          : `${issues.draftCount} lists you started reviewing are unfinished. They are not on the roll yet.`,
      to: '/members',
      cta: 'Finish the review',
      urgent: true,
    },
    {
      key: 'dupes',
      count: issues.pendingDuplicates,
      icon: UserRoundSearch,
      title: 'Possible duplicates',
      body: 'Nothing is merged until you decide.',
      to: '/duplicates',
      cta: 'Review them',
      urgent: true,
    },
    {
      key: 'phone',
      count: issues.missingPhone,
      icon: PhoneOff,
      title: 'No phone number',
      body: 'No SMS can reach them.',
    },
    {
      key: 'cell',
      count: issues.noGroupAtAll,
      icon: SignpostBig,
      title: 'In no cell or ministry',
      body: 'Nobody follows up when they stop coming.',
      urgent: true,
    },
    {
      key: 'name',
      count: issues.nameNeedsReview,
      icon: TriangleAlert,
      title: 'Name could not be split',
      body: 'Personalised SMS needs a first and last name.',
    },
  ].filter((i) => i.count > 0)

  if (items.length === 0) {
    return (
      <section className="mt-10 rounded-xl border border-border bg-card p-6">
        <p className="text-sm text-muted-foreground">
          Nothing needs attention — the roster is clean.
        </p>
      </section>
    )
  }

  return (
    <section className="mt-10">
      <h2 className="font-display text-2xl font-light">Needs your attention</h2>
      <ul className="mt-5 space-y-3">
        {items.map((item) => (
          <li
            key={item.key}
            className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:gap-5"
          >
            <span
              className={`flex size-11 shrink-0 items-center justify-center rounded-lg ${
                item.urgent ? 'bg-accent/10 text-accent' : 'bg-muted text-muted-foreground'
              }`}
            >
              <item.icon className="size-5" />
            </span>

            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2">
                <span className="font-display text-2xl leading-none font-light">{item.count}</span>
                <span className="text-sm font-medium">{item.title}</span>
              </span>
              <span className="mt-1.5 block text-sm leading-relaxed text-muted-foreground">
                {item.body}
              </span>
            </span>

            {item.to ? (
              <Link
                to={item.to}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                {item.cta}
                <ArrowRight className="size-4" />
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

type SplitRow = { label: string; value: number; muted?: boolean }

function SplitCard({
  title,
  rows,
  footnote,
}: {
  title: string
  rows: SplitRow[]
  footnote?: string | undefined
}) {
  const total = rows.reduce((sum, r) => sum + r.value, 0) || 1

  return (
    <article className="rounded-xl border border-border bg-card p-6">
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="mt-4 space-y-3.5">
        {rows.map((row, i) => (
          <li key={row.label}>
            <div className="flex items-baseline justify-between gap-3">
              <span className={`text-sm ${row.muted ? 'text-muted-foreground' : ''}`}>
                {row.label}
              </span>
              <span className="font-display text-lg font-light tabular-nums">
                {row.value.toLocaleString()}
                <span className="ml-1.5 text-xs text-muted-foreground">
                  {Math.round((row.value / total) * 100)}%
                </span>
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${(row.value / total) * 100}%`,
                  background: row.muted ? 'var(--muted-foreground)' : `var(--chart-${(i % 5) + 1})`,
                  opacity: row.muted ? 0.35 : 1,
                }}
              />
            </div>
          </li>
        ))}
      </ul>
      {footnote ? (
        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{footnote}</p>
      ) : null}
    </article>
  )
}

const STAGE_LABELS: Record<string, string> = {
  member: 'Members',
  regular: 'Regular attenders',
  visitor: 'Visitors',
  first_timer: 'First-timers',
}

function StageCard({ byStage }: { byStage: RosterHealth['byStage'] }) {
  const order = ['member', 'regular', 'visitor', 'first_timer']
  const sorted = byStage.toSorted((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage))

  return (
    <article className="rounded-xl border border-border bg-card p-6">
      <h3 className="text-sm font-medium">Membership stage</h3>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-5">
        {sorted.map((s) => (
          <div key={s.stage}>
            <dd className="font-display text-3xl font-light tabular-nums">{s.count}</dd>
            <dt className="mt-1 text-xs text-muted-foreground">
              {STAGE_LABELS[s.stage] ?? s.stage}
            </dt>
          </div>
        ))}
      </dl>
    </article>
  )
}
