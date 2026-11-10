import { BackLink } from '@/components/back-link'
/**
 * Compose a campaign.
 *
 * The screen is organised around the three things that go wrong when a church
 * sends bulk SMS, and each one is answered before the Send button is reachable:
 *
 *  1. **"How much will this cost?"** A live unit estimate, because billing is
 *     in 160-character parts and a stray emoji drops the whole message into
 *     UCS-2 and halves that to 70 — doubling the bill without changing a
 *     visible thing.
 *  2. **"Who exactly gets this?"** A resolved count with a named sample, plus
 *     every exclusion spelled out. 69 of the 910 members have no phone number;
 *     a screen that quietly said "841 recipients" would leave nobody asking.
 *  3. **"Can I take it back?"** No. So the confirm step restates the number
 *     and the cost rather than asking "Are you sure?".
 */
import { useState } from 'react'
import { useMutation, useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, ChevronLeft, Send, Users } from 'lucide-react'
import { SegmentBuilder } from '@/components/segment-builder'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { smsStatusQueryOptions } from '@/lib/queries/campaigns'
import { createCampaign, sendCampaign } from '@/lib/server/campaigns'
import { describeBlockedSend } from '@/lib/sms/display'
import { segmentOptionsQueryOptions } from '@/lib/queries/segments'
import { previewSegment } from '@/lib/server/segments'
import type { SegmentDefinition } from '@/lib/server/segments'
import { estimateUnits } from '@/lib/sms/types'

export const Route = createFileRoute('/_app/sms/new')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.query(segmentOptionsQueryOptions),
      context.queryClient.query(smsStatusQueryOptions),
    ]),
  component: ComposePage,
})

