/**
 * Add members in bulk — from a pasted list, a photo, or a spreadsheet.
 *
 * One button for both routes, because from where the user stands they are
 * the same job: "here are some people, put them on the roll". The difference
 * is only in how the file is read, and that is ours to work out, not theirs
 * to declare up front by choosing between two buttons labelled Import and
 * Add. A recognised spreadsheet skips the model entirely; anything else —
 * including a spreadsheet in a shape we do not know — goes to the AI.
 *
 * ## The review is the product
 *
 * Reading the list is the easy part. A model reading a photo of a sign-up
 * sheet will get something wrong on every batch of any size, and the failure
 * this codebase keeps producing is the confident silent wrong answer — so
 * the design's whole job is to make the wrongness visible and cheap to fix
 * before anything is written. Hence:
 *
 *  - **Nothing is imported without a person going through it.** There is no
 *    "trust it" button and no auto-import of the clean rows.
 *  - **Every row shows what it was read from** (`Read from`, verbatim).
 *    Checking a record against the original is one glance rather than
 *    scrolling back through pasted chat, and a hallucinated person has no
 *    plausible source line.
 *  - **Problems are counted in the title bar and filterable**, because a
 *    reviewer who does not know there is a problem will not go looking.
 *  - **A possible duplicate never blocks.** Families here share surnames and
 *    handsets; the Duplicates queue exists to adjudicate that with a human.
 *
 * ## Two review modes, and why
 *
 * Under `ROW_BY_ROW_LIMIT` people, the review is a table: select rows, fix
 * them, set stage and attendance in bulk. Above it — the ~1,000-row
 * membership spreadsheet — it is a summary. That is not a cop-out: nobody
 * reads row 700 of a dialog, so a row-by-row screen for a file that size
 * would be claiming an inspection that did not happen. Counts, problems and
 * a plain statement of what will be written is the honest version.
 *
 * ## What this component does NOT decide
 *
 * Anything with a consequence. Phones are parsed, flags computed and the
 * roster matched **on the server**, with the same functions the registration
 * form uses. Editing a field posts the edit and redraws from the server's
 * answer. This file renders and collects; it does not judge.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createColumnHelper,
  rowSelectionFeature,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  FileSpreadsheet,
  FileText,
  Info,
  Loader2,
  Paperclip,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { type CellChoice, RegionCellPicker } from '@/components/group-picker'
import { formatServiceDate } from '@/lib/dates'
import {
  type DraftRow,
  type ExtractedPerson,
  MEMBERSHIP_STAGES,
  MEMBERSHIP_STAGE_LABELS,
  type MembershipStage,
  ROW_BY_ROW_LIMIT,
  ROW_FLAG_INFO,
  type RowFlag,
  type PlannedCell,
  type StructurePlan,
  countPlanChanges,
  describeRow,
  isBlocked,
  liveFlags,
  summarise,
} from '@/lib/member-intake'
import { memberDraftsQueryOptions } from '@/lib/queries/ai-imports'
import { registrationServicesQueryOptions } from '@/lib/queries/members'
import {
  commitMemberDraft,
  discardMemberDraft,
  fetchMemberDraft,
  ingestMemberList,
  saveMemberDraft,
} from '@/lib/server/ai-imports'

/* ------------------------------------------------------------------ */
/* Input handling                                                     */
/* ------------------------------------------------------------------ */

const ACCEPT =
  '.png,.jpg,.jpeg,.webp,.gif,.pdf,.xlsx,.csv,image/png,image/jpeg,image/webp,image/gif,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv'

/** 4.5 MB of real bytes, matching the server's cap on the encoded string. */
const MAX_FILE_BYTES = 4.5 * 1024 * 1024
const MAX_FILES = 8

type PendingFile = { file: File; mediaType: string; isSheet: boolean }

const SHEET_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
])

/**
 * The browser's idea of a file's type is unreliable — it reports a .csv as
 * `application/vnd.ms-excel` on some machines and as nothing at all on
 * others — so the extension is the tie-breaker.
 */
