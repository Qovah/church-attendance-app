import { BackLink } from '@/components/back-link'
/**
 * Automated birthday messages.
 *
 * The screen is built around the kill switch, not around the message. Anything
 * that texts people without being asked needs one obvious place to turn it off
 * that a non-developer can find (DECISIONS.md §3) — so the switch is the first
 * control, the daily cap sits beside it, and today's list is shown underneath
 * so it is clear what the switch is about to do.
 */
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { AlertTriangle, CakeSlice, ChevronLeft, Send } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { birthdayAutomationQueryOptions } from '@/lib/queries/campaigns'
import { sendBirthdayGreetingsNow, setBirthdayAutomation } from '@/lib/server/birthdays'

export const Route = createFileRoute('/_app/sms/birthdays')({
  loader: ({ context }) => context.queryClient.query(birthdayAutomationQueryOptions),
  component: BirthdayAutomationPage,
})

function BirthdayAutomationPage() {
  const { data } = useSuspenseQuery(birthdayAutomationQueryOptions)
  const queryClient = useQueryClient()

  const [template, setTemplate] = useState(data.template)
  const [cap, setCap] = useState(String(data.dailyCap))
  const [hour, setHour] = useState(String(data.sendHour))

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['birthday-automation'] })

  const save = useMutation({
    mutationFn: (next: {
      enabled: boolean
      dailyCap: number
      sendHour: number
      template: string
    }) => setBirthdayAutomation({ data: next }),
    onSuccess: async (_result, next) => {
      toast.success(
        next.enabled ? 'Birthday messages are on' : 'Birthday messages are off — nothing will send',
      )
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const runNow = useMutation({
    mutationFn: () => sendBirthdayGreetingsNow({ data: { on: null } }),
    onSuccess: async (result) => {
      if (result.skipped) {
        toast.error(result.skipped)
      } else {
        toast.success(
          `${result.sent} sent${result.failed > 0 ? `, ${result.failed} failed` : ''}${
            result.alreadyGreeted > 0 ? `, ${result.alreadyGreeted} already greeted` : ''
          }.`,
        )
      }
      if (result.overCap > 0) {
        toast.warning(`${result.overCap} held back by the daily cap of ${data.dailyCap}.`)
      }
      await refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const ungreetedToday = data.today.filter((t) => !t.greeted).length

  return (
    <div className="mx-auto w-full max-w-3xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/sms">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <header className="mt-4">
        <h1 className="font-display text-3xl font-light">Birthday messages</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          One text, on the day, to anybody whose birthday we know the day of. A month on its own is
          not enough. Nobody is ever texted twice for the same year, even if the job runs twice.
        </p>
      </header>

      {/* The switch, first and unmissable. */}
      <section className="mt-6 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-sm font-medium">
              {data.enabled ? 'Sending automatically' : 'Switched off'}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {data.enabled
                ? `The daily job sends these at ${String(data.sendHour).padStart(2, '0')}:00 Accra time, without anyone pressing anything.`
                : 'Nothing is sent on its own. You can still send today’s by hand below.'}
            </p>
          </div>
          <Button
            variant={data.enabled ? 'outline' : 'default'}
            disabled={save.isPending}
            onClick={() =>
              save.mutate({
                enabled: !data.enabled,
                dailyCap: Number(cap) || data.dailyCap,
                sendHour: Number(hour),
                template,
              })
            }
          >
            {data.enabled ? 'Turn off' : 'Turn on'}
          </Button>
        </div>

        {!data.smsConfigured ? (
          <p className="mt-4 flex items-start gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            SMS is not configured{data.smsReason ? ` (${data.smsReason})` : ''}, so no message can
            leave — a run will report that it sent nothing rather than pretend. Turning this on now
            is harmless, and it will start working when SMS does.
          </p>
        ) : null}
      </section>

      <section className="mt-5 rounded-xl border bg-card p-5">
        <h2 className="text-sm font-medium">The message</h2>
        <textarea
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          rows={3}
          className="mt-3 w-full rounded-lg border bg-background p-3 text-sm"
          aria-label="Birthday message"
        />
        <p className="mt-2 text-xs text-muted-foreground">
          <code>{'{firstname}'}</code> is replaced with their first name. {template.length}{' '}
          characters.
        </p>

        <div className="mt-5 max-w-xs space-y-2">
          <Label htmlFor="hour">Send at</Label>
          <select
            id="hour"
            value={hour}
            onChange={(e) => setHour(e.target.value)}
            className="h-11 w-full rounded-lg border bg-background px-3 text-sm"
          >
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={String(h)}>
                {String(h).padStart(2, '0')}:00
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">
            Accra time. The job checks every hour and sends only on this one, so changing it here
            takes effect the same day — no deploy needed.
          </p>
        </div>

        <div className="mt-5 max-w-xs space-y-2">
          <Label htmlFor="cap">Most messages per day</Label>
          <Input
            id="cap"
            type="number"
            min={1}
            max={500}
            value={cap}
            onChange={(e) => setCap(e.target.value)}
            className="h-11"
          />
          <p className="text-xs text-muted-foreground">
            A safety limit, not a target. A normal day here is one or two birthdays, so a run that
            hits this number means something is wrong with the dates — anybody over it is reported,
            never dropped quietly.
          </p>
        </div>

        <Button
          className="mt-5"
          variant="outline"
          disabled={save.isPending}
          onClick={() =>
            save.mutate({
              enabled: data.enabled,
              dailyCap: Number(cap) || 1,
              sendHour: Number(hour),
              template,
            })
          }
        >
          {save.isPending ? 'Saving…' : 'Save message and limit'}
        </Button>
      </section>

      {/* Today. */}
      <section className="mt-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="font-display text-2xl font-light">Birthdays today</h2>
          {ungreetedToday > 0 ? (
            <Button variant="outline" disabled={runNow.isPending} onClick={() => runNow.mutate()}>
              <Send className="size-4" />
              {runNow.isPending ? 'Sending…' : `Send now (${ungreetedToday})`}
            </Button>
          ) : null}
        </div>

        {data.today.length === 0 ? (
          <p className="mt-3 flex items-center gap-3 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
            <CakeSlice className="size-4 shrink-0 text-accent" />
            Nobody has a birthday today. {data.withDate} active{' '}
            {data.withDate === 1 ? 'member has' : 'members have'} a day and month recorded so far —{' '}
            <Link to="/reports/missing-birthdays" className="underline underline-offset-4">
              collect more
            </Link>
            .
          </p>
        ) : (
          <ul className="mt-3 divide-y rounded-xl border bg-card">
            {data.today.map((row) => (
              <li key={row.id} className="flex items-center gap-3 px-4 py-3">
                <Link
                  to="/members/$memberId"
                  params={{ memberId: row.id }}
                  className="min-w-0 flex-1 truncate text-sm font-medium underline-offset-4 hover:underline"
                >
                  {row.displayName}
                </Link>
                <span className="text-xs text-muted-foreground">{row.cellName ?? 'No cell'}</span>
                {row.greeted ? <Badge variant="outline">Greeted</Badge> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.recent.length > 0 ? (
        <section className="mt-8">
          <h2 className="font-display text-2xl font-light">Recently sent</h2>
          <ul className="mt-3 divide-y rounded-xl border bg-card">
            {data.recent.map((row) => (
              <li
                key={`${row.memberId}-${row.birthdayOn}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
              >
                <span className="min-w-0 flex-1 truncate text-sm">
                  {row.displayName ?? 'Deleted member'}
                </span>
                <span className="text-xs text-muted-foreground">{row.birthdayOn}</span>
                {/*
                 * A failure is badged rather than hidden, because the fix is
                 * manual: the row is kept so the job cannot retry and
                 * double-text, which means a human has to decide.
                 */}
                {row.status === 'sent' ? null : (
                  <Badge variant={row.status === 'failed' ? 'destructive' : 'outline'}>
                    {row.status === 'failed' ? (row.error ?? 'Failed') : 'No phone number'}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