function ComposePage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: options } = useSuspenseQuery(segmentOptionsQueryOptions)
  const { data: status } = useSuspenseQuery(smsStatusQueryOptions)

  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const [definition, setDefinition] = useState<SegmentDefinition>({})
  const [confirming, setConfirming] = useState(false)

  /*
   * Starts at the configured default rather than empty, so a campaign composed
   * without touching this control goes out as whatever unattended sends use.
   * An empty initial value would make "I didn't choose" indistinguishable from
   * "I chose the first one in the list".
   */
  const [sender, setSender] = useState<string>(status.senderId ?? '')

  /*
   * The preview is a query keyed on the definition, so editing a filter
   * re-resolves it. Keyed on the serialised definition rather than debounced:
   * chips are discrete taps, not typing, so there is no intermediate state
   * worth waiting out.
   */
  const preview = useQuery({
    queryKey: ['segment-preview', JSON.stringify(definition)],
    queryFn: () => previewSegment({ data: definition }),
  })

  const recipients = preview.data?.recipients.length ?? 0
  const internationalCount =
    preview.data?.recipients.filter((r) => !r.phoneE164.startsWith('+233')).length ?? 0
  const estimate = estimateUnits(message, recipients)
  const blocked = describeBlockedSend(status)

  const send = useMutation({
    mutationFn: async () => {
      const { id } = await createCampaign({
        data: {
          name: name.trim(),
          messageTemplate: message.trim(),
          segmentId: null,
          definition,
          /* Null, not '', when nothing is configured — the server reads null as "use the default". */
          senderId: sender || null,
        },
      })
      return sendCampaign({ data: { id } })
    },
    onSuccess: (outcome) => {
      setConfirming(false)
      queryClient.invalidateQueries({ queryKey: ['sms-campaigns'] })
      if (outcome.status === 'completed') {
        toast.success(
          outcome.dryRun
            ? `Dry run complete — ${outcome.recipients} recipients, nothing sent.`
            : `Sent to ${outcome.recipients} people (${outcome.unitsUsed} units).`,
        )
      } else {
        toast.warning(`Finished as "${outcome.status}". Open the campaign to see which batches.`)
      }
      navigate({ to: '/sms/$campaignId', params: { campaignId: outcome.campaignId } })
    },
    onError: (e: Error) => {
      setConfirming(false)
      toast.error(e.message)
    },
  })

  /*
   * A sender is required whenever any is configured. Without this a campaign
   * could be composed with the picker left empty and silently fall back to the
   * default on the server — which is the right fallback for an unattended job,
   * but for a person at this screen it would mean the field they were shown
   * had no effect.
   */
  const ready =
    name.trim().length >= 2 &&
    message.trim().length >= 2 &&
    recipients > 0 &&
    (status.senders.length === 0 || sender.length > 0)

  return (
    <div className="mx-auto w-full max-w-3xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/sms">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <header className="mt-4">
        <h1 className="font-display text-3xl font-light">New campaign</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Choose who it goes to, write it, then check the count and the cost before sending.
        </p>
      </header>

      {blocked ? (
        <div className="mt-5 flex items-start gap-3 rounded-xl border border-dashed bg-card p-4">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{blocked}</p>
        </div>
      ) : null}

      <section className="mt-7 space-y-4 rounded-xl border bg-card p-5">
        <div>
          <Label htmlFor="campaign-name">Campaign name</Label>
          <Input
            id="campaign-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Sunday reminder, 2 Nov"
            className="mt-1.5"
          />
          <p className="mt-1.5 text-xs text-muted-foreground">
            For your records only — recipients never see this.
          </p>
        </div>

        {/*
         * The sender sits directly under the campaign name, above the message,
         * because it is the one field here that recipients actually see — it is
         * the name on their handset, and it decides whether the text reads as
         * coming from the church or from a person. Writing the message first
         * and discovering the sender afterwards is the wrong order.
         *
         * Only a pick from the approved list: SimplySend approves sender names
         * by hand, so a free-text box would just be a way to compose a campaign
         * that fails at the provider on every batch.
         */}
        {status.senders.length > 1 ? (
          <div>
            <Label htmlFor="campaign-sender">Send from</Label>
            <Select value={sender} onValueChange={setSender}>
              <SelectTrigger id="campaign-sender" className="mt-1.5 w-full sm:w-72">
                <SelectValue placeholder="Choose a sender name" />
              </SelectTrigger>
              <SelectContent>
                {status.senders.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                    {s === status.senderId ? ' (default)' : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1.5 text-xs text-muted-foreground">
              The name recipients see the message come from.
            </p>
          </div>
        ) : status.senders.length === 1 ? (
          <div>
            <Label>Send from</Label>
            <p className="mt-1.5 text-sm">
              {status.senders[0]}
              <span className="text-muted-foreground">
                {' '}
                — the only sender name approved for this environment.
              </span>
            </p>
          </div>
        ) : null}

        <div>
          <Label htmlFor="campaign-message">Message</Label>
          <textarea
            id="campaign-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={4}
            placeholder="Hi {firstname}, we missed you on Sunday…"
            className="mt-1.5 w-full rounded-lg border bg-background px-3 py-2.5 text-sm focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              <code className="rounded bg-muted px-1 py-0.5">{'{firstname}'}</code> and{' '}
              <code className="rounded bg-muted px-1 py-0.5">{'{lastname}'}</code> are filled in per
              person.
            </span>
            <span className="tabular-nums text-muted-foreground">
              {estimate.characters} chars · {estimate.encoding} ·{' '}
              {estimate.partsPerMessage === 1
                ? '1 part each'
                : `${estimate.partsPerMessage} parts each`}
            </span>
          </div>
          {/*
           * The GSM-7 cliff is worth calling out: one curly quote pasted from
           * Word silently halves the per-part budget from 160 to 70 and
           * doubles the bill, with nothing on screen looking different.
           */}
          {estimate.encoding === 'UCS-2' && message.length > 0 ? (
            <p className="mt-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
              This message contains a character outside the standard SMS alphabet (often a curly
              quote, dash or emoji pasted from elsewhere), so each part now holds 70 characters
              instead of 160. Retyping those characters here usually halves the cost.
            </p>
          ) : null}
        </div>
      </section>

      <section className="mt-6 rounded-xl border bg-card p-5">
        <h2 className="font-display text-xl font-light">Who gets it</h2>
        <div className="mt-4">
          <SegmentBuilder value={definition} onChange={setDefinition} options={options} />
        </div>
      </section>

      <Audience preview={preview.data} loading={preview.isPending} message={message} />

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-5">
        <div className="text-sm">
          <p className="font-medium tabular-nums">
            {recipients} {recipients === 1 ? 'recipient' : 'recipients'} · {estimate.totalUnits}{' '}
            units
          </p>
          <p className="text-muted-foreground">
            {status.balance?.ok
              ? Number.isFinite(status.balance.balance)
                ? `Account balance: ${status.balance.balance} ${status.balance.unit}.`
                : 'Dry run — no credits are spent.'
              : 'Balance unknown.'}
          </p>
        </div>
        <Button
          className="h-11"
          disabled={!ready || send.isPending}
          onClick={() => setConfirming(true)}
        >
          <Send className="size-4" />
          {send.isPending ? 'Sending…' : 'Review and send'}
        </Button>
      </div>

      <Dialog open={confirming} onOpenChange={(open) => !open && setConfirming(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send to {recipients} people?</DialogTitle>
            <DialogDescription asChild>
              {/*
               * Restates the facts instead of asking "are you sure" — the
               * number and the cost are what someone needs to catch a mistake,
               * and a text cannot be recalled once delivered.
               */}
              <div className="space-y-2 text-sm">
                {internationalCount > 0 ? (
                  <p>
                    {internationalCount} international{' '}
                    {internationalCount === 1 ? 'number is' : 'numbers are'} included. International
                    delivery rates may differ.
                  </p>
                ) : null}
                <p>
                  This will spend about{' '}
                  <strong className="text-foreground">{estimate.totalUnits} SMS units</strong> and
                  cannot be undone.
                </p>
                {/*
                 * Restated here because the sender is chosen near the top of a
                 * long screen and is easy to leave on the wrong value while
                 * concentrating on the audience filters further down. This is
                 * the last point at which it can be corrected.
                 */}
                {sender ? (
                  <p>
                    Recipients will see it from{' '}
                    <strong className="text-foreground">{sender}</strong>.
                  </p>
                ) : null}
                {preview.data?.description.length ? (
                  <p className="text-muted-foreground">{preview.data.description.join(' · ')}</p>
                ) : null}
                {status.dryRun ? (
                  <p className="font-medium text-foreground">
                    Dry-run mode: this will be recorded but no texts will actually be sent.
                  </p>
                ) : null}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button disabled={send.isPending} onClick={() => send.mutate()}>
              {send.isPending ? 'Sending…' : status.dryRun ? 'Run dry' : 'Send now'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** The resolved audience: a count, a sample, and every exclusion named. */
function Audience({
  preview,
  loading,
  message,
}: {
  preview: Awaited<ReturnType<typeof previewSegment>> | undefined
  loading: boolean
  message: string
}) {
  if (loading || !preview) {
    return (
      <div className="mt-6 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
        Working out who matches…
      </div>
    )
  }

  const { matched, recipients, excluded, possibleMinors, missingFamilyName, namedNotMatched } =
    preview
  const usesLastName = message.includes('{lastname}')
  const international = recipients.filter((r) => !r.phoneE164.startsWith('+233'))

  return (
    <div className="mt-6 rounded-xl border bg-card p-5">
      <div className="flex items-center gap-2">
        <Users className="size-5 text-muted-foreground" />
        <h2 className="font-display text-xl font-light">{recipients.length} will receive this</h2>
      </div>

      <p className="mt-2 text-sm text-muted-foreground">
        {matched} {matched === 1 ? 'person matches' : 'people match'} these filters.
      </p>

      {international.length > 0 ? (
        <details className="mt-3 rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-medium">
            {international.length} international {international.length === 1 ? 'number' : 'numbers'}{' '}
            included
          </summary>
          <p className="mt-2 text-muted-foreground">International delivery rates may differ.</p>
          <ul className="mt-2 space-y-1">
            {international.map((recipient) => (
              <li key={recipient.memberId}>
                {recipient.displayName} · {recipient.phoneE164}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {/*
       * Named people the filters then dropped, called out before the ordinary
       * exclusions and by name.
       *
       * This is the one exclusion the sender can be certain is a mistake:
       * they typed a name, so they believe that person is included. The usual
       * cause is the default `active` status filter against someone marked
       * inactive or relocated. Left silent, the count would simply be one
       * lower than the selection and nobody would notice which name went.
       */}
      {namedNotMatched.length > 0 ? (
        <div className="mt-3 rounded-lg border border-dashed p-3">
          <p className="text-sm font-medium">
            {namedNotMatched.length === 1
              ? 'One person you named will NOT receive this'
              : `${namedNotMatched.length} people you named will NOT receive this`}
          </p>
          <ul className="mt-1.5 space-y-1 text-sm text-muted-foreground">
            {namedNotMatched.map((person) => (
              <li key={person.memberId}>
                {person.displayName}
                {person.status === 'active'
                  ? ' — excluded by the other filters'
                  : ` — marked ${person.status}`}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            Naming someone narrows the audience rather than overriding it. Set the filters above
            back to “any” — including Membership stage and Cell — to reach them.
          </p>
        </div>
      ) : null}

      {/*
       * Exclusions are listed, never netted off silently. "841 recipients"
       * with no mention of the other 69 is how a roster gap becomes permanent:
       * nobody ever learns the numbers are missing.
       */}
      {excluded.noPhone > 0 || excluded.sharedHandset > 0 ? (
        <ul className="mt-3 space-y-1.5 text-sm">
          {excluded.noPhone > 0 ? (
            <li className="flex gap-2">
              <span className="tabular-nums font-medium">{excluded.noPhone}</span>
              <span className="text-muted-foreground">
                cannot be reached — no phone number on record.{' '}
                <Link to="/members" className="underline underline-offset-2">
                  Add their numbers
                </Link>
              </span>
            </li>
          ) : null}
          {excluded.sharedHandset > 0 ? (
            <li className="flex gap-2">
              <span className="tabular-nums font-medium">{excluded.sharedHandset}</span>
              <span className="text-muted-foreground">
                share a handset with someone else on this list, so that phone gets one message
                rather than several.
              </span>
            </li>
          ) : null}
        </ul>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {possibleMinors > 0 ? (
          <Badge variant="outline" className="gap-1.5">
            <AlertTriangle className="size-3.5" />
            May include {possibleMinors} under 18
          </Badge>
        ) : null}
        {usesLastName && missingFamilyName > 0 ? (
          <Badge variant="outline">{missingFamilyName} have no surname on record</Badge>
        ) : null}
      </div>

      {usesLastName && missingFamilyName > 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Your message uses <code>{'{lastname}'}</code>, which will render as nothing for those
          people — the greeting will read with a gap.
        </p>
      ) : null}

      {recipients.length > 0 ? (
        <div className="mt-4">
          <p className="text-xs tracking-wide text-muted-foreground uppercase">Sample</p>
          <p className="mt-1.5 text-sm">
            {preview.sample.map((r) => r.displayName).join(', ')}
            {recipients.length > preview.sample.length
              ? ` and ${recipients.length - preview.sample.length} more`
              : ''}
          </p>
        </div>
      ) : null}
    </div>
  )
}
