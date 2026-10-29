import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Check, PartyPopper, Users2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { decideDuplicate, duplicatesQueryOptions } from '@/lib/server/duplicates'
import { formatPhoneForDisplay } from '@/lib/phone'

export const Route = createFileRoute('/_app/duplicates')({
  loader: ({ context }) => context.queryClient.query(duplicatesQueryOptions),
  component: DuplicatesPage,
})

const MONTHS = [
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

type Person = {
  id: string
  displayName: string
  gender: string | null
  birthMonth: number | null
  maritalStatus: string | null
  ageGroupReported: string | null
  phoneE164: string | null
  phoneRaw: string | null
  whatsappE164: string | null
  residentialAddress: string | null
  membershipStage: string
  joinedAt: string | null
  invitedByText: string | null
}

function DuplicatesPage() {
  const { data } = useSuspenseQuery(duplicatesQueryOptions)
  const queryClient = useQueryClient()
  const [index, setIndex] = useState(0)

  const decide = useMutation({
    mutationFn: (input: { candidateId: string; decision: 'merge' | 'distinct'; keepId?: string }) =>
      decideDuplicate({ data: input }),
    onSuccess: async (result) => {
      toast.success(result.merged ? 'Records merged' : 'Kept as separate people', {
        description: result.merged
          ? 'Nothing was deleted — the merge is recorded and can be undone.'
          : undefined,
      })
      await queryClient.invalidateQueries({ queryKey: ['duplicates'] })
      await queryClient.invalidateQueries({ queryKey: ['roster-health'] })
      setIndex(0)
    },
    onError: (error: Error) => toast.error(error.message),
  })

  const candidates = data.candidates
  const current = candidates[Math.min(index, candidates.length - 1)]

  if (!current) {
    return (
      <div className="mx-auto max-w-lg py-16 text-center">
        <PartyPopper className="mx-auto size-10 text-accent" />
        <h1 className="mt-5 font-display text-3xl font-light">No duplicates left to review</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          Every suspected pair has been decided. New ones will appear here if an import or a
          registration creates another possible match.
        </p>
      </div>
    )
  }

  const a = current.a as unknown as Person
  const b = current.b as unknown as Person
  const confidence =
    current.score >= 0.8
      ? 'Very likely the same person'
      : current.score >= 0.62
        ? 'Probably the same person'
        : 'Possibly the same person'

  return (
    <div className="mx-auto max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[11px] tracking-[0.24em] text-muted-foreground uppercase">
            Duplicate review
          </p>
          <h1 className="mt-2 font-display text-4xl font-light">Are these the same person?</h1>
        </div>
        <p className="text-sm text-muted-foreground tabular-nums">
          {candidates.length} left to review
        </p>
      </header>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        <span
          className={`rounded-full px-3 py-1 text-xs font-medium ${
            current.score >= 0.8
              ? 'bg-accent/20 text-accent-foreground'
              : 'bg-muted text-muted-foreground'
          }`}
        >
          {confidence}
        </span>
        {current.reasons.map((reason) => (
          <span
            key={reason}
            className={`rounded-full border px-3 py-1 text-xs ${
              reason.startsWith('DIFFERENT')
                ? 'border-destructive/40 bg-destructive/10 text-destructive'
                : 'border-border text-muted-foreground'
            }`}
          >
            {reason}
          </span>
        ))}
      </div>

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <PersonCard
          person={a}
          other={b}
          busy={decide.isPending}
          onKeep={() => decide.mutate({ candidateId: current.id, decision: 'merge', keepId: a.id })}
        />
        <PersonCard
          person={b}
          other={a}
          busy={decide.isPending}
          onKeep={() => decide.mutate({ candidateId: current.id, decision: 'merge', keepId: b.id })}
        />
      </div>

      <div className="mt-6 flex flex-col gap-3 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <Users2 className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <p className="text-sm leading-relaxed text-muted-foreground">
            Families often share one phone, so a shared number alone does{' '}
            <span className="font-medium text-foreground">not</span> mean one person.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="outline"
            disabled={decide.isPending}
            onClick={() => decide.mutate({ candidateId: current.id, decision: 'distinct' })}
            className="h-11"
          >
            Different people
          </Button>
          <Button
            variant="ghost"
            disabled={decide.isPending || candidates.length < 2}
            onClick={() => setIndex((i) => (i + 1) % candidates.length)}
            className="h-11"
          >
            Skip for now
          </Button>
        </div>
      </div>
    </div>
  )
}

function PersonCard({
  person,
  other,
  busy,
  onKeep,
}: {
  person: Person
  other: Person
  busy: boolean
  onKeep: () => void
}) {
  const rows: { label: string; value: string | null; differs: boolean }[] = [
    {
      label: 'Phone',
      value: formatPhoneForDisplay(person.phoneE164) || null,
      differs: person.phoneE164 !== other.phoneE164,
    },
    {
      label: 'WhatsApp',
      value: formatPhoneForDisplay(person.whatsappE164) || null,
      differs: person.whatsappE164 !== other.whatsappE164,
    },
    {
      label: 'Gender',
      value: person.gender ? cap(person.gender) : null,
      differs: person.gender !== other.gender,
    },
    {
      label: 'Birth month',
      value: person.birthMonth ? (MONTHS[person.birthMonth] ?? null) : null,
      differs: person.birthMonth !== other.birthMonth,
    },
    {
      label: 'Age group',
      value: person.ageGroupReported,
      differs: person.ageGroupReported !== other.ageGroupReported,
    },
    {
      label: 'Marital status',
      value: person.maritalStatus ? cap(person.maritalStatus) : null,
      differs: person.maritalStatus !== other.maritalStatus,
    },
    {
      label: 'Address',
      value: person.residentialAddress,
      differs: person.residentialAddress !== other.residentialAddress,
    },
    {
      label: 'Invited by',
      value: person.invitedByText,
      differs: person.invitedByText !== other.invitedByText,
    },
    { label: 'Registered', value: person.joinedAt, differs: person.joinedAt !== other.joinedAt },
  ]

  const fieldCount = rows.filter((r) => r.value).length

  return (
    <article className="flex flex-col rounded-xl border border-border bg-card p-5">
      <header>
        <h2 className="font-display text-2xl leading-tight font-light">{person.displayName}</h2>
        <p className="mt-1.5 text-xs text-muted-foreground">
          {fieldCount} of {rows.length} details recorded
          {person.phoneRaw && person.phoneRaw !== formatPhoneForDisplay(person.phoneE164)
            ? ` · originally typed “${person.phoneRaw}”`
            : ''}
        </p>
      </header>

      <dl className="mt-4 flex-1 space-y-2.5 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="flex gap-3">
            <dt className="w-28 shrink-0 text-xs text-muted-foreground">{row.label}</dt>
            <dd
              className={
                row.value
                  ? row.differs
                    ? 'font-medium text-foreground'
                    : 'text-foreground'
                  : 'text-muted-foreground/50'
              }
            >
              {row.value ?? '—'}
              {row.value && row.differs ? (
                <span className="ml-2 align-middle text-[10px] tracking-wide text-accent-foreground/70 uppercase">
                  differs
                </span>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>

      <Button onClick={onKeep} disabled={busy} className="mt-5 h-12 w-full">
        <Check className="size-4" />
        Keep this one
      </Button>
      <p className="mt-2 text-center text-[11px] text-muted-foreground">
        Merges the other into this record
      </p>
    </article>
  )
}

function cap(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
