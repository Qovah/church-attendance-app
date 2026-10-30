import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, notFound } from '@tanstack/react-router'
import { ChevronLeft, Pencil } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { MONTHS, type MemberFormValues, MemberForm } from '@/components/member-form'
import { RouteNotFound } from '@/components/route-states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { isRecordGone } from '@/lib/errors'
import { formatPhoneForDisplay } from '@/lib/phone'
import { formatServiceDate } from '@/lib/dates'
import { memberQueryOptions, membersQueryOptions } from '@/lib/queries/members'
import { memberHistoryQueryOptions } from '@/lib/queries/reports'
import { updateMember } from '@/lib/server/members'

export const Route = createFileRoute('/_app/members/$memberId')({
  loader: async ({ context, params }) => {
    try {
      await Promise.all([
        context.queryClient.query(memberQueryOptions(params.memberId)),
        context.queryClient.query(membersQueryOptions),
      ])
    } catch (error) {
      /*
       * A deleted or merged-away member is a 404, not a fault. Links to member
       * records get shared in WhatsApp and kept for weeks, and merging
       * duplicates is routine here — so this is an ordinary outcome, and it
       * should read like one.
       */
      if (isRecordGone(error)) throw notFound()
      throw error
    }
  },
  component: MemberDetailPage,
  notFoundComponent: () => <RouteNotFound what="That member" />,
})

const STAGE_LABELS: Record<string, string> = {
  first_timer: 'First timer',
  visitor: 'Visitor',
  regular: 'Regular',
  member: 'Member',
}

