import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Check, PartyPopper, Pencil, Trash2, TriangleAlert, Users2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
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
import { sessionQueryOptions } from '@/lib/queries/session'
import { duplicatesQueryOptions } from '@/lib/queries/duplicates'
import {
  decideDuplicate,
  deleteMemberPermanently,
  fetchDeletionImpact,
} from '@/lib/server/duplicates'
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
  birthDay: number | null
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

  const { data: session } = useSuspenseQuery(sessionQueryOptions)
  /** Which record the reviewer is working through field by field, if any. */
  const [reviewing, setReviewing] = useState<string | null>(null)
  /** Which record they are about to delete outright, if any. */
  const [deleting, setDeleting] = useState<string | null>(null)

  const mayDelete = session.permissions.includes('members.delete')

  const decide = useMutation({
    mutationFn: (input: {
      candidateId: string
      decision: 'merge' | 'distinct'
      keepId?: string
      choices?: Record<string, string | null>
    }) => decideDuplicate({ data: input }),
    onSuccess: async (result) => {
      toast.success(result.merged ? 'Records merged' : 'Kept as separate people', {
        description: result.merged
          ? 'Nothing was deleted — the merge is recorded and can be undone.'
          : undefined,
      })
      await queryClient.invalidateQueries({ queryKey: ['duplicates'] })
      await queryClient.invalidateQueries({ queryKey: ['roster-health'] })
      setReviewing(null)
      setIndex(0)
    },
    onError: (error: Error) => toast.error(error.message),
  })

  const destroy = useMutation({
    mutationFn: (input: { memberId: string; candidateId: string }) =>
      deleteMemberPermanently({ data: input }),
    onSuccess: async (result) => {
      toast.success('Record deleted', {
        description:
          result.attendanceRowsRemoved > 0
            ? `${result.attendanceRowsRemoved} attendance ${result.attendanceRowsRemoved === 1 ? 'record' : 'records'} went with it. The deleted details are in the activity log.`
            : 'The deleted details are in the activity log.',
      })
      await queryClient.invalidateQueries({ queryKey: ['duplicates'] })
      await queryClient.invalidateQueries({ queryKey: ['roster-health'] })
      await queryClient.invalidateQueries({ queryKey: ['members'] })
      setDeleting(null)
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
            current.score >= 0.8 ? 'bg-accent/10 text-accent' : 'bg-muted text-muted-foreground'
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
          busy={decide.isPending || destroy.isPending}
          mayDelete={mayDelete}
          onKeep={() => decide.mutate({ candidateId: current.id, decision: 'merge', keepId: a.id })}
          onReview={() => setReviewing(a.id)}
          onDelete={() => setDeleting(a.id)}
        />
        <PersonCard
          person={b}
          other={a}
          busy={decide.isPending || destroy.isPending}
          mayDelete={mayDelete}
          onKeep={() => decide.mutate({ candidateId: current.id, decision: 'merge', keepId: b.id })}
          onReview={() => setReviewing(b.id)}
          onDelete={() => setDeleting(b.id)}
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

      {reviewing ? (
        <ReviewDialog
          keep={reviewing === a.id ? a : b}
          drop={reviewing === a.id ? b : a}
          pending={decide.isPending}
          onCancel={() => setReviewing(null)}
          onConfirm={(choices) =>
            decide.mutate({
              candidateId: current.id,
              decision: 'merge',
              keepId: reviewing,
              choices,
            })
          }
        />
      ) : null}

      {deleting ? (
        <DeleteDialog
          memberId={deleting}
          name={deleting === a.id ? a.displayName : b.displayName}
          pending={destroy.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => destroy.mutate({ memberId: deleting, candidateId: current.id })}
        />
      ) : null}
    </div>
  )
}

function PersonCard({
  person,
  other,
  busy,
  mayDelete,
  onKeep,
  onReview,
  onDelete,
}: {
  person: Person
  other: Person
  busy: boolean
  mayDelete: boolean
  onKeep: () => void
  onReview: () => void
  onDelete: () => void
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
      label: 'Birthday',
      /*
       * Shown with the day when there is one. Two records for the same person
       * often differ by one having collected the day and the other not, and a
       * month-only comparison hides exactly that difference.
       */
      value: birthdayText(person),
      differs: birthdayText(person) !== birthdayText(other),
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
                <span className="ml-2 align-middle text-[10px] tracking-wide text-accent/80 uppercase">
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

      {/*
       * The two ways out of "neither of these is quite right": fix the
       * fields as part of the merge, or get rid of a row that should not
       * exist at all. Both are secondary to the one-click merge above,
       * which is what most pairs need.
       */}
      <div className="mt-3 flex gap-2">
        <Button variant="outline" size="sm" onClick={onReview} disabled={busy} className="flex-1">
          <Pencil className="size-3.5" />
          Keep &amp; fix fields
        </Button>
        {mayDelete ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={onDelete}
            disabled={busy}
            className="flex-1 text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
            Delete this one
          </Button>
        ) : null}
      </div>
    </article>
  )
}

/** "14 March", or just "March" where only the month was ever collected. */
function birthdayText(person: {
  birthMonth: number | null
  birthDay: number | null
}): string | null {
  if (person.birthMonth === null) return null
  const month = MONTHS[person.birthMonth - 1] ?? null
  if (month === null) return null
  return person.birthDay === null ? month : `${person.birthDay} ${month}`
}

