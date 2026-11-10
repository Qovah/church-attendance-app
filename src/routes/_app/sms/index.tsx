/**
 * Campaign history.
 *
 * Deliberately the landing screen for SMS rather than the compose form.
 * Sending costs money and cannot be undone, so the first thing on screen is
 * what has already gone out — which is also the fastest way to notice that
 * somebody has just sent the same reminder twice.
 */
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { AlertTriangle, CakeSlice, ChevronRight, MessageSquare, Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { campaignsQueryOptions, smsStatusQueryOptions } from '@/lib/queries/campaigns'
import { CAMPAIGN_STATUS_LABELS, describeBlockedSend } from '@/lib/sms/display'

export const Route = createFileRoute('/_app/sms/')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.query(campaignsQueryOptions),
      context.queryClient.query(smsStatusQueryOptions),
    ]),
  component: CampaignsPage,
})

function CampaignsPage() {
  const { data: campaigns } = useSuspenseQuery(campaignsQueryOptions)
  const { data: status } = useSuspenseQuery(smsStatusQueryOptions)
  const blocked = describeBlockedSend(status)

  return (
    <div className="mx-auto w-full max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="hidden lg:block font-display text-3xl font-light">SMS</h1>
          <p className="lg:mt-1.5 text-sm text-muted-foreground">
            Text a segment of the roll — absentees, a ministry, this month's birthdays.
          </p>
        </div>
        <Button asChild className="h-11">
          <Link to="/sms/new">
            <Plus className="size-4" />
            New campaign
          </Link>
        </Button>
      </header>

      {/*
       * Automation sits above the history: it is the only thing on this screen
       * that can send without anybody asking, so it should not be something
       * you find by scrolling past fifty campaigns.
       */}
      <Link
        to="/sms/birthdays"
        className="mt-5 flex items-center gap-3 rounded-xl border bg-card p-4 transition-colors hover:bg-accent/10"
      >
        <CakeSlice className="size-5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">Birthday messages</span>
          <span className="mt-0.5 block text-sm text-muted-foreground">
            One text on the day, sent automatically or by hand.
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </Link>

      {blocked ? (
        <div className="mt-5 flex items-start gap-3 rounded-xl border border-dashed bg-card p-4">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{blocked}</p>
        </div>
      ) : null}

      {campaigns.length === 0 ? (
        <div className="mt-6 flex items-start gap-3 rounded-xl border border-dashed p-6">
          <MessageSquare className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div>
            <p className="font-medium">No campaigns yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Every send is recorded here with who asked for it, who received it and what it cost.
            </p>
          </div>
        </div>
      ) : (
        <ul className="mt-6 space-y-2">
          {campaigns.map((c) => (
            <li key={c.id}>
              <Link
                to="/sms/$campaignId"
                params={{ campaignId: c.id }}
                className="block rounded-xl border bg-card p-4 transition-colors hover:bg-accent/10"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{c.name}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {c.requestedByName ?? 'Unknown'} ·{' '}
                      {new Date(c.sentAt ?? c.createdAt).toLocaleDateString(undefined, {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {/*
                     * A dry run is badged, not hidden. Without this the row
                     * reads identically to a real send and the history lies.
                     */}
                    {c.dryRun ? <Badge variant="outline">Dry run</Badge> : null}
                    <Badge variant={badgeFor(c.status)}>
                      {CAMPAIGN_STATUS_LABELS[c.status] ?? c.status}
                    </Badge>
                  </div>
                </div>
                {c.recipientsCount > 0 ? (
                  <p className="mt-2 text-sm tabular-nums text-muted-foreground">
                    {c.recipientsCount} recipients · {c.unitsUsed} units
                  </p>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function badgeFor(status: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'completed') return 'default'
  if (status === 'failed') return 'destructive'
  if (status === 'partial') return 'secondary'
  return 'outline'
}
