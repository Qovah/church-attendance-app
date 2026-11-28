import { ReviewFilterChip } from './review-filter-chip'
import { Badge } from '@/components/ui/badge'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Check, ChevronLeft, Loader2, Sparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import { analyseAttendanceNames } from '@/lib/attendance-intake'
import { toast } from 'sonner'
import { EMPTY_MEMBER, MemberForm, type MemberFormValues } from '@/components/member-form'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MemberCombobox } from '@/components/member-combobox'
import { membersQueryOptions } from '@/lib/queries/members'
import { ingestAttendanceList } from '@/lib/server/attendance-ai'
import { markAttendance } from '@/lib/server/attendance'
import { createMember } from '@/lib/server/members'

type Review = Awaited<ReturnType<typeof ingestAttendanceList>>
const LABELS = {
  clear: 'Matched',
  ambiguous: 'Check match',
  unmatched: 'No match found',
  repeated: 'Repeated name or member: check each entry',
  already_present: 'Already present',
}
const TYPES: Record<
  string,
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/gif'
  | 'application/pdf'
  | 'text/csv'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

export function AttendanceAiDialog({
  serviceId,
  permissions,
  onSaved,
}: {
  serviceId: string
  permissions: readonly string[]
  onSaved: () => Promise<void>
}) {
  const [focusedIndex, setFocusedIndex] = useState(0)
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [review, setReview] = useState<Review | null>(null)
  const [selected, setSelected] = useState<Record<number, string>>({})
  const [editing, setEditing] = useState<number | null>(null)
  const [creating, setCreating] = useState<number | null>(null)
  const [saved, setSaved] = useState(false)
  const [attentionOnly, setAttentionOnly] = useState(false)
  const canCreate = permissions.includes('members.create') && permissions.includes('members.read')
  const options = useQuery({
    ...membersQueryOptions,
    enabled: open && creating !== null && canCreate,
  })
  const ingest = useMutation({
    mutationFn: async () => {
      const encoded = []
      for (const file of files) {
        const mediaType = TYPES[file.name.split('.').pop()?.toLowerCase() ?? '']
        if (!mediaType) throw new Error(`Unsupported file: ${file.name}`)
        const content = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.addEventListener('load', () =>
            typeof reader.result === 'string'
              ? resolve(reader.result.split(',')[1] ?? '')
              : reject(new Error('Could not read file.')),
          )
          reader.addEventListener('error', () => reject(new Error(`Could not read ${file.name}.`)))
          reader.readAsDataURL(file)
        })
        encoded.push({ filename: file.name, mediaType, content })
      }
      return ingestAttendanceList({ data: { serviceId, text, files: encoded } })
    },
    onSuccess: (data) => {
      setReview(data)
      setFocusedIndex(0)
      setMobilePane('list')
      setSaved(false)
      setSelected(
        Object.fromEntries(
          data.rows.flatMap((row, index) =>
            row.match?.kind === 'clear' && row.match.candidates[0]
              ? [[index, row.match.candidates[0].id]]
              : [],
          ),
        ),
      )
    },
  })
  const save = useMutation({
    mutationFn: async (selection: Record<number, string>) => {
      const memberIds = [...new Set(Object.values(selection).filter(Boolean))]
      return markAttendance({ data: { serviceId, memberIds, present: true } })
    },
    onSuccess: async (result, selection) => {
      setSaved(true)
      setReview((current) => {
        if (!current) return current
        const ids = new Set(result.presentMemberIds)
        const roster = current.roster.map((member) => ({
          ...member,
          present: member.present || ids.has(member.id),
        }))
        return {
          ...current,
          roster,
          rows: current.rows.map((row, index) => {
            const member = roster.find(
              (candidate) => candidate.id === selection[index] && ids.has(candidate.id),
            )
            return member
              ? {
                  ...row,
                  match: {
                    kind: 'already_present',
                    candidates: [{ ...member, score: 1, reasons: ['Confirmed and saved'] }],
                  },
                }
              : row
          }),
        }
      })
      setSelected((previous) =>
        Object.fromEntries(Object.entries(previous).filter(([index]) => !selection[Number(index)])),
      )
      toast.success(`Attendance saved. ${result.presentCount} present in total.`)
      await onSaved()
    },
  })
  const create = useMutation({
    mutationFn: (values: MemberFormValues) =>
      createMember({ data: { ...values, registrationServiceId: serviceId, markPresent: true } }),
    onSuccess: async (result, values) => {
      const index = creating
      setReview((current) => {
        if (!current) return current
        const roster = [
          ...current.roster,
          {
            id: result.id,
            displayName: result.displayName,
            membershipStage: values.membershipStage,
            cellName: null,
            present: true,
          },
        ]
        const matches = analyseAttendanceNames(
          current.rows.map((row) => row.person.name),
          roster,
          current.rows.map((row) => row.person.needsAttendanceReview === true),
        )
        return {
          ...current,
          roster,
          rows: current.rows.map((row, rowIndex) =>
            rowIndex === index
              ? {
                  ...row,
                  match: {
                    kind: 'already_present',
                    candidates: [
                      {
                        id: result.id,
                        displayName: result.displayName,
                        membershipStage: values.membershipStage,
                        cellName: null,
                        present: true,
                        score: 1,
                        reasons: ['Created and marked present'],
                      },
                    ],
                  },
                }
              : row.match?.kind === 'already_present'
                ? row
                : { ...row, match: matches[rowIndex] },
          ),
        }
      })
      setCreating(null)
      toast.success(`${result.displayName} created and marked present`)
      await onSaved()
    },
  })
  const busy = ingest.isPending || save.isPending || create.isPending
  const error = ingest.error ?? save.error ?? create.error
  const presentIds = new Set(
    review?.roster.filter((member) => member.present).map((member) => member.id),
  )
  const pendingSelection = Object.fromEntries(
    Object.entries(selected).filter(([, id]) => id && !presentIds.has(id)),
  )
  const chosen = Object.values(pendingSelection)
  function pickMember(index: number, id: string | null) {
    if (busy) return
    setSaved(false)
    setSelected((previous) => ({ ...previous, [index]: id ?? '' }))
    setEditing(null)
  }
  const repeatedSelection = chosen.length !== new Set(chosen).size
  const attention =
    review?.rows.filter(
      (row) => row.match?.kind !== 'clear' && row.match?.kind !== 'already_present',
    ).length ?? 0
  const memberOptions = useMemo(
    () =>
      review?.roster.map((member) => ({
        id: member.id,
        name: member.displayName,
        cellName: member.cellName,
        membershipStage: member.membershipStage,
      })) ?? [],
    [review?.roster],
  )
  const person = creating === null ? null : review?.rows[creating]?.person
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy) setOpen(value)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Sparkles className="size-4" />
          Attendance assist
        </Button>
      </DialogTrigger>
      <DialogContent
        className={
          review
            ? 'flex h-[100dvh] max-h-[100dvh] w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-[85dvh] sm:max-h-[92dvh] sm:w-full sm:rounded-xl lg:max-w-6xl'
            : 'flex max-h-[92dvh] flex-col overflow-hidden sm:max-w-xl'
        }
        showCloseButton={!review}
        onInteractOutside={(event) => {
          if (busy || review) event.preventDefault()
        }}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault()
        }}
      >
        <DialogHeader className={review ? 'border-b px-4 py-4 sm:px-6 sm:py-5' : undefined}>
          <DialogTitle
            className={review ? 'font-display text-xl font-light sm:text-2xl' : undefined}
          >
            {review ? (
              <>
                Review{' '}
                <span className="text-muted-foreground">
                  · {files.length ? files.map((file) => file.name).join(', ') : 'pasted list'}
                </span>
              </>
            ) : (
              'Attendance assist'
            )}
          </DialogTitle>
          <DialogDescription>
            {review
              ? `${review.rows.length} ${review.rows.length === 1 ? 'person' : 'people'}`
              : 'Bring a list, message or photo. We’ll help match the names to your members.'}
          </DialogDescription>
          {review?.notes.length ? (
            <details className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
              <summary className="cursor-pointer">Worth knowing ({review.notes.length})</summary>
              <div className="mt-3 space-y-2">
                {review.notes.map((note, index) => (
                  <p key={index}>{note}</p>
                ))}
              </div>
            </details>
          ) : null}
        </DialogHeader>
        <div
          className={
            review
              ? 'grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]'
              : 'min-h-0 overflow-y-auto'
          }
        >
          {review ? (
            <aside
              className={`${mobilePane === 'detail' ? 'hidden' : 'flex'} min-h-0 flex-col lg:flex lg:border-r`}
            >
              <div className="flex items-center gap-2 border-b px-3 py-3 sm:px-4">
                <ReviewFilterChip
                  active={!attentionOnly}
                  onClick={() => setAttentionOnly(false)}
                  label="All"
                  count={review.rows.length}
                />
                <ReviewFilterChip
                  active={attentionOnly}
                  onClick={() => setAttentionOnly(true)}
                  label="Needs check"
                  count={attention}
                  tone="warn"
                />
                {chosen.length ? (
                  <span className="ml-auto truncate text-xs font-medium">
                    {chosen.length} selected
                  </span>
                ) : null}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                <table className="w-full table-fixed text-sm">
                  <thead className="sticky top-0 bg-background">
                    <tr className="border-b">
                      <th className="px-3 py-2 text-left font-medium text-muted-foreground">
                        Name
                      </th>
                      <th className="hidden w-28 px-2 py-2 text-left sm:table-cell font-medium text-muted-foreground">
                        Present
                      </th>
                      <th className="w-24 px-2 py-2 sm:w-32">
                        <span className="sr-only">Problems</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {review.rows.map((row, index) => {
                      const match = row.match
                      if (!match) return null
                      const needsCheck = match.kind !== 'clear' && match.kind !== 'already_present'
                      if (attentionOnly && !needsCheck) return null
                      return (
                        <tr
                          key={index}
                          className={`border-b transition-colors ${focusedIndex === index ? 'bg-muted' : 'hover:bg-muted/50'}`}
                        >
                          <td className="max-w-0 px-3 py-2">
                            <button
                              type="button"
                              disabled={busy}
                              aria-pressed={focusedIndex === index}
                              aria-label={`Check ${row.person.name}’s details`}
                              className="block w-full truncate text-left"
                              onClick={() => {
                                setFocusedIndex(index)
                                setMobilePane('detail')
                                setCreating(null)
                                setEditing(null)
                              }}
                            >
                              <span className="font-medium">{row.person.name}</span>
                              <span className="block truncate text-xs text-muted-foreground">
                                {LABELS[match.kind]}
                              </span>
                            </button>
                          </td>
                          <td className="hidden px-2 py-2 text-muted-foreground sm:table-cell">
                            {match.kind === 'already_present' ||
                            presentIds.has(selected[index] ?? '')
                              ? 'Already present'
                              : selected[index]
                                ? 'Yes'
                                : '—'}
                          </td>
                          <td className="px-2 py-2">
                            {needsCheck ? (
                              <Badge variant="outline">
                                {match.kind === 'repeated'
                                  ? 'Repeated'
                                  : match.kind === 'unmatched'
                                    ? 'No match'
                                    : 'Check match'}
                              </Badge>
                            ) : null}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                {review.rows.length === 0 || (attentionOnly && attention === 0) ? (
                  <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                    Nothing here needs checking.
                  </p>
                ) : null}
              </div>
            </aside>
          ) : null}
          <div
            className={
              review
                ? `${mobilePane === 'list' ? 'hidden' : 'block'} min-h-0 space-y-4 overflow-y-auto bg-muted/20 px-4 py-4 sm:px-5 lg:block`
                : 'space-y-4 px-1 pb-2'
            }
          >
            {review ? (
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2 lg:hidden"
                onClick={() => {
                  setMobilePane('list')
                  setCreating(null)
                }}
              >
                <ChevronLeft className="size-4" />
                Back to the list
              </Button>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error.message}
              </p>
            ) : null}
            {person ? (
              options.data ? (
                <MemberForm
                  key={creating}
                  initial={{
                    ...EMPTY_MEMBER,
                    displayName: person.name,
                    phone: person.phone,
                    gender: person.gender,
                    email: person.email,
                    residentialAddress: person.residentialAddress,
                    notes: person.note,
                    membershipStage: 'first_timer',
                  }}
                  cells={options.data.cells}
                  ministries={options.data.ministries}
                  canSeeContacts={options.data.canSeeContacts}
                  canSeeAddress={options.data.canSeeAddress}
                  submitLabel="Register and mark present"
                  pending={create.isPending}
                  onSubmit={(values) => create.mutate(values)}
                  onCancel={() => {
                    if (!busy) {
                      setCreating(null)
                      create.reset()
                    }
                  }}
                />
              ) : (
                <div>
                  <output>Loading member form…</output>
                  {options.error ? <p role="alert">{options.error.message}</p> : null}
                  <Button variant="outline" onClick={() => setCreating(null)}>
                    Back to review
                  </Button>
                </div>
              )
            ) : !review ? (
              <>
                <div className="space-y-2">
                  <Label htmlFor="attendance-ai-text">Paste attendance names or a message</Label>
                  <textarea
                    id="attendance-ai-text"
                    className="min-h-36 w-full rounded-md border bg-background p-3 text-sm"
                    value={text}
                    disabled={busy}
                    maxLength={60000}
                    onChange={(event) => setText(event.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="attendance-ai-files">Photos, PDF, CSV or Excel</Label>
                  <Input
                    id="attendance-ai-files"
                    type="file"
                    multiple
                    accept=".png,.jpg,.jpeg,.webp,.gif,.pdf,.csv,.xlsx"
                    disabled={busy}
                    onChange={(event) => {
                      const next = Array.from(event.target.files ?? [])
                      if (
                        next.length > 8 ||
                        next.reduce((sum, file) => sum + file.size, 0) > 4.5 * 1024 * 1024
                      ) {
                        toast.error('Choose up to eight files, together under 4.5 MB.')
                        event.target.value = ''
                        setFiles([])
                        return
                      }
                      setFiles(next)
                    }}
                  />
                  {files.map((file) => (
                    <p key={file.name} className="text-xs text-muted-foreground">
                      {file.name}
                    </p>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Only the text and files you supply go to the AI. Written names are read; people
                  are not identified from faces. Review every result before saving.
                </p>
                <Button
                  disabled={busy || (!text.trim() && files.length === 0)}
                  onClick={() => ingest.mutate()}
                >
                  {ingest.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Sparkles className="size-4" />
                  )}
                  Review attendance
                </Button>
              </>
            ) : (
              <>
                {review.rows.length === 0 ? (
                  <p>No present names could be read. Try a clearer image or paste the names.</p>
                ) : null}
                {saved ? (
                  <p aria-live="polite" className="text-sm">
                    Selected attendance saved. You can continue resolving the remaining names.
                  </p>
                ) : null}
                {review.rows.map((row, index) => {
                  const match = row.match
                  if (!match || index !== focusedIndex) return null
                  const value = selected[index] ?? ''
                  const current = review.roster.find((member) => member.id === value)
                  return (
                    <article key={index} className="space-y-4">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                            {row.person.name}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            Read from: {row.person.sourceText}
                          </p>
                        </div>
                        {match.kind === 'already_present' ? (
                          <Badge variant="outline">Already present</Badge>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-auto min-h-10 shrink-0 whitespace-normal text-xs"
                            disabled={busy}
                            aria-expanded={editing === index}
                            onClick={() => setEditing(editing === index ? null : index)}
                          >
                            Pick a different member
                          </Button>
                        )}
                      </div>
                      {editing === index ? (
                        <fieldset disabled={busy}>
                          <legend className="sr-only">
                            Search all members for {row.person.name}
                          </legend>
                          <MemberCombobox
                            options={memberOptions}
                            value={value || null}
                            onChange={(id) => pickMember(index, id)}
                            emptyLabel="Search all members"
                          />
                        </fieldset>
                      ) : null}
                      {row.person.note ? <p className="text-sm">{row.person.note}</p> : null}
                      {match.candidates.length > 0 ? (
                        <div className="space-y-2">
                          <p className="text-sm font-medium">Suggested members</p>
                          {match.candidates.map((candidate) => {
                            const active =
                              candidate.id === value || match.kind === 'already_present'
                            return (
                              <button
                                type="button"
                                key={candidate.id}
                                aria-pressed={active}
                                disabled={busy || match.kind === 'already_present'}
                                className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring ${active ? 'border-primary bg-accent' : 'bg-background hover:bg-muted'}`}
                                onClick={() => pickMember(index, candidate.id)}
                              >
                                <span className="min-w-0">
                                  <span className="block text-sm font-medium">
                                    {candidate.displayName}
                                  </span>
                                  <span className="block text-xs text-muted-foreground">
                                    {candidate.cellName ?? 'No cell'} ·{' '}
                                    {presentIds.has(candidate.id)
                                      ? 'Already present'
                                      : candidate.reasons.join(', ')}
                                  </span>
                                </span>
                                {active ? (
                                  <Check
                                    aria-hidden="true"
                                    className="size-4 shrink-0 text-primary"
                                  />
                                ) : (
                                  <span
                                    aria-hidden="true"
                                    className="size-4 shrink-0 rounded-full border border-muted-foreground"
                                  />
                                )}
                              </button>
                            )
                          })}
                        </div>
                      ) : null}
                      {match.kind !== 'already_present' ? (
                        <>
                          <p className="text-xs text-muted-foreground" aria-live="polite">
                            {current
                              ? `${current.displayName} · ${current.present ? 'Already present' : 'Ready to mark present'}`
                              : match.candidates.length
                                ? 'Tap a suggestion to select it.'
                                : 'No suggestions. Search the roster or leave this entry out.'}
                          </p>
                          {value ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => pickMember(index, null)}
                            >
                              Skip this entry
                            </Button>
                          ) : null}
                          {canCreate &&
                          !value &&
                          !match.candidates.some((candidate) => candidate.present) ? (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={busy}
                              onClick={() => {
                                create.reset()
                                setCreating(index)
                              }}
                            >
                              Register and mark present
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                    </article>
                  )
                })}
              </>
            )}
          </div>
        </div>
        {!person && review ? (
          <div className="border-t px-4 py-3 sm:px-6 sm:py-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
              {chosen.length ? (
                <p className="text-xs text-muted-foreground">
                  {new Set(chosen).size} will be marked present
                </p>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="sm:h-9"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm('Discard this review? Attendance already saved will remain.')
                    ) {
                      setReview(null)
                      setSelected({})
                      setFiles([])
                      setText('')
                      ingest.reset()
                      save.reset()
                      create.reset()
                    }
                  }}
                >
                  Start over
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="sm:h-9"
                  disabled={busy}
                  onClick={() => setOpen(false)}
                >
                  Review later
                </Button>
                <Button
                  disabled={busy || chosen.length === 0 || repeatedSelection}
                  onClick={() => save.mutate(pendingSelection)}
                >
                  {save.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
                  Mark {new Set(chosen).size} present
                </Button>
              </div>
            </div>
            {repeatedSelection ? (
              <p role="alert" className="w-full text-sm text-destructive">
                The same member is selected more than once. Skip the repeated entry before
                confirming.
              </p>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
