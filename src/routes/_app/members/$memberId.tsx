import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { ChevronLeft, Pencil } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { MONTHS, type MemberFormValues, MemberForm } from '@/components/member-form'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatPhoneForDisplay } from '@/lib/phone'
import { memberQueryOptions, membersQueryOptions, updateMember } from '@/lib/server/members'

export const Route = createFileRoute('/_app/members/$memberId')({
  loader: async ({ context, params }) => {
    await Promise.all([
      context.queryClient.query(memberQueryOptions(params.memberId)),
      context.queryClient.query(membersQueryOptions),
    ])
  },
  component: MemberDetailPage,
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
            canSeeContacts={list.canSeeContacts}
            submitLabel="Save changes"
            pending={mutation.isPending}
            onSubmit={(values) => mutation.mutate(values)}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : (
        <dl className="mt-8 divide-y rounded-xl border bg-card">
          <Row label="Cell" value={member.cellName} />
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
            <>
              <Row
                label="Phone"
                value={member.phoneE164 ? formatPhoneForDisplay(member.phoneE164) : null}
              />
              <Row label="Address" value={member.residentialAddress} />
            </>
          ) : null}
          <Row label="Invited by" value={member.invitedByText} />
          <Row label="Notes" value={member.notes} />
          <Row label="Record source" value={member.source.replace(/_/g, ' ')} />
        </dl>
      )}

      {!editing ? (
        <p className="mt-4 text-xs text-muted-foreground">
          Attendance history will appear here once services are being recorded.
        </p>
      ) : null}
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