function mediaTypeOf(file: File): string | null {
  const ext = file.name.toLowerCase().split('.').pop()
  if (ext === 'csv') return 'text/csv'
  if (ext === 'xlsx') {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  }
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'pdf') return 'application/pdf'

  const byType = file.type.toLowerCase()
  if (
    byType === 'image/png' ||
    byType === 'image/jpeg' ||
    byType === 'image/webp' ||
    byType === 'image/gif' ||
    byType === 'application/pdf' ||
    SHEET_TYPES.has(byType)
  ) {
    return byType
  }
  return null
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`))
    reader.onload = () => {
      const result = String(reader.result)
      resolve(result.includes(',') ? (result.split(',').pop() ?? '') : result)
    }
    reader.readAsDataURL(file)
  })
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/* ------------------------------------------------------------------ */
/* The dialog                                                         */
/* ------------------------------------------------------------------ */

type Draft = Awaited<ReturnType<typeof ingestMemberList>>
type Outcome = Awaited<ReturnType<typeof commitMemberDraft>>

export function AddMembersDialog({
  cells,
  onImported,
}: {
  cells: CellChoice[]
  onImported: () => Promise<unknown>
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const queryClient = useQueryClient()

  const reset = () => {
    setDraft(null)
    setOutcome(null)
  }

  const reviewing = draft !== null && outcome === null
  const bigDraft = reviewing && draft.rows.length > ROW_BY_ROW_LIMIT

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        /*
         * Closing does NOT discard. The draft is on the server precisely so
         * that shutting the laptop mid-review is survivable; throwing it
         * away on a stray Escape would defeat the point of the table.
         */
        if (!next) reset()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <Sparkles className="size-4" />
          Add members
        </Button>
      </DialogTrigger>

      <DialogContent
        className={
          reviewing && !bigDraft
            ? /*
               * Full-bleed on a phone. A review is the whole task while it is
               * happening, and a centred card with margins on a 390px screen
               * wastes the only axis that matters.
               */
              'flex h-[100dvh] max-h-[100dvh] w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-auto sm:max-h-[92dvh] sm:w-full sm:rounded-xl lg:max-w-6xl'
            : 'max-h-[92dvh] overflow-y-auto sm:max-w-xl'
        }
        showCloseButton={!reviewing}
      >
        {outcome ? (
          <DoneStep
            outcome={outcome}
            onClose={() => {
              setOpen(false)
              reset()
            }}
          />
        ) : draft ? (
          <ReviewStep
            draft={draft}
            cells={cells}
            onDraft={setDraft}
            onStartOver={reset}
            onDone={async (result) => {
              setOutcome(result)
              await queryClient.invalidateQueries({ queryKey: ['members'] })
              await queryClient.invalidateQueries({ queryKey: ['duplicates'] })
              await queryClient.invalidateQueries({ queryKey: ['attendance'] })
              await queryClient.invalidateQueries({ queryKey: ['ai-import-drafts'] })
              await onImported()
            }}
            onSavedForLater={() => {
              setOpen(false)
              reset()
            }}
          />
        ) : (
          <ComposeStep onDraft={setDraft} />
        )}
      </DialogContent>
    </Dialog>
  )
}

/* ------------------------------------------------------------------ */
/* Step 1 — what did you get, and from where                          */
/* ------------------------------------------------------------------ */

function ComposeStep({ onDraft }: { onDraft: (draft: Draft) => void }) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState<PendingFile[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const queryClient = useQueryClient()

  const { data: saved } = useQuery(memberDraftsQueryOptions)

  const addFiles = (chosen: FileList | null) => {
    if (!chosen) return
    const next: PendingFile[] = []
    for (const file of chosen) {
      const mediaType = mediaTypeOf(file)
      if (!mediaType) {
        toast.error(`${file.name} is not a kind of file this can read.`)
        continue
      }
      if (file.size > MAX_FILE_BYTES) {
        toast.error(`${file.name} is too large (${formatBytes(file.size)}). The limit is 4.5 MB.`)
        continue
      }
      next.push({ file, mediaType, isSheet: SHEET_TYPES.has(mediaType) })
    }
    setFiles((current) => [...current, ...next].slice(0, MAX_FILES))
  }

  const hasSheet = files.some((f) => f.isSheet)

  const read = useMutation({
    mutationFn: async () => {
      const encoded = await Promise.all(
        files.map(async (f) => ({
          filename: f.file.name,
          mediaType: f.mediaType as 'image/png',
          content: await toBase64(f.file),
        })),
      )
      return ingestMemberList({
        data: { text: text.trim() ? text : null, files: encoded },
      })
    },
    onSuccess: async (draft) => {
      await queryClient.invalidateQueries({ queryKey: ['ai-import-drafts'] })
      onDraft(draft)
    },
    onError: (error: Error) => toast.error(error.message),
  })

  const resume = useMutation({
    mutationFn: async (draftId: string) => {
      const stored = await fetchMemberDraft({ data: { draftId } })
      /*
       * Re-saved unchanged on the way in, which re-runs the checks against
       * today's roster. A draft put down on Sunday and picked up on Tuesday
       * may well have had three of its people registered in the meantime,
       * and reopening it to the stale answer is how the review step quietly
       * stops doing its job.
       */
      return saveMemberDraft({
        data: {
          draftId,
          rows: stored.rows.map((r) => ({
            person: r.person,
            dropped: r.dropped,
            keepDespiteMatch: r.keepDespiteMatch,
            stage: r.stage,
            present: r.present,
          })),
        },
      })
    },
    onSuccess: (draft) => onDraft(draft),
    onError: (error: Error) => toast.error(error.message),
  })

  const nothingToRead = !text.trim() && files.length === 0

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-2xl font-light">Add members</DialogTitle>
        <DialogDescription>
          Paste a list, attach a photo of a sign-up sheet, or upload a spreadsheet. Everything is
          shown to you for checking before a single member is added.
        </DialogDescription>
      </DialogHeader>

      {saved && saved.length > 0 ? (
        <div className="mt-4 space-y-2 rounded-xl border bg-muted/40 p-3">
          <p className="text-xs font-medium text-muted-foreground">Waiting for you to finish</p>
          {saved.map((s) => (
            <button
              key={s.id}
              type="button"
              disabled={resume.isPending}
              onClick={() => resume.mutate(s.id)}
              className="flex w-full items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2 text-left text-sm transition-colors hover:bg-muted disabled:opacity-60"
            >
              <span>{resume.isPending ? 'Opening…' : `${s.pending} to review`}</span>
              <span className="text-xs text-muted-foreground">
                {new Date(s.updatedAt).toLocaleDateString()}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="mt-4 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="add-members-text">Paste a list</Label>
          <textarea
            id="add-members-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={7}
            placeholder={
              'Ama Serwaa 0244123456\nKwabena Mensah - 0201234567, first time\nYaa Asantewaa (no phone)'
            }
            className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <p className="text-xs text-muted-foreground">
            A WhatsApp message or a text is fine. It does not need tidying up.
          </p>
        </div>

        <div className="space-y-2">
          <Label>Or attach a file</Label>
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => {
              addFiles(e.target.files)
              e.target.value = ''
            }}
          />
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => fileInput.current?.click()}
            disabled={files.length >= MAX_FILES}
          >
            <Paperclip className="size-4" />
            {files.length >= MAX_FILES
              ? 'That is as many as it can read'
              : 'Choose a spreadsheet, photo or PDF'}
          </Button>

          {files.length > 0 ? (
            <ul className="space-y-1.5">
              {files.map((f, i) => (
                <li
                  key={`${f.file.name}-${i}`}
                  className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm"
                >
                  {f.isSheet ? (
                    <FileSpreadsheet className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <FileText className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">{f.file.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {formatBytes(f.file.size)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${f.file.name}`}
                    className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
                    onClick={() => setFiles((c) => c.filter((_, j) => j !== i))}
                  >
                    <X className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {/*
         * Said plainly, on the screen where the decision is made, because it
         * is a thing about other people's data that the person pressing the
         * button is responsible for and cannot otherwise know. The
         * spreadsheet case says the opposite, for the same reason.
         */}
        <p className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          {hasSheet ? (
            <span>
              A spreadsheet in a layout we recognise is read here, on our own server — no AI, and
              nothing leaves Ghana. If we cannot make sense of its columns it is sent to an AI
              provider instead, and the review screen will say so.
            </span>
          ) : (
            <span>
              What you paste or attach is sent to an AI provider outside Ghana to be read. The
              member roll itself is never sent. Nothing is saved to the roll until you review it and
              press Import.
            </span>
          )}
        </p>

        <div className="flex justify-end gap-2">
          <Button disabled={nothingToRead || read.isPending} onClick={() => read.mutate()}>
            {read.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Reading…
              </>
            ) : (
              <>
                <Sparkles className="size-4" />
                Read the list
              </>
            )}
          </Button>
        </div>
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Step 2 — the review                                                */
/* ------------------------------------------------------------------ */

/*
 * TanStack Table is v9 here — see README "Things that will bite you" §7.
 *
 * Selection only. A draft is at most `ROW_BY_ROW_LIMIT` rows, so there is no
 * sorting, filtering or pagination to do in the table: the "Needs check"
 * filter is a plain array filter above, and relevance order is the order the
 * list was written in, which is the order a reviewer is checking against.
 */
const features = tableFeatures({ rowSelectionFeature })

const helper = createColumnHelper<typeof features, DraftRow>()

