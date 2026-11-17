import { BackLink } from '@/components/back-link'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, notFound, useNavigate } from '@tanstack/react-router'
import { ChevronLeft, KeyRound, Pencil, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { type MemberFormValues, MemberForm } from '@/components/member-form'
import { MemberDeleteDialog } from '@/components/member-delete-dialog'
import { RouteNotFound } from '@/components/route-states'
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
import { DELIVERY_DESCRIPTIONS, DELIVERY_LABELS, type DeliveryChannel } from '@/lib/delivery'
import { educationLabel, employmentLabel } from '@/lib/employment'
import { isRecordGone } from '@/lib/errors'
import { formatPhoneForDisplay } from '@/lib/phone'
import { formatBirthday, formatServiceDate } from '@/lib/dates'
import {
  memberQueryOptions,
  membersQueryOptions,
  registrationServicesQueryOptions,
} from '@/lib/queries/members'
import { memberHistoryQueryOptions } from '@/lib/queries/reports'
import { sessionQueryOptions } from '@/lib/queries/session'
import { deliverySettingQueryOptions } from '@/lib/queries/users'
import { deleteMemberPermanently } from '@/lib/server/duplicates'
import { updateMember } from '@/lib/server/members'
import { grantMemberAccess } from '@/lib/server/users'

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
  const registrationServices = useQuery({ ...registrationServicesQueryOptions, enabled: editing })

  const mutation = useMutation({
    mutationFn: (values: MemberFormValues) => updateMember({ data: { ...values, id: memberId } }),
    onSuccess: async () => {
      toast.success('Saved')
      await queryClient.invalidateQueries({ queryKey: ['member', memberId] })
      await queryClient.invalidateQueries({ queryKey: ['members'] })
      await queryClient.invalidateQueries({ queryKey: ['report'] })
      setEditing(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const initial: MemberFormValues = {
    registrationServiceId: member.registrationServiceId,
    displayName: member.displayName,
    gender: member.gender,
    maritalStatus: member.maritalStatus as MemberFormValues['maritalStatus'],
    membershipStage: member.membershipStage as MemberFormValues['membershipStage'],
    status: member.status as MemberFormValues['status'],
    birthMonth: member.birthMonth,
    birthDay: member.birthDay,
    birthYear: member.birthYear,
    cellId: member.cellId,
    ministryIds: member.ministries.map((m) => m.id),
    phone: member.phoneE164,
    email: member.email,
    employmentStatus: member.employmentStatus as MemberFormValues['employmentStatus'],
    educationLevel: member.educationLevel as MemberFormValues['educationLevel'],
    jobTitle: member.jobTitle,
    industry: member.industry,
    businessType: member.businessType,
    skills: member.skills,
    otherStatus: member.otherStatus,
    residentialAddress: member.residentialAddress,
    notes: member.notes,
  }

  return (
    <div className="mx-auto w-full max-w-2xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink to="/members">
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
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
          {registrationServices.isError ? (
            <p role="alert" className="mb-4 text-sm text-destructive">
              {registrationServices.error.message}
            </p>
          ) : null}
          <MemberForm
            initial={initial}
            existingMemberId={memberId}
            registrationServices={registrationServices.data}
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
          {/*
           * One row, because it is one fact. A month on its own is still
           * worth showing — it is what most of the roster has — but it reads
           * as a half-answer rather than as a birthday, which it is.
           */}
          <Row label="Birthday" value={formatBirthday(member)} />
          {/*
           * The age bracket is shown exactly as it was reported and never
           * turned into an age: the brackets overlap between form versions,
           * and a bracket rots as the person ages. Kept visible but no longer
           * collected — a birth year answers the same question properly —
           * so it is only here for the ~1,000 records that have one.
           */}
          <Row label="Age group (as reported)" value={member.ageGroupReported} />

          <Row label="Employment" value={employmentLabel(member.employmentStatus)} />
          <Row label="Level of education" value={educationLabel(member.educationLevel)} />
          <Row label="Job title" value={member.jobTitle} />
          <Row label="Industry" value={member.industry} />
          <Row label="Business or services" value={member.businessType} />
          <Row label="Skills" value={member.skills} />
          <Row label="What they do" value={member.otherStatus} />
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

      {!editing ? (
        <>
          <AppAccess
            memberId={memberId}
            name={member.displayName}
            hasLogin={member.hasLogin}
            hasPhone={member.phoneE164 !== null}
            hasEmail={member.email !== null}
          />
          <AttendanceHistory memberId={memberId} />
          <DangerZone memberId={memberId} name={member.displayName} />
        </>
      ) : null}
    </div>
  )
}

/**
 * "Give access" — create a login for this member.
 *
 * Separate from being named a cell leader, on purpose and by decision
 * (DECISIONS.md §2): a leader is a fact about the church, an account is a fact
 * about the app, and an account can read member data including minors. So it
 * is one deliberate act per person, behind `user:manage`.
 *
 * The capability check here only decides whether to draw the button. The
 * server function re-checks it, because every server function is a publicly
 * POST-able endpoint and a route guard is UX (CLAUDE.md §2).
 */
function AppAccess({
  memberId,
  name,
  hasLogin,
  hasPhone,
  hasEmail,
}: {
  memberId: string
  name: string
  hasLogin: boolean
  hasPhone: boolean
  hasEmail: boolean
}) {
  const { data: session } = useSuspenseQuery(sessionQueryOptions)
  const { data: defaults } = useQuery(deliverySettingQueryOptions)
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  /*
   * Null until the dialog opens, then the saved default — which is why the
   * dialog cannot be rendered before the setting has loaded. Picking a channel
   * here only overrides it for this one grant.
   */
  const [channel, setChannel] = useState<DeliveryChannel | null>(null)
  const [granted, setGranted] = useState<{
    delivery: DeliveryChannel
    password: string | null
    sendError: string | null
    fallbackReason: string | null
    identifier: string
  } | null>(null)

  const grant = useMutation({
    mutationFn: () => grantMemberAccess({ data: { memberId, channel } }),
    onSuccess: async (result) => {
      setConfirming(false)
      setGranted({
        delivery: result.delivery,
        password: result.password,
        sendError: result.sendError,
        fallbackReason: result.fallbackReason,
        identifier: result.identifier,
      })
      await queryClient.invalidateQueries({ queryKey: ['member', memberId] })
      await queryClient.invalidateQueries({ queryKey: ['users'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  if (!session.permissions.includes('users.create')) return null

  return (
    <section className="mt-10">
      <h2 className="font-display text-2xl font-light">App access</h2>

      {hasLogin ? (
        <div className="mt-3 flex items-start gap-3 rounded-xl border bg-card px-4 py-3.5 text-sm">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
          <p>
            {name} can sign in to the app. Change their role, deactivate the account or reset the
            password from{' '}
            <Link to="/users" className="underline underline-offset-4">
              Users
            </Link>
            .
          </p>
        </div>
      ) : (
        <div className="mt-3 rounded-xl border bg-card px-4 py-3.5">
          <p className="text-sm text-muted-foreground">
            {name} has no login and cannot open the app. Leading a cell does not need one — give
            access only if they should see member records themselves.
          </p>
          {!hasPhone && !hasEmail ? (
            <p className="mt-2 flex items-start gap-2 text-sm text-destructive">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              No phone number and no email address on record, and one of those is what they would
              sign in with. Add one first.
            </p>
          ) : null}
          <Button
            className="mt-3"
            variant="outline"
            disabled={!hasPhone && !hasEmail}
            onClick={() => {
              setChannel(defaults?.channel ?? null)
              setConfirming(true)
            }}
          >
            <KeyRound className="size-4" />
            Give access
          </Button>
        </div>
      )}

      {confirming ? (
        <Dialog open onOpenChange={(open) => !open && setConfirming(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Give {name} access to the app?</DialogTitle>
              <DialogDescription>
                They get a cell leader account: they will be able to take attendance, see their own
                cell and read members&rsquo; phone numbers. Not home addresses. You can change the
                role or switch the account off afterwards from Users.
              </DialogDescription>
            </DialogHeader>

            {/*
             * The channel, defaulted from the saved setting and overridable
             * here. Only channels this member can actually receive on are
             * offered — an "email" option for somebody with no address is a
             * button whose only effect is a fallback message.
             */}
            <fieldset className="space-y-2 py-1">
              <legend className="text-sm font-medium">Send their password by</legend>
              {(['sms', 'email', 'screen'] as const).map((option) => {
                const unavailable =
                  (option === 'sms' && !hasPhone) || (option === 'email' && !hasEmail)
                const unconfigured =
                  (option === 'sms' && defaults?.smsConfigured === false) ||
                  (option === 'email' && defaults?.emailConfigured === false)
                if (unavailable) return null
                return (
                  <label
                    key={option}
                    aria-label={DELIVERY_LABELS[option]}
                    className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm has-checked:border-primary has-checked:bg-primary/5"
                  >
                    <input
                      type="radio"
                      name="delivery"
                      className="mt-0.5"
                      checked={channel === option}
                      onChange={() => setChannel(option)}
                    />
                    <span className="min-w-0">
                      <span className="font-medium">{DELIVERY_LABELS[option]}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {unconfigured
                          ? 'Not configured yet, so it would be shown on screen instead.'
                          : DELIVERY_DESCRIPTIONS[option]}
                      </span>
                    </span>
                  </label>
                )
              })}
              <p className="text-xs text-muted-foreground">
                Default for everyone is set on the{' '}
                <Link to="/users" className="underline underline-offset-4">
                  Users
                </Link>{' '}
                screen.
              </p>
            </fieldset>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button disabled={grant.isPending} onClick={() => grant.mutate()}>
                {grant.isPending ? 'Creating the account…' : 'Give access'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      {granted ? (
        <Dialog open onOpenChange={(open) => !open && setGranted(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{name} can now sign in</DialogTitle>
              <DialogDescription>
                They sign in with{' '}
                {granted.identifier.startsWith('+')
                  ? formatPhoneForDisplay(granted.identifier)
                  : granted.identifier}{' '}
                and must choose their own password the first time.
              </DialogDescription>
            </DialogHeader>

            {granted.password ? (
              <div className="space-y-3 py-2">
                {/*
                 * Shown once and never recoverable — it is not stored in
                 * readable form anywhere. If it is lost the way back is a
                 * password reset on the Users screen, not a lookup.
                 */}
                <p className="text-sm">
                  Read this out to them now. It is not saved anywhere and cannot be shown again.
                </p>
                <p className="rounded-lg border bg-muted/50 px-4 py-3 text-center font-mono text-lg tracking-wide select-all">
                  {granted.password}
                </p>
                {/*
                 * Three different reasons the password is on screen, and they
                 * are not interchangeable: a send was tried and failed, a send
                 * was never possible, or nothing was meant to be sent. Only the
                 * first means somebody should go and check why.
                 */}
                {granted.sendError ? (
                  <p className="flex items-start gap-2 text-sm text-destructive">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                    Sending failed ({granted.sendError}), so nothing reached them. Read the password
                    out instead.
                  </p>
                ) : granted.fallbackReason ? (
                  <p className="text-xs text-muted-foreground">
                    Nothing was sent: {granted.fallbackReason}.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="py-2 text-sm">
                Their password was{' '}
                {granted.delivery === 'sms' ? 'texted to them' : `emailed to ${granted.identifier}`}
                . It is not shown here and is not stored anywhere readable — if it goes missing,
                reset it from Users.
              </p>
            )}

            <DialogFooter>
              <Button onClick={() => setGranted(null)}>Done</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  )
}

/**
 * Deleting a member, from the member's own record.
 *
 * Until now the only way to remove somebody was through the duplicate review
 * queue, which meant a junk record that never had a twin — a test entry, a
 * mis-scanned form, somebody entered at the wrong church — could not be got
 * rid of at all.
 *
 * Three things keep it survivable, and all three already existed; this is the
 * missing route to them (DECISIONS.md §6):
 *
 *  - `members.delete`, which no seeded role except Administrator has. The
 *    check here only decides whether to draw the section; `deleteMemberPermanently`
 *    re-checks it, because every server function is a publicly POST-able
 *    endpoint and a route guard is UX (CLAUDE.md §2).
 *  - The complete row is written to the audit log before the delete.
 *  - The dialog shows what cascades — attendance rows, and how many of them
 *    sit inside closed rolls whose published figures will change.
 *
 * It sits at the bottom, after the record and the history, because deleting
 * should be the thing you scroll to rather than the thing you reach for.
 */
function DangerZone({ memberId, name }: { memberId: string; name: string }) {
  const { data: session } = useSuspenseQuery(sessionQueryOptions)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState(false)

  const destroy = useMutation({
    mutationFn: () => deleteMemberPermanently({ data: { memberId } }),
    onSuccess: async (result) => {
      toast.success(`${name} deleted`, {
        description:
          result.attendanceRowsRemoved > 0
            ? `${result.attendanceRowsRemoved} attendance ${result.attendanceRowsRemoved === 1 ? 'record went' : 'records went'} with it. The deleted details are in the activity log.`
            : 'The deleted details are in the activity log.',
      })
      setConfirming(false)
      /*
       * Everything that counted this person is now wrong until it refetches:
       * the roster, the duplicate queue, the dashboard's roster health, and
       * every report. Navigating away first would leave the list showing a
       * row that 404s when tapped.
       */
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['members'] }),
        queryClient.invalidateQueries({ queryKey: ['duplicates'] }),
        queryClient.invalidateQueries({ queryKey: ['roster-health'] }),
        queryClient.invalidateQueries({
          predicate: (query) => String(query.queryKey[0]).includes('report'),
        }),
      ])
      await navigate({ to: '/members' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  if (!session.permissions.includes('members.delete')) return null

  return (
    <section className="mt-10">
      <h2 className="font-display text-2xl font-light">Delete</h2>
      <div className="mt-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3.5">
        <p className="text-sm text-muted-foreground">
          Removes {name} from the database for good, along with their attendance history. If this is
          the same person as another record, use{' '}
          <Link to="/duplicates" className="underline underline-offset-4">
            Duplicates
          </Link>{' '}
          to merge them instead — that keeps both records&rsquo; history.
        </p>
        <Button className="mt-3" variant="destructive" onClick={() => setConfirming(true)}>
          <Trash2 className="size-4" />
          Delete member
        </Button>
      </div>

      {confirming ? (
        <MemberDeleteDialog
          memberId={memberId}
          name={name}
          pending={destroy.isPending}
          onCancel={() => setConfirming(false)}
          onConfirm={() => destroy.mutate()}
        />
      ) : null}
    </section>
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
