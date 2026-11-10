import { BackLink } from '@/components/back-link'
/**
 * The absence watchlist — who has gone quiet.
 *
 * This is the one report that names people rather than counting them, so the
 * screen is written to resist two specific failure modes:
 *
 *  - **Numbers without provenance.** It states how many occasions were
 *    considered and which rule was used, because "missed 3 in a row" is
 *    meaningless unless you know what counted as an occasion.
 *  - **A list that looks authoritative when it isn't.** If no rolls have been
 *    closed, it says so plainly instead of rendering a confident empty table.
 */
import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { AlertTriangle, ChevronLeft, FileDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { formatServiceDate } from '@/lib/dates'
import { formatPhoneForDisplay } from '@/lib/phone'
import { saveBase64File } from '@/lib/download'
import { watchlistQueryOptions } from '@/lib/queries/reports'
import { downloadWatchlistPdf } from '@/lib/server/reports'
import { z } from 'zod'

const searchSchema = z.object({
  threshold: z.coerce.number().int().min(1).max(20).optional(),
})

export const Route = createFileRoute('/_app/reports/watchlist')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ threshold: search.threshold ?? null }),
  loader: ({ context, deps }) => context.queryClient.query(watchlistQueryOptions(deps.threshold)),
  component: WatchlistPage,
})

function WatchlistPage() {
  const { threshold: searchThreshold } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const { data } = useSuspenseQuery(watchlistQueryOptions(searchThreshold ?? null))

  const pdf = useMutation({
    mutationFn: () => downloadWatchlistPdf({ data: { threshold: searchThreshold ?? null } }),
    onSuccess: (result) => saveBase64File(result.base64, result.filename, 'application/pdf'),
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="mx-auto w-full max-w-4xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/reports">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <header className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-3xl font-light">Absence watchlist</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            People who have missed {data.threshold} or more qualifying gatherings in a row.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            className="h-11"
            disabled={pdf.isPending || data.occasionsConsidered === 0}
            onClick={() => pdf.mutate()}
          >
            <FileDown className="size-4" />
            {pdf.isPending ? 'Building…' : 'PDF'}
          </Button>
          <span className="text-sm text-muted-foreground">Missed in a row</span>
          <Select
            value={String(data.threshold)}
            onValueChange={(v) => navigate({ search: { threshold: Number(v) } })}
          >
            <SelectTrigger className="h-11 w-20">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}+
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </header>

      {/*
       * Provenance, not decoration. A watchlist that does not say what it
       * measured invites someone to read a short streak as a long absence.
       */}
      <p className="mt-5 rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
        Measured over the last{' '}
        <strong className="text-foreground">{data.occasionsConsidered}</strong> closed{' '}
        {data.occasionsConsidered === 1 ? 'occasion' : 'occasions'} that count toward the streak.{' '}
        {data.anySundayCounts
          ? 'Both Sunday services on the same date count as one occasion, so switching services never flags anyone.'
          : 'Each service counts separately.'}{' '}
        Midweek and prayer meetings are excluded. Nobody is counted absent from a gathering held
        before they joined.
      </p>

      {data.occasionsConsidered === 0 ? (
        <div className="mt-6 flex items-start gap-3 rounded-xl border border-dashed p-6">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div>
            <p className="font-medium">Nothing to measure yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              No qualifying rolls have been closed, so there is no absence to compute. Mark a Sunday
              service and close it, and this list will fill itself in.
            </p>
            <Button asChild variant="outline" size="sm" className="mt-4">
              <Link to="/attendance">Take attendance</Link>
            </Button>
          </div>
        </div>
      ) : data.rows.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          Nobody has missed {data.threshold} or more in a row. That is the result you want.
        </p>
      ) : (
        <>
          <p className="mt-6 text-sm text-muted-foreground">
            {data.rows.length} {data.rows.length === 1 ? 'person' : 'people'} to follow up.
          </p>

          <ul className="mt-3 divide-y rounded-xl border bg-card">
            {data.rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5">
                <div className="min-w-0 flex-1">
                  <Link
                    to="/members/$memberId"
                    params={{ memberId: row.id }}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {row.displayName}
                  </Link>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {row.cellName ?? 'No cell'}
                    {row.leaderName ? ` · ${row.leaderName}` : ''}
                    {data.canSeeContacts && row.phoneE164
                      ? ` · ${formatPhoneForDisplay(row.phoneE164)}`
                      : ''}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground">
                    {row.lastSeenDate
                      ? `Last seen ${formatServiceDate(row.lastSeenDate)}`
                      : 'Never marked present'}
                  </span>
                  <Badge variant={row.missedCount >= 4 ? 'destructive' : 'secondary'}>
                    {row.missedCount} missed
                  </Badge>
                </div>
              </li>
            ))}
          </ul>

          <p className="mt-4 text-xs text-muted-foreground">
            Sending these people a message is phase 3. For now this is a call list.
          </p>
        </>
      )}
    </div>
  )
}