function ReviewStep({
  draft,
  cells,
  onDraft,
  onStartOver,
  onDone,
  onSavedForLater,
}: {
  draft: Draft
  cells: CellChoice[]
  onDraft: (draft: Draft) => void
  onStartOver: () => void
  onDone: (outcome: Outcome) => Promise<void>
  onSavedForLater: () => void
}) {
  const [selected, setSelected] = useState<Record<string, true>>({})
  const [focusedId, setFocusedId] = useState<string | null>(draft.rows[0]?.id ?? null)
  /*
   * Which pane a phone is looking at.
   *
   * On a laptop the list and the detail sit side by side. On a phone they
   * cannot: two panes in one column means the table is a letterbox and the
   * detail fields collide with the toolbar above them. So a phone sees one
   * at a time and moves between them, which is the ordinary mobile
   * master/detail pattern and the only one that leaves room to actually
   * read a record. Above `lg` this state is ignored entirely.
   */
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')
  const [onlyAttention, setOnlyAttention] = useState(false)
  const [cellId, setCellId] = useState<string>('unassigned')
  const [serviceId, setServiceId] = useState<string>('none')

  const summary = useMemo(() => summarise(draft.rows), [draft.rows])
  const { data: services = [] } = useQuery(registrationServicesQueryOptions)

  const chosenService = services.find((s) => s.id === serviceId) ?? null
  const mayMarkPresent = chosenService?.canMarkPresent === true

  const save = useMutation({
    mutationFn: ({ rows, plan }: { rows: DraftRow[]; plan?: StructurePlan }) =>
      saveMemberDraft({
        data: {
          draftId: draft.id,
          rows: rows.map((r) => ({
            person: r.person,
            dropped: r.dropped,
            keepDespiteMatch: r.keepDespiteMatch,
            stage: r.stage,
            present: r.present,
            cellId: r.cellId,
            plannedCellKey: r.plannedCellKey,
          })),
          /* Only the decisions travel; the server keeps the rest. */
          structure: plan
            ? {
                regions: plan.regions.map((r) => ({ key: r.key, create: r.create })),
                cells: plan.cells.map((c) => ({
                  key: c.key,
                  create: c.create,
                  leaderMemberId: c.leaderMemberId,
                })),
              }
            : undefined,
        },
      }),
    onSuccess: (updated) => onDraft(updated),
    onError: (error: Error) => toast.error(error.message),
  })

  const commit = useMutation({
    mutationFn: () =>
      commitMemberDraft({
        data: {
          draftId: draft.id,
          cellId: cellId === 'unassigned' ? null : cellId,
          serviceId: serviceId === 'none' ? null : serviceId,
        },
      }),
    onSuccess: onDone,
    onError: (error: Error) => toast.error(error.message),
  })

  const discard = useMutation({
    mutationFn: () => discardMemberDraft({ data: { draftId: draft.id } }),
    onSuccess: onStartOver,
    onError: (error: Error) => toast.error(error.message),
  })

  /** Apply a change to every selected row, or to one named row. */
  const patchRows = (ids: string[], change: (row: DraftRow) => Partial<DraftRow>) => {
    const target = new Set(ids)
    save.mutate({ rows: draft.rows.map((r) => (target.has(r.id) ? { ...r, ...change(r) } : r)) })
  }

  /** A change to the structure plan. Saved the same way the rows are. */
  const setPlan = (plan: StructurePlan) => save.mutate({ rows: draft.rows, plan })

  const selectedIds = Object.keys(selected).filter((id) => selected[id])
  const focused = draft.rows.find((r) => r.id === focusedId) ?? null

  const bigDraft = draft.rows.length > ROW_BY_ROW_LIMIT

  const footer = (
    <ReviewFooter
      summary={summary}
      presentCount={summary.present}
      mayMarkPresent={mayMarkPresent}
      busy={commit.isPending || save.isPending}
      discarding={discard.isPending}
      onDiscard={() => discard.mutate()}
      onSaveForLater={onSavedForLater}
      onImport={() => commit.mutate()}
    />
  )

  if (bigDraft) {
    return (
      <>
        <ReviewHeader draft={draft} summary={summary} onPlan={setPlan} busy={save.isPending} />
        <BigDraftSummary draft={draft} summary={summary} />
        {footer}
      </>
    )
  }

  return (
    <>
      <ReviewHeader draft={draft} summary={summary} onPlan={setPlan} busy={save.isPending} />

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div
          className={`${mobilePane === 'detail' ? 'hidden' : 'flex'} min-h-0 flex-col lg:flex lg:border-r`}
        >
          <BulkToolbar
            selectedCount={selectedIds.length}
            allSelectedPresent={
              selectedIds.length > 0 &&
              selectedIds.every((id) => draft.rows.find((r) => r.id === id)?.present === true)
            }
            mayMarkPresent={mayMarkPresent}
            serviceChosen={serviceId !== 'none'}
            busy={save.isPending}
            onStage={(stage) => patchRows(selectedIds, () => ({ stage }))}
            onPresent={(present) => patchRows(selectedIds, () => ({ present }))}
            onDrop={(dropped) => patchRows(selectedIds, () => ({ dropped }))}
            onKeepBoth={() => patchRows(selectedIds, () => ({ keepDespiteMatch: true }))}
            onClear={() => setSelected({})}
            onlyAttention={onlyAttention}
            setOnlyAttention={setOnlyAttention}
            attentionCount={summary.attention}
            total={summary.total}
            cells={cells}
            cellId={cellId}
            setCellId={setCellId}
            services={services}
            serviceId={serviceId}
            setServiceId={setServiceId}
          />
          <DraftTable
            rows={draft.rows}
            onlyAttention={onlyAttention}
            selected={selected}
            setSelected={setSelected}
            focusedId={focusedId}
            setFocusedId={(id) => {
              setFocusedId(id)
              setMobilePane('detail')
            }}
          />
        </div>

        <div
          className={`${mobilePane === 'list' ? 'hidden' : 'block'} min-h-0 overflow-y-auto bg-muted/20 px-4 py-4 sm:px-5 lg:block`}
        >
          {focused ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mb-2 -ml-2 lg:hidden"
                onClick={() => setMobilePane('list')}
              >
                <ChevronLeft className="size-4" />
                Back to the list
              </Button>
              <RowDetail
                row={focused}
                busy={save.isPending}
                mayMarkPresent={mayMarkPresent}
                serviceChosen={serviceId !== 'none'}
                onPatch={(change) => patchRows([focused.id], () => change)}
                onPatchPerson={(change) =>
                  patchRows([focused.id], (r) => ({ person: { ...r.person, ...change } }))
                }
              />
            </>
          ) : (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Choose somebody to check their details.
            </p>
          )}
        </div>
      </div>

      {footer}
    </>
  )
}

