import { BackLink } from '@/components/back-link'
/**
 * One campaign, in detail.
 *
 * This screen exists because of a hard provider limitation: SimplySend reports
 * delivery per *campaign*, never per message. A single 200-recipient send that
 * reports "12 failed" names nobody at all. So a campaign here is split into
 * cell-sized batches, and this screen shows the batches — turning "12 failed
 * somewhere" into "batch 4, Grace Cell, these 25 people", which somebody can
 * actually follow up.
 *
 * It also offers a resume. A send stopped by exhausted credits leaves the
 * campaign `partial`, and resuming skips every batch that already went out
 * rather than starting over.
 */
import { useState } from 'react'
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, notFound } from '@tanstack/react-router'
import { toast } from 'sonner'
import { ChevronLeft, RefreshCw, Send } from 'lucide-react'
import { RouteNotFound } from '@/components/route-states'
import { isRecordGone } from '@/lib/errors'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { campaignQueryOptions } from '@/lib/queries/campaigns'
import { reconcileCampaigns, sendCampaign } from '@/lib/server/campaigns'
import { CAMPAIGN_STATUS_LABELS, RESUMABLE_STATUSES } from '@/lib/sms/display'

const PAGE_SIZE = 25

export const Route = createFileRoute('/_app/sms/$campaignId')({
  loader: async ({ context, params }) => {
    try {
      return await context.queryClient.query(campaignQueryOptions(params.campaignId))
    } catch (error) {
      if (isRecordGone(error)) throw notFound()
      throw error
    }
  },
  component: CampaignDetailPage,
  notFoundComponent: () => <RouteNotFound what="That campaign" />,
})