function cap(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

/** The fields a reviewer may type over. Mirrors EDITABLE_FIELDS on the server. */
const EDITABLE: { key: string; label: string; of: (p: Person) => string | null }[] = [
  { key: 'displayName', label: 'Name', of: (p) => p.displayName },
  { key: 'phoneE164', label: 'Phone', of: (p) => p.phoneE164 },
  { key: 'whatsappE164', label: 'WhatsApp', of: (p) => p.whatsappE164 },
  { key: 'residentialAddress', label: 'Address', of: (p) => p.residentialAddress },
  { key: 'invitedByText', label: 'Invited by', of: (p) => p.invitedByText },
]

/**
 * Merge, but decide each field first.
 *
 * Starts from the surviving record's values, offers the other record's where
 * they differ, and lets either be typed over — because the usual reason a
 * reviewer is here is that neither row is right: one name is in shouting
 * capitals, the other is misspelled.
 *
 * Only text fields are offered. Gender, birth month, marital status and the
 * dates are typed columns, so a free-text box for them could only fail at
 * save time; where those differ, choosing which record to keep is the honest
 * answer, and the note at the bottom says so.
 */
function ReviewDialog({
  keep,
  drop,
  pending,
  onCancel,
  onConfirm,
}: {
  keep: Person
  drop: Person
  pending: boolean
  onCancel: () => void
  onConfirm: (choices: Record<string, string | null>) => void
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(EDITABLE.map((f) => [f.key, f.of(keep) ?? f.of(drop) ?? ''])),
  )

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Keep {keep.displayName}, and fix the details</DialogTitle>
          <DialogDescription>
            The other record is merged into this one. Anything you change here is saved on the
            surviving record — you are not limited to what either row says.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {EDITABLE.map((field) => {
            const mine = field.of(keep)
            const theirs = field.of(drop)
            const differs = Boolean(theirs) && theirs !== mine
            return (
              <div key={field.key} className="space-y-1.5">
                <Label htmlFor={`f-${field.key}`}>{field.label}</Label>
                <Input
                  id={`f-${field.key}`}
                  value={values[field.key] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))}
                  className="h-11"
                />
                {differs ? (
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline underline-offset-4"
                    onClick={() => setValues((v) => ({ ...v, [field.key]: theirs ?? '' }))}
                  >
                    Use the other record&rsquo;s: {theirs}
                  </button>
                ) : null}
              </div>
            )
          })}

          <p className="rounded-lg border border-dashed p-3 text-xs leading-relaxed text-muted-foreground">
            Gender, birthday, marital status and dates are not editable here. Where those differ,
            keep the record that has them right — the other record&rsquo;s values are only copied in
            where this one has none.
          </p>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            disabled={pending || (values.displayName?.trim().length ?? 0) < 2}
            onClick={() =>
              onConfirm(
                Object.fromEntries(
                  EDITABLE.map((f) => {
                    const typed = values[f.key]?.trim()
                    return [f.key, typed ? typed : null]
                  }),
                ),
              )
            }
          >
            {pending ? 'Merging…' : 'Save and merge'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Permanent deletion, with the cascade shown before it happens.
 *
 * The impact is fetched rather than assumed, because the number that matters
 * — how many closed rolls this person is counted in — is not visible on the
 * card. Deleting somebody who was marked present at eleven services quietly
 * changes eleven published figures, and that has to be read before it is
 * done, not discovered afterwards.
 */
function DeleteDialog({
  memberId,
  name,
  pending,
  onCancel,
  onConfirm,
}: {
  memberId: string
  name: string
  pending: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const { data: impact, isPending } = useQuery({
    queryKey: ['deletion-impact', memberId],
    queryFn: () => fetchDeletionImpact({ data: { memberId } }),
  })

  const [typed, setTyped] = useState('')
  const confirmed = typed.trim().toLowerCase() === 'delete'

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {name} permanently?</DialogTitle>
          <DialogDescription>
            This removes the record from the database. It is not a merge and not reversible from
            inside the app.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          {isPending ? (
            <p className="text-sm text-muted-foreground">Checking what this would affect…</p>
          ) : impact && impact.attendanceRows > 0 ? (
            <p className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
              <span>
                Their <strong>{impact.attendanceRows}</strong> attendance{' '}
                {impact.attendanceRows === 1 ? 'record goes' : 'records go'} too
                {impact.closedRolls > 0 ? (
                  <>
                    , including <strong>{impact.closedRolls}</strong> closed{' '}
                    {impact.closedRolls === 1 ? 'roll' : 'rolls'} whose published figures will drop
                    by one
                  </>
                ) : null}
                . If you want to keep that history, merge instead.
              </span>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              They have no attendance history, so nothing else is affected.
            </p>
          )}

          <p className="text-xs leading-relaxed text-muted-foreground">
            The full record is written to the activity log first, so the details can be re-entered
            by hand. The attendance history cannot be.
          </p>

          <div className="space-y-1.5 pt-1">
            <Label htmlFor="confirm-delete">
              Type <span className="font-mono">delete</span> to confirm
            </Label>
            <Input
              id="confirm-delete"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="h-11"
              autoComplete="off"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={pending || !confirmed} onClick={onConfirm}>
            {pending ? 'Deleting…' : 'Delete permanently'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