function ReviewHeader({
  draft,
  summary,
  onPlan,
  busy,
}: {
  draft: Draft
  summary: ReturnType<typeof summarise>
  onPlan: (plan: StructurePlan) => void
  busy: boolean
}) {
  const sourceLabel =
    draft.sourceFiles.length > 0
      ? draft.sourceFiles.map((f) => f.filename).join(', ')
      : 'pasted list'

  return (
    <div className="border-b px-4 py-4 sm:px-6 sm:py-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <DialogTitle className="font-display text-xl font-light sm:text-2xl">
            Review{' '}
            <span className="inline-block max-w-[60vw] truncate align-bottom text-muted-foreground sm:max-w-none">
              · {sourceLabel}
            </span>
          </DialogTitle>
          {/*
           * Deliberately NOT the model name. Which model read the list is
           * provenance, not news: it is recorded on the draft and in the
           * audit log for when something turns out wrong, and putting it on
           * screen just asks a church secretary to care about a detail they
           * cannot act on.
           */}
          <DialogDescription className="mt-1">
            {summary.total.toLocaleString()} {summary.total === 1 ? 'person' : 'people'}
            {summary.dropped > 0 ? ` · ${summary.dropped} dropped` : ''}
          </DialogDescription>
        </div>
        {summary.blocked > 0 ? (
          <Badge variant="destructive" className="h-7 px-3">
            {summary.blocked} to fix before importing
          </Badge>
        ) : null}
      </div>

      <WorthKnowing draft={draft} onPlan={onPlan} busy={busy} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Worth knowing                                                      */
/* ------------------------------------------------------------------ */

/**
 * Is there room to show this open without burying the people?
 *
 * `useSyncExternalStore` rather than an effect, so the first paint is already
 * right and nothing sets state during render. The server snapshot is `false`
 * — mobile, collapsed — because that is the safe default: a panel that starts
 * closed and opens is a tap, a panel that starts open on a phone is a screen
 * of amber text where the member list should be.
 */
function useHasRoom(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const mq = window.matchMedia('(min-width: 1024px)')
      mq.addEventListener('change', notify)
      return () => mq.removeEventListener('change', notify)
    },
    () => window.matchMedia('(min-width: 1024px)').matches,
    () => false,
  )
}

/**
 * The one panel for everything to know before pressing Add.
 *
 * Two tabs rather than two panels, and that is the whole design decision.
 * They answer the same question — *what should I know before I press the
 * button?* — and the dialog is already tall enough on a laptop that the first
 * member row is below the fold. A second amber block would push the list off
 * the screen entirely on a phone.
 *
 * The colour follows the active tab: blue for **Structure**, because those
 * are changes about to be made, and amber for **Notes**, because those are
 * things to be aware of. The counts sit on the tabs so neither half can be
 * missed while the panel is shut.
 */