function MemberDetailPage() {
  const { memberId } = Route.useParams()
  const { data: member } = useSuspenseQuery(memberQueryOptions(memberId))
  const { data: list } = useSuspenseQuery(membersQueryOptions)
  const queryClient = useQueryClient()

  const [editing, setEditing] = useState(false)

  const mutation = useMutation({
    mutationFn: (values: MemberFormValues) => updateMember({ data: { ...values, id: memberId } }),
    onSuccess: async () => {
      toast.success('Saved')
      await queryClient.invalidateQueries({ queryKey: ['member', memberId] })
      await queryClient.invalidateQueries({ queryKey: ['members'] })
      setEditing(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const initial: MemberFormValues = {
    displayName: member.displayName,
    gender: member.gender,
    maritalStatus: member.maritalStatus as MemberFormValues['maritalStatus'],
    membershipStage: member.membershipStage as MemberFormValues['membershipStage'],
    status: member.status as MemberFormValues['status'],
    birthMonth: member.birthMonth,
    cellId: member.cellId,
    ministryIds: member.ministries.map((m) => m.id),
    phone: member.phoneE164,
    residentialAddress: member.residentialAddress,
    notes: member.notes,
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-5 py-8 pb-28 sm:px-8 lg:pb-12">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link to="/members">
          <ChevronLeft className="size-4" />
          Members
        </Link>
      </Button>

      <header className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-3xl font-light">{member.displayName}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{STAGE_LABELS[member.membershipStage]}</Badge>
            {member.status !== 'active' ? <Badge variant="outline">{member.status}</Badge> : null}
            <span className="text-sm text-muted-foreground">{member.cellName ?? 'No cell'}</span>
          </div>
        </div>
        {!editing ? (
          <Button onClick={() => setEditing(true)}>
            <Pencil className="size-4" />
            Edit
          </Button>
        ) : null}
      </header>

      {editing ? (
        <div className="mt-8">
          <MemberForm
            initial={initial}
            cells={list.cells}
            ministries={list.ministries}
            canSeeContacts={list.canSeeContacts}
            canSeeAddress={list.canSeeAddress}
            submitLabel="Save changes"
            pending={mutation.isPending}
            onSubmit={(values) => mutation.mutate(values)}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : (
        <dl className="mt-8 divide-y rounded-xl border bg-card">
          <Row label="Cell" value={member.cellName} />
          <Row
            label="Ministry"
            value={
              member.ministries.length > 0 ? member.ministries.map((m) => m.name).join(', ') : null
            }
          />
          <Row label="Gender" value={member.gender} />
          <Row label="Marital status" value={member.maritalStatus} />
          <Row
            label="Birth month"
            value={member.birthMonth ? (MONTHS[member.birthMonth - 1] ?? null) : null}
          />
          {/*
           * The age bracket is shown exactly as it was reported and never
           * turned into an age: the brackets overlap between form versions,
           * and a bracket rots as the person ages.
           */}
          <Row label="Age group (as reported)" value={member.ageGroupReported} />
          {list.canSeeContacts ? (
            <Row
              label="Phone"
              value={member.phoneE164 ? formatPhoneForDisplay(member.phoneE164) : null}
            />
          ) : null}
          {list.canSeeAddress ? <Row label="Address" value={member.residentialAddress} /> : null}
          <Row label="Invited by" value={member.invitedByText} />
          <Row label="Notes" value={member.notes} />
          <Row label="Record source" value={member.source.replace(/_/g, ' ')} />
        </dl>
      )}

      {!editing ? <AttendanceHistory memberId={memberId} /> : null}
    </div>
  )
}

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3">
      <dt className="w-44 shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd className={value ? 'text-sm' : 'text-sm text-muted-foreground/60'}>
        {value ?? 'Not recorded'}
      </dd>
    </div>
  )
}

/**
 * One person's attendance.
 *
 * Only ever shows services closed on or after the day they joined, so the
 * rate is not diluted by gatherings they could not have attended. A member
 * with no history yet gets told why rather than shown an empty box.
 *
 * `useQuery`, not suspense: a member record should still open if the history
 * query fails, because the record is what someone came for.
 */
function AttendanceHistory({ memberId }: { memberId: string }) {
  const { data, error, isPending } = useQuery({
    ...memberHistoryQueryOptions(memberId),
    retry: false,
  })

  if (isPending) {
    return <p className="mt-8 text-sm text-muted-foreground">Loading attendance…</p>
  }
  if (error || !data) return null

  if (data.entries.length === 0) {
    return (
      <p className="mt-8 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
        No closed gatherings since this person joined, so there is nothing to show yet.
      </p>
    )
  }

  const rate = data.rate === null ? null : Math.round(data.rate * 100)

  return (
    <section className="mt-10">
      <h2 className="font-display text-2xl font-light">Attendance</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Came to {data.attendedCount} of the last {data.eligibleCount} closed{' '}
        {data.eligibleCount === 1 ? 'gathering' : 'gatherings'}
        {rate === null ? '' : ` · ${rate}%`}
        {data.currentStreakMissed > 0
          ? ` · missed the last ${data.currentStreakMissed} that count toward follow-up`
          : ''}
        .
      </p>

      {/*
       * Newest first, and present/absent is carried by a filled vs hollow dot
       * AND the words — never by colour alone.
       */}
      <ul className="mt-4 divide-y rounded-xl border bg-card">
        {data.entries.slice(0, 16).map((e) => (
          <li key={e.serviceId} className="flex items-center gap-3 px-4 py-2.5">
            <span
              aria-hidden
              className={`size-2.5 shrink-0 rounded-full ${
                e.present ? 'bg-primary' : 'border border-muted-foreground/40 bg-transparent'
              }`}
            />
            <span className="min-w-0 flex-1 truncate text-sm">
              {e.typeName}
              <span className="ml-2 text-xs text-muted-foreground">
                {formatServiceDate(e.date)}
              </span>
            </span>
            <span className={`text-xs ${e.present ? 'font-medium' : 'text-muted-foreground'}`}>
              {e.present ? 'Present' : 'Absent'}
            </span>
          </li>
        ))}
      </ul>

      {data.entries.length > 16 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Showing the most recent 16 of {data.entries.length}.
        </p>
      ) : null}
    </section>
  )
}