function CampaignDetailPage() {
  const { campaignId } = Route.useParams()
  const queryClient = useQueryClient()
  const { data } = useSuspenseQuery(campaignQueryOptions(campaignId))
  const [page, setPage] = useState(0)

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['sms-campaign', campaignId] })

  const resume = useMutation({
    mutationFn: () => sendCampaign({ data: { id: campaignId } }),
    onSuccess: (outcome) => {
      invalidate()
      queryClient.invalidateQueries({ queryKey: ['sms-campaigns'] })
      toast.success(
        `${outcome.batches.sent} batches sent, ${outcome.batches.skipped} already done, ${outcome.batches.failed} failed.`,
      )
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const reconcile = useMutation({
    mutationFn: () => reconcileCampaigns({ data: { campaignId } }),
    onSuccess: (result) => {
      invalidate()
      toast.success(
        result.polled === 0
          ? 'Nothing to check yet — delivery reports are polled an hour after sending.'
          : `Checked ${result.polled} batches, updated ${result.updated}.`,
      )
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const total = data.recipients.length
  const pageCount = Math.max(Math.ceil(total / PAGE_SIZE), 1)
  const safePage = Math.min(page, pageCount - 1)
  const first = safePage * PAGE_SIZE
  const pageRows = data.recipients.slice(first, first + PAGE_SIZE)

  const delivered = data.batches.reduce((n, b) => n + (b.delivered ?? 0), 0)
  const failed = data.batches.reduce((n, b) => n + (b.failed ?? 0), 0)
  const pending = data.batches.reduce((n, b) => n + (b.pending ?? 0), 0)
  const anyReported = data.batches.some((b) => b.delivered !== null)

  return (
    <div className="mx-auto w-full max-w-4xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/sms">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <header className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-3xl font-light">{data.name}</h1>
            {data.dryRun ? <Badge variant="outline">Dry run</Badge> : null}
            <Badge>{CAMPAIGN_STATUS_LABELS[data.status] ?? data.status}</Badge>
          </div>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {data.requestedByName ?? 'Unknown'} ·{' '}
            {data.sentAt ? new Date(data.sentAt).toLocaleString() : 'not sent'} · sender{' '}
            {data.senderId}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {data.batches.length > 0 ? (
            <Button
              variant="outline"
              className="h-11"
              disabled={reconcile.isPending}
              onClick={() => reconcile.mutate()}
            >
              <RefreshCw className="size-4" />
              {reconcile.isPending ? 'Checking…' : 'Check delivery'}
            </Button>
          ) : null}
          {RESUMABLE_STATUSES.has(data.status) ? (
            <Button className="h-11" disabled={resume.isPending} onClick={() => resume.mutate()}>
              <Send className="size-4" />
              {resume.isPending
                ? 'Sending…'
                : data.status === 'partial'
                  ? 'Resume sending'
                  : 'Send now'}
            </Button>
          ) : null}
        </div>
      </header>

      <section className="mt-6 rounded-xl border bg-card p-5">
        <p className="text-xs tracking-wide text-muted-foreground uppercase">Message</p>
        <p className="mt-2 whitespace-pre-wrap text-sm">{data.messageTemplate}</p>
        {data.segmentDescription.length > 0 ? (
          <>
            <p className="mt-4 text-xs tracking-wide text-muted-foreground uppercase">Audience</p>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {data.segmentDescription.join(' · ')}
            </p>
          </>
        ) : null}
      </section>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Recipients" value={data.recipientsCount} />
        <Stat label="Units" value={data.unitsUsed} />
        <Stat label="Delivered" value={anyReported ? delivered : null} />
        <Stat label="Failed" value={anyReported ? failed : null} />
      </div>

      {/*
       * Stated rather than assumed. A zero in "Delivered" before any report
       * has come back means "we have not been told yet", not "nobody got it",
       * and those two readings lead to very different actions.
       */}
      {!anyReported && data.batches.length > 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No delivery reports yet. SimplySend sends a webhook when it has them, and anything still
          unresolved after an hour is polled — use “Check delivery” to poll now.
        </p>
      ) : null}
      {anyReported && pending > 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {pending} still in flight. Delivery to a Ghanaian handset is not instant, so these are not
          failures yet.
        </p>
      ) : null}

      {data.batches.length > 0 ? (
        <section className="mt-7">
          <h2 className="font-display text-xl font-light">Batches</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Sent in small groups, one cell at a time, so a failure narrows to people somebody knows
            rather than a number.
          </p>
          <div className="mt-3 overflow-hidden rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-16">#</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">To</TableHead>
                  <TableHead className="text-right">Delivered</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.batches.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="tabular-nums">{b.batchIndex + 1}</TableCell>
                    <TableCell>
                      <span className={b.status === 'failed' ? 'text-destructive' : ''}>
                        {b.status}
                      </span>
                      {b.error ? (
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {b.error}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{b.recipientsCount}</TableCell>
                    <TableCell className="text-right tabular-nums">{b.delivered ?? '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">{b.failed ?? '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      ) : null}

      {total > 0 ? (
        <section className="mt-7">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-light">Recipients</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Our own roster — the provider gives no per-message IDs, so this is the record of who
                it was aimed at.
              </p>
            </div>
            {pageCount > 1 ? (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={safePage === 0}
                  onClick={() => setPage(safePage - 1)}
                >
                  Previous
                </Button>
                <span className="text-sm tabular-nums text-muted-foreground">
                  {first + 1}–{Math.min(first + PAGE_SIZE, total)} of {total}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={safePage >= pageCount - 1}
                  onClick={() => setPage(safePage + 1)}
                >
                  Next
                </Button>
              </div>
            ) : null}
          </div>

          <div className="mt-3 overflow-hidden rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  {data.canSeeContacts ? <TableHead>Phone</TableHead> : null}
                  <TableHead className="text-right">Batch</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pageRows.map((r) => (
                  <TableRow key={r.memberId}>
                    <TableCell>
                      <Link
                        to="/members/$memberId"
                        params={{ memberId: r.memberId }}
                        className="hover:underline"
                      >
                        {r.displayName}
                      </Link>
                    </TableCell>
                    {data.canSeeContacts ? (
                      <TableCell className="tabular-nums">{r.phoneDisplay ?? '—'}</TableCell>
                    ) : null}
                    <TableCell className="text-right tabular-nums">
                      {r.batchIndex === null ? '—' : r.batchIndex + 1}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      ) : null}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-xs tracking-wide text-muted-foreground uppercase">{label}</p>
      <p className="mt-1 font-display text-2xl font-light tabular-nums">{value ?? '—'}</p>
    </div>
  )
}