function WorthKnowing({
  draft,
  onPlan,
  busy,
}: {
  draft: Draft
  onPlan: (plan: StructurePlan) => void
  busy: boolean
}) {
  const plan = draft.structure
  const hasStructure = plan.regions.length > 0 || plan.cells.length > 0
  const hasNotes = draft.notes.length > 0

  const [tab, setTab] = useState<'structure' | 'notes'>(hasStructure ? 'structure' : 'notes')
  const hasRoom = useHasRoom()
  const [opened, setOpened] = useState<boolean | null>(null)
  const open = opened ?? hasRoom

  if (!hasStructure && !hasNotes) return null

  const changes = countPlanChanges(plan)
  const structureTint = tab === 'structure' && hasStructure

  const setRegion = (key: string, create: boolean) =>
    onPlan({ ...plan, regions: plan.regions.map((r) => (r.key === key ? { ...r, create } : r)) })
  const setCell = (key: string, patch: Partial<PlannedCell>) =>
    onPlan({ ...plan, cells: plan.cells.map((c) => (c.key === key ? { ...c, ...patch } : c)) })

  return (
    <div
      className={`mt-4 overflow-hidden rounded-xl border ${
        structureTint ? 'border-accent/35 bg-accent/5' : 'border-amber-500/30 bg-amber-500/5'
      }`}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpened(!open)}
        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm font-medium"
      >
        <ChevronRight
          className={`size-4 shrink-0 transition-transform ${open ? 'rotate-90' : ''} ${
            structureTint ? 'text-accent' : 'text-amber-600 dark:text-amber-500'
          }`}
        />
        <span>Worth knowing</span>
        {hasStructure ? (
          <Badge variant="outline" className="border-accent/40 text-accent">
            {changes} {changes === 1 ? 'change' : 'changes'}
          </Badge>
        ) : null}
        {hasNotes ? (
          <Badge variant="outline">
            {draft.notes.length} {draft.notes.length === 1 ? 'note' : 'notes'}
          </Badge>
        ) : null}
        {!open ? (
          <span className="ml-auto text-xs font-normal text-muted-foreground">tap to review</span>
        ) : null}
      </button>

      {open ? (
        <>
          {hasStructure && hasNotes ? (
            <div
              className={`flex flex-wrap gap-0.5 border-t px-2.5 pt-1.5 ${
                structureTint ? 'border-accent/25' : 'border-amber-500/25'
              }`}
            >
              {(
                [
                  ['structure', `Structure · ${changes}`],
                  ['notes', `Notes · ${draft.notes.length}`],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => setTab(value)}
                  className={`rounded-t-lg px-3 py-2 text-xs font-medium ${
                    tab === value
                      ? 'bg-card text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}

          <div
            className={`border-t px-4 py-3 ${
              structureTint ? 'border-accent/25' : 'border-amber-500/25'
            }`}
          >
            {structureTint || !hasNotes ? (
              <StructurePanel
                plan={plan}
                canChange={draft.canChangeStructure}
                busy={busy}
                onRegion={setRegion}
                onCell={setCell}
              />
            ) : (
              <ul className="max-h-40 list-disc space-y-1 overflow-y-auto pl-4 text-sm text-amber-700/90 sm:max-h-none dark:text-amber-400/90">
                {draft.notes.slice(0, 12).map((note, i) => (
                  <li key={i}>{note}</li>
                ))}
              </ul>
            )}
          </div>
        </>
      ) : null}
    </div>
  )
}

/**
 * The regions and cells this list would create, each with a switch.
 *
 * Switched **on** by default, because the overwhelmingly common case is a
 * list from a cell that genuinely is new and the reviewer agreeing with it.
 * Switching one off is not a loss of data: the people under it fall back to
 * their region's "Unassigned" cell, where a region leader can still see and
 * chase them. Nobody ever lands nowhere.
 */
function StructurePanel({
  plan,
  canChange,
  busy,
  onRegion,
  onCell,
}: {
  plan: StructurePlan
  canChange: boolean
  busy: boolean
  onRegion: (key: string, create: boolean) => void
  onCell: (key: string, patch: Partial<PlannedCell>) => void
}) {
  return (
    <div className="space-y-0.5">
      {!canChange ? (
        <p className="mb-2 rounded-lg border border-accent/30 bg-card px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          Your role can add members but not create regions or cells, so these are switched off.
          Everyone here will go to their region’s <em>Unassigned</em> cell instead. Ask an
          administrator for “Create them” under cells and ministries.
        </p>
      ) : null}

      {plan.regions.map((region) => (
        <PlanRow
          key={region.key}
          badge="new"
          title={`Region · ${region.name}`}
          detail="Read from the list. No region by this name exists yet."
          on={region.create && canChange}
          disabled={busy || !canChange}
          onToggle={(on) => onRegion(region.key, on)}
        />
      ))}

      {plan.cells.map((cell) => (
        <div key={cell.key}>
          <PlanRow
            badge={cell.matchedCellId ? 'match?' : 'new'}
            title={`Cell · ${cell.name}`}
            detail={
              cell.matchedCellId
                ? `Looks like the existing “${cell.matchedCellName}” in ${cell.regionName}. Use that one rather than making a second.`
                : `New cell in ${cell.regionName} · ${cell.peopleCount} ${
                    cell.peopleCount === 1 ? 'person' : 'people'
                  } from your list`
            }
            on={cell.create && canChange}
            disabled={busy || !canChange}
            onToggle={(on) => onCell(cell.key, { create: on })}
          />

          {/*
           * The leader, only where the list named one and the reviewer can
           * act on it. Candidates carry the phone number because that is the
           * field that tells two people of the same name apart — which is
           * the entire difficulty with "Cell leader: Kwame".
           */}
          {cell.leaderText && cell.create && canChange ? (
            <div className="mb-2 ml-1 space-y-1.5 border-l-2 border-accent/25 pl-3">
              <p className="text-xs text-muted-foreground">
                The list says{' '}
                <span className="font-medium text-foreground">“{cell.leaderText}”</span> leads this
                cell.{' '}
                {cell.leaderCandidates.length === 0
                  ? 'Nobody on the roll matches that name, so it will be created without a leader.'
                  : 'Pick who that is, or leave it without one.'}
              </p>
              {cell.leaderCandidates.map((candidate) => (
                <button
                  key={candidate.memberId}
                  type="button"
                  disabled={busy}
                  aria-pressed={cell.leaderMemberId === candidate.memberId}
                  onClick={() => onCell(cell.key, { leaderMemberId: candidate.memberId })}
                  className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-sm ${
                    cell.leaderMemberId === candidate.memberId
                      ? 'border-primary bg-primary/10'
                      : 'bg-card hover:border-primary/40'
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{candidate.displayName}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[candidate.phoneDisplay, candidate.cellName, candidate.reason]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  {cell.leaderMemberId === candidate.memberId ? (
                    <Check className="size-4 shrink-0 text-primary" />
                  ) : null}
                </button>
              ))}
              {cell.leaderCandidates.length > 0 ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={cell.leaderMemberId === null}
                  onClick={() => onCell(cell.key, { leaderMemberId: null })}
                  className={`flex w-full items-center rounded-lg border px-2.5 py-1.5 text-left text-sm italic ${
                    cell.leaderMemberId === null
                      ? 'border-primary bg-primary/10'
                      : 'bg-card text-muted-foreground hover:border-primary/40'
                  }`}
                >
                  None of these — create the cell without a leader
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ))}

      <p className="pt-1.5 text-xs leading-relaxed text-muted-foreground">
        Nothing is created until you press <span className="font-medium">Add</span>. Switch a row
        off and the people under it go to that region’s <em>Unassigned</em> cell instead — still
        visible to a region leader, never nowhere.
      </p>
    </div>
  )
}

function PlanRow({
  badge,
  title,
  detail,
  on,
  disabled,
  onToggle,
}: {
  badge: 'new' | 'match?'
  title: string
  detail: string
  on: boolean
  disabled: boolean
  onToggle: (on: boolean) => void
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 border-b border-accent/15 py-2 last:border-b-0">
      <Badge
        variant="outline"
        className={`mt-0.5 shrink-0 ${badge === 'new' ? 'border-accent/40 text-accent' : ''}`}
      >
        {badge}
      </Badge>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{detail}</span>
      </span>
      <Switch
        checked={on}
        disabled={disabled}
        onCheckedChange={onToggle}
        className="mt-0.5 shrink-0"
      />
    </label>
  )
}

/* ------------------------------------------------------------------ */
/* The bulk toolbar                                                   */
/* ------------------------------------------------------------------ */

/**
 * Bulk actions for the selected rows.
 *
 * Disabled until something is selected, which is the point: these change
 * many records at once, so the control should be visibly inert until it has
 * a target. The alternative — acting on "everything" when nothing is picked
 * — is the shape of an accident nobody can undo from this screen.
 */
function BulkToolbar({
  selectedCount,
  allSelectedPresent,
  mayMarkPresent,
  serviceChosen,
  busy,
  onStage,
  onPresent,
  onDrop,
  onKeepBoth,
  onClear,
  onlyAttention,
  setOnlyAttention,
  attentionCount,
  total,
  cells,
  cellId,
  setCellId,
  services,
  serviceId,
  setServiceId,
}: {
  selectedCount: number
  /** True when every selected row is already marked present. */
  allSelectedPresent: boolean
  mayMarkPresent: boolean
  serviceChosen: boolean
  busy: boolean
  onStage: (stage: MembershipStage) => void
  onPresent: (present: boolean) => void
  onDrop: (dropped: boolean) => void
  onKeepBoth: () => void
  onClear: () => void
  onlyAttention: boolean
  setOnlyAttention: (v: boolean) => void
  attentionCount: number
  total: number
  cells: CellChoice[]
  cellId: string
  setCellId: (v: string) => void
  services: { id: string; date: string; typeName: string; canMarkPresent?: boolean }[]
  serviceId: string
  setServiceId: (v: string) => void
}) {
  const none = selectedCount === 0
  const disabled = none || busy

  return (
    <div className="space-y-2 border-b px-3 py-3 sm:px-4">
      <div className="flex items-center gap-2">
        <FilterChip
          active={!onlyAttention}
          onClick={() => setOnlyAttention(false)}
          label="All"
          count={total}
        />
        <FilterChip
          active={onlyAttention}
          onClick={() => setOnlyAttention(true)}
          label="Needs check"
          count={attentionCount}
          tone="warn"
        />
        {none ? null : (
          <span className="ml-auto truncate text-xs font-medium">{selectedCount} selected</span>
        )}
      </div>

      {/*
       * Batch settings, above the bulk actions on purpose.
       *
       * Marking somebody present is meaningless until you have said present
       * at WHAT, so the gathering has to be picked first — and the control
       * that gates the toggle has to sit above it, not below the table
       * where the previous version put it. There the toggle was disabled
       * for a reason that was off-screen.
       */}
      <div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
        {/*
         * Region then cell, the same pair as the member form. A flat list of
         * every cell in the church was readable at a dozen and is not at
         * sixty, and the region here is a filter rather than a saved field —
         * only the cell id is ever sent.
         *
         * This is the fallback for anyone the list did not place. A row that
         * named its own cell keeps it; this does not override them.
         */}
        <div className="col-span-2 min-w-0 space-y-1 sm:w-[320px]">
          <Label className="text-xs text-muted-foreground">
            Into cell · for anyone the list did not place
          </Label>
          <RegionCellPicker
            idPrefix="bulk-cell"
            cells={cells}
            value={cellId === 'unassigned' ? null : cellId}
            onChange={(id) => setCellId(id ?? 'unassigned')}
            showLabels={false}
            showHints={false}
            className="grid grid-cols-2 gap-2"
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Registered at</Label>
          <Select value={serviceId} onValueChange={setServiceId}>
            <SelectTrigger size="sm" className="w-full sm:w-[205px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Not at a gathering</SelectItem>
              {services.map((sv) => (
                <SelectItem key={sv.id} value={sv.id}>
                  {formatServiceDate(sv.date)} · {sv.typeName}
                  {sv.canMarkPresent ? '' : ' (closed)'}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/*
       * Hidden entirely until something is selected.
       *
       * On a phone six disabled buttons are most of the screen, spent on
       * controls that cannot do anything yet. The row appears when it has a
       * target, which is also the clearest possible signal of what
       * selection is *for*. On a wide screen it stays visible-but-disabled,
       * where the space costs nothing and discoverability is worth more.
       */}
      <div
        className={`${none ? 'hidden lg:flex' : 'flex'} -mx-3 flex-nowrap items-center gap-2 overflow-x-auto px-3 pb-1 sm:-mx-4 sm:px-4 lg:flex-wrap lg:overflow-visible`}
      >
        <Select disabled={disabled} value="" onValueChange={(v) => onStage(v as MembershipStage)}>
          <SelectTrigger size="sm" className="w-[150px]">
            <SelectValue placeholder="Set stage" />
          </SelectTrigger>
          <SelectContent>
            {MEMBERSHIP_STAGES.map((stage) => (
              <SelectItem key={stage} value={stage}>
                {MEMBERSHIP_STAGE_LABELS[stage]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/*
         * One toggle, not two buttons.
         *
         * "Mark present" and "Not present" side by side read as a choice
         * between two unknowns — neither says what the selection currently
         * is, so you cannot tell what pressing either one would change.
         * A toggle states the state and flips it, which is the same number
         * of taps and one less thing to work out.
         */}
        <Button
          type="button"
          variant={allSelectedPresent ? 'default' : 'outline'}
          size="sm"
          className="shrink-0"
          disabled={disabled || !mayMarkPresent}
          onClick={() => onPresent(!allSelectedPresent)}
          title={
            mayMarkPresent
              ? undefined
              : serviceChosen
                ? 'That gathering’s roll is closed.'
                : 'Choose a gathering first.'
          }
        >
          <Check className="size-3.5" />
          {allSelectedPresent ? 'Present' : 'Mark present'}
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={disabled}
          onClick={onKeepBoth}
          title="Keep these even though somebody similar is on the roll"
        >
          Keep both
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          className="shrink-0 text-destructive hover:text-destructive"
          onClick={() => onDrop(true)}
        >
          <Trash2 className="size-3.5" />
          Drop
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => onDrop(false)}
        >
          <Undo2 className="size-3.5" />
          Restore
        </Button>

        {!none ? (
          <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={onClear}>
            Clear
          </Button>
        ) : null}

        {!none && !mayMarkPresent ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            {serviceChosen ? 'That roll is closed' : 'Pick a gathering to mark attendance'}
          </span>
        ) : null}
      </div>
    </div>
  )
}

function FilterChip({
  active,
  onClick,
  label,
  count,
  tone,
}: {
  active: boolean
  onClick: () => void
  label: string
  count: number
  tone?: 'warn'
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
        active ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted'
      }`}
    >
      {count > 0 && tone ? <span className="size-1.5 rounded-full bg-amber-500" /> : null}
      {label}
      <span className={active ? 'opacity-70' : ''}>{count}</span>
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* The table                                                          */
/* ------------------------------------------------------------------ */

function DraftTable({
  rows,
  onlyAttention,
  selected,
  setSelected,
  focusedId,
  setFocusedId,
}: {
  rows: DraftRow[]
  onlyAttention: boolean
  selected: Record<string, true>
  setSelected: (next: Record<string, true>) => void
  focusedId: string | null
  setFocusedId: (id: string) => void
}) {
  const visible = useMemo(
    () => (onlyAttention ? rows.filter((r) => !r.dropped && liveFlags(r).length > 0) : rows),
    [rows, onlyAttention],
  )

  /*
   * The table is here for row selection and the filtered row model; the
   * cells are hand-rendered below, because each one mixes a flag badge, a
   * sub-line and a focus button rather than being a single value. So the
   * column defs exist to give the selection something to hang off, and are
   * deliberately minimal.
   */
  const columns = useMemo(() => [helper.display({ id: 'person', header: 'Name' })], [])

  const table = useTable({
    features,
    columns,
    data: visible,
    getRowId: (row) => row.id,
    state: { rowSelection: selected },
    onRowSelectionChange: (updater) =>
      setSelected(typeof updater === 'function' ? updater(selected) : updater),
  })

  const allVisibleSelected = visible.length > 0 && visible.every((r) => selected[r.id])

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-10 bg-background">
          <tr className="border-b">
            <th className="w-10 px-3 py-2">
              <input
                type="checkbox"
                aria-label="Select everybody shown"
                className="size-4 accent-[var(--primary)]"
                checked={allVisibleSelected}
                onChange={() => {
                  const next = { ...selected }
                  for (const r of visible) {
                    if (allVisibleSelected) delete next[r.id]
                    else next[r.id] = true
                  }
                  setSelected(next)
                }}
              />
            </th>
            <th className="px-2 py-2 text-left font-medium text-muted-foreground">Name</th>
            {/*
             * Stage and Present are hidden on a phone and folded into the
             * sub-line under the name instead. Five columns do not fit in
             * 430px: the previous version pushed the flag badge off the
             * right edge, which hid the single most important thing on the
             * row — that a record needs attention.
             */}
            <th className="hidden px-2 py-2 text-left font-medium text-muted-foreground sm:table-cell">
              Stage
            </th>
            <th className="hidden px-2 py-2 text-left font-medium text-muted-foreground sm:table-cell">
              Present
            </th>
            <th className="px-2 py-2">
              <span className="sr-only">Problems</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {table.getRowModel().rows.length === 0 ? (
            <tr>
              <td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">
                Nothing here needs checking.
              </td>
            </tr>
          ) : (
            table.getRowModel().rows.map((tableRow) => {
              const row = tableRow.original
              const flags = liveFlags(row)
              const blocked = isBlocked(row)
              const headline: RowFlag | undefined =
                flags.find((f) => ROW_FLAG_INFO[f].blocking) ??
                flags.find((f) => f !== 'no-phone') ??
                flags[0]

              return (
                <tr
                  key={tableRow.id}
                  className={`border-b transition-colors ${
                    row.id === focusedId ? 'bg-muted' : 'hover:bg-muted/50'
                  } ${row.dropped ? 'opacity-50' : ''}`}
                >
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--primary)]"
                      aria-label={`Select ${row.person.name}`}
                      checked={tableRow.getIsSelected()}
                      onChange={tableRow.getToggleSelectedHandler()}
                    />
                  </td>
                  <td className="max-w-0 px-2 py-2">
                    <button
                      type="button"
                      aria-label={`Check ${row.person.name}'s details`}
                      className="block w-full truncate text-left"
                      onClick={() => setFocusedId(row.id)}
                    >
                      <span className={`font-medium ${row.dropped ? 'line-through' : ''}`}>
                        {row.person.name}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {row.dropped ? 'Dropped' : describeRow(row)}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground sm:hidden">
                        {MEMBERSHIP_STAGE_LABELS[row.stage]}
                        {row.present ? ' · Present' : ''}
                      </span>
                    </button>
                  </td>
                  <td className="hidden px-2 py-2 text-muted-foreground sm:table-cell">
                    {MEMBERSHIP_STAGE_LABELS[row.stage]}
                  </td>
                  <td className="hidden px-2 py-2 text-muted-foreground sm:table-cell">
                    {row.present ? 'Yes' : <span className="opacity-50">—</span>}
                  </td>
                  <td className="w-px px-2 py-2 whitespace-nowrap" aria-label="Problems">
                    {headline && !row.dropped ? (
                      <Badge variant={blocked ? 'destructive' : 'outline'}>
                        {ROW_FLAG_INFO[headline].label}
                      </Badge>
                    ) : null}
                  </td>
                </tr>
              )
            })
          )}
        </tbody>
      </table>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* The detail pane                                                    */
/* ------------------------------------------------------------------ */

const MONTH_OPTIONS = [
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

function RowDetail({
  row,
  busy,
  mayMarkPresent,
  serviceChosen,
  onPatch,
  onPatchPerson,
}: {
  row: DraftRow
  busy: boolean
  mayMarkPresent: boolean
  serviceChosen: boolean
  onPatch: (change: Partial<DraftRow>) => void
  onPatchPerson: (change: Partial<ExtractedPerson>) => void
}) {
  const flags = liveFlags(row)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {row.person.name}
        </p>
        {row.dropped ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onPatch({ dropped: false })}
          >
            <Undo2 className="size-4" />
            Put back
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={() => onPatch({ dropped: true })}
          >
            <Trash2 className="size-4" />
            Drop
          </Button>
        )}
      </div>

      {/* This person's stage and attendance, independent of everyone else's. */}
      <div className="grid grid-cols-2 gap-3 rounded-xl border bg-background p-3">
        <Field label="Stage">
          <Select value={row.stage} onValueChange={(v) => onPatch({ stage: v as MembershipStage })}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MEMBERSHIP_STAGES.map((stage) => (
                <SelectItem key={stage} value={stage}>
                  {MEMBERSHIP_STAGE_LABELS[stage]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Attendance">
          <label className="flex h-9 cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-[var(--primary)]"
              disabled={busy || !mayMarkPresent}
              checked={row.present}
              onChange={(e) => onPatch({ present: e.target.checked })}
            />
            <span className={mayMarkPresent ? '' : 'text-muted-foreground'}>
              {mayMarkPresent
                ? 'Was present'
                : serviceChosen
                  ? 'Roll is closed'
                  : 'Pick a gathering'}
            </span>
          </label>
        </Field>
      </div>

      {flags
        .filter((f) => f !== 'possible-duplicate')
        .map((flag) => (
          <div
            key={flag}
            className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs leading-relaxed ${
              ROW_FLAG_INFO[flag].blocking
                ? 'border-destructive/30 bg-destructive/5 text-destructive'
                : 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-400'
            }`}
          >
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span>{ROW_FLAG_INFO[flag].hint}</span>
          </div>
        ))}

      {row.matches.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-3">
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
            {row.keepDespiteMatch
              ? 'Keeping both, even though somebody similar is on the roll:'
              : 'Somebody on the roll looks like this person:'}
          </p>
          <ul className="space-y-1.5">
            {row.matches.map((match) => (
              <li key={match.memberId} className="text-sm">
                <span className="font-medium">{match.displayName}</span>
                {match.phoneDisplay ? (
                  <span className="text-muted-foreground"> · {match.phoneDisplay}</span>
                ) : null}
                {match.cellName ? (
                  <span className="text-muted-foreground"> · {match.cellName}</span>
                ) : null}
                <span className="block text-xs text-muted-foreground">
                  {match.reasons.join(', ')}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex gap-2 pt-1">
            {row.keepDespiteMatch ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => onPatch({ keepDespiteMatch: false })}
              >
                Undo
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => onPatch({ keepDespiteMatch: true })}
                >
                  Keep both
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => onPatch({ dropped: true })}
                >
                  Already on the roll — drop
                </Button>
              </>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Either way nothing is merged. A close match is sent to the Duplicates queue for somebody
            to settle.
          </p>
        </div>
      ) : null}

      <Field label="Name">
        <DebouncedInput
          value={row.person.name}
          disabled={busy}
          onCommit={(value) => onPatchPerson({ name: value })}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Phone">
          <DebouncedInput
            value={row.person.phone ?? ''}
            placeholder="None"
            disabled={busy}
            onCommit={(value) => onPatchPerson({ phone: value.trim() || null })}
          />
          {row.phoneE164 ? (
            <p className="mt-1 text-xs text-muted-foreground">Will be saved as {row.phoneE164}</p>
          ) : null}
        </Field>
        <Field label="Gender">
          <Select
            value={row.person.gender ?? 'unknown'}
            onValueChange={(v) =>
              onPatchPerson({ gender: v === 'unknown' ? null : (v as 'male' | 'female') })
            }
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="unknown">Not given</SelectItem>
              <SelectItem value="male">Male</SelectItem>
              <SelectItem value="female">Female</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Field label="Birth day">
          <DebouncedInput
            value={row.person.birthDay === null ? '' : String(row.person.birthDay)}
            placeholder="—"
            disabled={busy}
            onCommit={(value) => {
              const n = Number.parseInt(value, 10)
              onPatchPerson({ birthDay: Number.isFinite(n) ? n : null })
            }}
          />
        </Field>
        <Field label="Birth month">
          <Select
            value={row.person.birthMonth === null ? 'none' : String(row.person.birthMonth)}
            onValueChange={(v) =>
              onPatchPerson({ birthMonth: v === 'none' ? null : Number.parseInt(v, 10) })
            }
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">—</SelectItem>
              {MONTH_OPTIONS.map((month, i) => (
                <SelectItem key={month} value={String(i + 1)}>
                  {month}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Birth year">
          <DebouncedInput
            value={row.person.birthYear === null ? '' : String(row.person.birthYear)}
            placeholder="—"
            disabled={busy}
            onCommit={(value) => {
              const n = Number.parseInt(value, 10)
              onPatchPerson({ birthYear: Number.isFinite(n) ? n : null })
            }}
          />
        </Field>
      </div>

      <Field label="Email">
        <DebouncedInput
          value={row.person.email ?? ''}
          placeholder="None"
          disabled={busy}
          onCommit={(value) => onPatchPerson({ email: value.trim() || null })}
        />
      </Field>

      <Field label="Address">
        <DebouncedInput
          value={row.person.residentialAddress ?? ''}
          placeholder="None"
          disabled={busy}
          onCommit={(value) => onPatchPerson({ residentialAddress: value.trim() || null })}
        />
      </Field>

      <Field label="Note">
        <DebouncedInput
          value={row.person.note ?? ''}
          placeholder="Anything else said about them"
          disabled={busy}
          onCommit={(value) => onPatchPerson({ note: value.trim() || null })}
        />
      </Field>

      {/*
       * The verbatim source. The most important thing on this pane: it is
       * how a reviewer tells a correct reading from a confident invention.
       */}
      <div className="space-y-1.5">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Read from
        </p>
        <pre className="overflow-x-auto rounded-lg border bg-background px-3 py-2 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
          {row.person.sourceText}
        </pre>
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  )
}

/**
 * A text field that posts on blur rather than on every keystroke.
 *
 * Every commit is a server round trip that re-runs the checks, so committing
 * per character would be both wasteful and jumpy — the value would be
 * replaced underneath the cursor mid-word.
 */
function DebouncedInput({
  value,
  placeholder,
  disabled,
  onCommit,
}: {
  value: string
  placeholder?: string
  disabled?: boolean
  onCommit: (value: string) => void
}) {
  /*
   * `seen` is the last value the server sent. Adjusted during render rather
   * than in an effect — the documented React pattern for "reset state when a
   * prop changes"; an effect would paint the stale value for a frame first.
   */
  const [state, setState] = useState({ local: value, seen: value })
  if (state.seen !== value) setState({ local: value, seen: value })
  const local = state.local
  const setLocal = (next: string) => setState({ local: next, seen: value })

  return (
    <Input
      value={local}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => setLocal(e.target.value)}
      onBlur={() => {
        if (local !== value) onCommit(local)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          if (local !== value) onCommit(local)
        }
        if (e.key === 'Escape') setLocal(value)
      }}
    />
  )
}

/* ------------------------------------------------------------------ */
/* The big-spreadsheet summary                                        */
/* ------------------------------------------------------------------ */

/**
 * What a ~1,000-row sheet shows instead of a table.
 *
 * Counts and problems, said plainly, including the two things somebody is
 * entitled to know before pressing the button: that nothing is discarded for
 * bad data, and that duplicates go to a queue rather than being merged.
 */
function BigDraftSummary({
  draft,
  summary,
}: {
  draft: Draft
  summary: ReturnType<typeof summarise>
}) {
  return (
    <div className="space-y-4 px-6 py-5">
      <div className="rounded-xl border bg-card p-4">
        <p className="text-lg font-medium">
          {summary.importable.toLocaleString()} people ready to add
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          Too many to check one by one, so here is what the file contains. Every row is kept —
          nobody is discarded for bad data, the problem is recorded against them.
        </p>
      </div>

      {summary.blocked > 0 ? (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            {summary.blocked.toLocaleString()} rows hold a value the database cannot store (a broken
            phone number, an impossible birthday). Fix them in the spreadsheet and upload it again.
          </span>
        </div>
      ) : null}

      {draft.notes.length > 0 ? (
        <div className="space-y-1 rounded-xl border bg-muted/40 p-4 text-sm">
          <p className="font-medium">What the file looked like</p>
          <ul className="space-y-0.5 text-muted-foreground">
            {draft.notes.map((note, i) => (
              <li key={i}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        Anybody who looks like somebody already on the roll goes to the Duplicates queue after the
        import. Nothing is ever merged automatically.
      </p>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* The footer                                                         */
/* ------------------------------------------------------------------ */

function ReviewFooter({
  summary,
  presentCount,
  mayMarkPresent,
  busy,
  discarding,
  onDiscard,
  onSaveForLater,
  onImport,
}: {
  summary: ReturnType<typeof summarise>
  presentCount: number
  mayMarkPresent: boolean
  busy: boolean
  discarding: boolean
  onDiscard: () => void
  onSaveForLater: () => void
  onImport: () => void
}) {
  return (
    <div className="border-t px-4 py-3 sm:px-6 sm:py-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
        {presentCount > 0 && mayMarkPresent ? (
          <p className="text-xs text-muted-foreground">{presentCount} will be marked present</p>
        ) : (
          <span />
        )}

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="sm:h-9"
            disabled={discarding}
            onClick={onDiscard}
          >
            {discarding ? 'Discarding…' : 'Start over'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="sm:h-9"
            onClick={onSaveForLater}
          >
            Save for later
          </Button>
          {/*
           * Disabled while anything is blocked, because the server refuses
           * the whole batch in that case — it does not import the good rows
           * and skip the bad ones. An enabled button would promise a partial
           * import that cannot happen.
           */}
          <Button
            className="flex-1 sm:flex-none"
            disabled={busy || summary.blocked > 0 || summary.importable === 0}
            onClick={onImport}
          >
            {busy ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Importing…
              </>
            ) : (
              `Add ${summary.importable.toLocaleString()} ${summary.importable === 1 ? 'member' : 'members'}`
            )}
          </Button>
        </div>
      </div>

      {summary.blocked > 0 ? (
        <p className="mt-2 text-xs text-muted-foreground sm:text-right">
          {summary.blocked} record{summary.blocked === 1 ? '' : 's'} still{' '}
          {summary.blocked === 1 ? 'needs' : 'need'} fixing before any of this can be added.
        </p>
      ) : summary.importable === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground sm:text-right">
          Every record has been dropped. There is nothing left to add.
        </p>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Step 3 — what happened                                             */
/* ------------------------------------------------------------------ */

function DoneStep({ outcome, onClose }: { outcome: Outcome; onClose: () => void }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-2xl font-light">
          {outcome.inserted.toLocaleString()}{' '}
          {outcome.inserted === 1 ? 'member added' : 'members added'}
        </DialogTitle>
        <DialogDescription>They are on the roll now and can be marked present.</DialogDescription>
      </DialogHeader>

      <div className="mt-4 space-y-3 rounded-xl border bg-card p-4 text-sm">
        {/*
         * Said out loud, because this is the half of the import that changed
         * the shape of the church rather than its roll. Somebody who skimmed
         * the Structure tab should still learn here that a region now exists
         * that did not before.
         */}
        {outcome.regionsCreated > 0 || outcome.cellsCreated > 0 || outcome.leadersSet > 0 ? (
          <p className="text-muted-foreground">
            {[
              outcome.regionsCreated > 0
                ? `${outcome.regionsCreated} ${outcome.regionsCreated === 1 ? 'region' : 'regions'}`
                : null,
              outcome.cellsCreated > 0
                ? `${outcome.cellsCreated} ${outcome.cellsCreated === 1 ? 'cell' : 'cells'}`
                : null,
              outcome.leadersSet > 0
                ? `${outcome.leadersSet} ${outcome.leadersSet === 1 ? 'leader' : 'leaders'}`
                : null,
            ]
              .filter(Boolean)
              .join(' and ')}{' '}
            created from the list. You can change any of it under cells and ministries.
          </p>
        ) : null}
        {outcome.markedPresent > 0 ? (
          <p className="text-muted-foreground">
            {outcome.markedPresent} {outcome.markedPresent === 1 ? 'was' : 'were'} marked present at
            the gathering you chose.
          </p>
        ) : null}
        {outcome.skipped > 0 ? (
          <p className="text-muted-foreground">
            {outcome.skipped} {outcome.skipped === 1 ? 'record was' : 'records were'} dropped during
            review and not added.
          </p>
        ) : null}
        {outcome.duplicatesQueued > 0 ? (
          <p className="text-muted-foreground">
            {outcome.duplicatesQueued} possible duplicate
            {outcome.duplicatesQueued === 1 ? '' : 's'} went to the Duplicates queue. Nothing was
            merged.
          </p>
        ) : (
          <p className="text-muted-foreground">Nothing else looked like a duplicate.</p>
        )}
        <Button variant="outline" className="w-full" onClick={onClose}>
          Close
        </Button>
      </div>
    </>
  )
}
