/**
 * Who changed what.
 *
 * Written against one failure mode: an audit trail nobody can read is not an
 * audit trail. The rows in `audit_log` are `before`/`after` JSON blobs, and a
 * screen that renders them raw is a screen the person who needs it — a church
 * secretary being asked why a member's cell changed — will close again. So
 * each row states its change as sentences ("Role: Church Secretary →
 * Pastor / Leadership") and keeps the JSON behind a disclosure for the rare
 * reader who wants the bytes.
 *
 * No `errorComponent` or `pendingComponent` here on purpose: the router sets
 * those defaults for every route, and the layout wraps the Outlet in Suspense.
 */
import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { History, ScrollText } from 'lucide-react'
import { z } from 'zod'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  AUDIT_ENTITY_LABELS,
  AUDIT_ENTITY_TYPES,
  type AuditEntityType,
  type AuditLogRow,
  auditActionLabel,
  auditEntityLabel,
  describeAuditChanges,
  hasAuditDetail,
} from '@/lib/audit'
import { auditLogQueryOptions } from '@/lib/queries/audit'

/** Select cannot hold an empty value, so "no filter" needs a sentinel. */
const ANY = '__any__'

const searchSchema = z.object({
  entity: z.enum(AUDIT_ENTITY_TYPES).optional(),
  actor: z.string().min(1).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
})

export const Route = createFileRoute('/_app/audit')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({
    entityType: search.entity ?? null,
    actorUserId: search.actor ?? null,
    offset: search.offset ?? 0,
  }),
  loader: ({ context, deps }) => context.queryClient.query(auditLogQueryOptions(deps)),
  component: AuditPage,
})

function AuditPage() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })

  const filters = {
    entityType: search.entity ?? null,
    actorUserId: search.actor ?? null,
    offset: search.offset ?? 0,
  }
  const { data } = useSuspenseQuery(auditLogQueryOptions(filters))

  const firstRow = data.offset + 1
  const lastRow = data.offset + data.entries.length

  return (
    <div className="mx-auto w-full max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[11px] tracking-[0.24em] text-muted-foreground uppercase">Access</p>
          <h1 className="hidden lg:block mt-2 font-display text-3xl font-light">Activity log</h1>
          <p className="mt-1.5 max-w-lg text-sm leading-relaxed text-muted-foreground">
            Every change to a member, a cell, a roll or a login, newest first. Nothing here can be
            edited or removed — it is the record you check when a figure is disputed.
          </p>
        </div>
      </header>

      <div className="mt-7 flex flex-wrap items-center gap-2">
        <Select
          value={search.entity ?? ANY}
          onValueChange={(v) =>
            navigate({
              search: (prev) => ({
                ...prev,
                entity: v === ANY ? undefined : (v as AuditEntityType),
                offset: undefined,
              }),
            })
          }
        >
          <SelectTrigger className="h-10 w-full sm:w-[14rem]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Everything</SelectItem>
            {AUDIT_ENTITY_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {AUDIT_ENTITY_LABELS[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={search.actor ?? ANY}
          onValueChange={(v) =>
            navigate({
              search: (prev) => ({
                ...prev,
                actor: v === ANY ? undefined : v,
                offset: undefined,
              }),
            })
          }
        >
          <SelectTrigger className="h-10 w-full sm:w-[14rem]">
            <SelectValue placeholder="Anyone" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Anyone</SelectItem>
            {data.actors.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {search.entity || search.actor ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate({ search: {} })}
            className="h-10"
          >
            Clear
          </Button>
        ) : null}
      </div>

      {data.entries.length === 0 ? (
        <div className="mt-6 flex items-start gap-3 rounded-xl border border-dashed p-6">
          <ScrollText className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div>
            <p className="font-medium">Nothing recorded here</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {search.entity || search.actor || data.offset > 0
                ? 'No activity matches those filters. Try clearing them.'
                : 'As soon as somebody edits a member, closes a roll or changes a role, it will appear here.'}
            </p>
          </div>
        </div>
      ) : (
        <ul className="mt-6 space-y-2">
          {data.entries.map((entry) => (
            <AuditEntry key={entry.id} entry={entry} />
          ))}
        </ul>
      )}

      {/*
       * Paged rather than capped. The table grows by a row per mutation for
       * the life of the church, and "the most recent 100" is reliably the view
       * that hides the thing somebody is looking for.
       */}
      {data.entries.length > 0 ? (
        <div className="mt-6 flex items-center justify-between gap-4">
          <p className="text-sm text-muted-foreground tabular-nums">
            {firstRow.toLocaleString()}–{lastRow.toLocaleString()}
            {data.hasMore ? '' : ' (the beginning)'}
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-10"
              disabled={data.offset === 0}
              onClick={() =>
                navigate({
                  search: (prev) => ({
                    ...prev,
                    offset: Math.max(0, data.offset - data.pageSize) || undefined,
                  }),
                })
              }
            >
              Newer
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-10"
              disabled={!data.hasMore}
              onClick={() =>
                navigate({
                  search: (prev) => ({ ...prev, offset: data.offset + data.pageSize }),
                })
              }
            >
              Older
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function AuditEntry({ entry }: { entry: AuditLogRow }) {
  const changes = describeAuditChanges(entry.before, entry.after)

  return (
    <li className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{auditActionLabel(entry.action)}</span>
            <Badge variant="secondary" className="text-[10px]">
              {auditEntityLabel(entry.entityType)}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {/*
             * "Somebody" rather than a blank: `actor_user_id` is ON DELETE SET
             * NULL, and a row whose author's login was later removed still
             * happened. Saying nothing would read as a rendering bug.
             */}
            {entry.actorName ?? 'Somebody whose login has since been removed'}
          </p>
        </div>
        <p className="shrink-0 text-sm text-muted-foreground tabular-nums">
          {formatStamp(entry.at)}
        </p>
      </div>

      {changes.length > 0 ? (
        <dl className="mt-3.5 space-y-1.5 border-t border-border pt-3.5">
          {changes.map((c) => (
            <div key={c.label} className="sm:flex sm:gap-3">
              <dt className="w-44 shrink-0 text-sm text-muted-foreground">{c.label}</dt>
              <dd className="text-sm">
                {c.from !== null && c.to !== null ? (
                  <>
                    <span className="text-muted-foreground line-through decoration-muted-foreground/50">
                      {c.from}
                    </span>
                    <span className="mx-1.5 text-muted-foreground">&rarr;</span>
                    <span className="font-medium">{c.to}</span>
                  </>
                ) : c.to !== null ? (
                  <span className="font-medium">{c.to}</span>
                ) : (
                  <>
                    <span className="text-muted-foreground line-through decoration-muted-foreground/50">
                      {c.from}
                    </span>
                    <span className="ml-1.5 text-muted-foreground">cleared</span>
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {hasAuditDetail(entry) ? (
        <details className="mt-3 group">
          <summary className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
            <History className="size-3.5" />
            Exact record
          </summary>
          <div className="mt-2 space-y-2">
            <p className="text-xs text-muted-foreground">
              <span className="font-mono">{entry.action}</span>
              {entry.entityId ? <> &middot; id {entry.entityId}</> : null}
              {entry.ipAddress ? <> &middot; from {entry.ipAddress}</> : null}
            </p>
            {entry.before !== null ? <RawBlock label="Before" value={entry.before} /> : null}
            {entry.after !== null ? <RawBlock label="After" value={entry.after} /> : null}
          </div>
        </details>
      ) : null}
    </li>
  )
}

function RawBlock({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <p className="text-[11px] tracking-[0.18em] text-muted-foreground uppercase">{label}</p>
      <pre className="mt-1 overflow-x-auto rounded-lg bg-secondary/50 p-3 text-xs leading-relaxed">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  )
}

/**
 * `30 Oct 2026, 2:14 pm`, in the reader's own timezone.
 *
 * Local rather than UTC because the question this screen answers is "was that
 * before or after the service", and the person asking is standing in Accra.
 */
function formatStamp(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
