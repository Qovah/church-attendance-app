import { BackLink } from '@/components/back-link'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useBlocker, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Copy, FlaskConical, History, Pause, Play, Save } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { WorkflowGraph } from '@/lib/automations/types'
import { validateGraph } from '@/lib/automations/validation'
import {
  fetchAutomationOptions,
  saveAutomation,
  runAutomationManually,
  setAutomationStatus,
  simulateAutomation,
} from '@/lib/server/automations'
import { Choice, Field } from './fields'
import { WorkflowBuilder } from './workflow-builder'

const subscribeToPlatform = () => () => {}
const platformShortcut = () => (navigator.userAgent.includes('Mac') ? '⌘S' : 'Ctrl+S')
const serverShortcut = () => 'Ctrl+S'

type EditorInitial = {
  id?: string
  name: string
  graph: WorkflowGraph
  status: string
  canRunManually?: boolean
  version?: number
}

export function AutomationEditor({
  initial,
  history,
}: {
  initial: EditorInitial
  history?: ReactNode
}) {
  const [name, setName] = useState(initial.name)
  const [graph, setGraph] = useState(initial.graph)
  const [dirty, setDirty] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const manualRequest = useRef<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [sampleId, setSampleId] = useState('')
  const saveShortcut = useSyncExternalStore(subscribeToPlatform, platformShortcut, serverShortcut)
  const previewFocus = useRef<HTMLButtonElement | null>(null)
  const savedNavigation = useRef(false)
  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !savedNavigation.current,
    enableBeforeUnload: () => dirty,
    withResolver: true,
  })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const active = initial.status === 'active'
  const options = useQuery({
    queryKey: ['automation-options'],
    queryFn: () => fetchAutomationOptions(),
  })
  const errors = validateGraph(graph)
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['automations'] })
    void queryClient.invalidateQueries({ queryKey: ['automation', initial.id] })
  }
  const save = useMutation({
    mutationFn: (duplicate: boolean) =>
      saveAutomation({
        data: {
          ...(initial.id && !duplicate ? { id: initial.id } : {}),
          name: duplicate ? `${name} (copy)` : name,
          graph,
        },
      }),
    onSuccess: (result) => {
      savedNavigation.current = true
      setDirty(false)
      refresh()
      toast.success('Workflow saved as a draft.')
      void navigate({ to: '/automations/$automationId', params: { automationId: result.id } })
    },
    onError: (error: Error) => toast.error(error.message),
  })
  const status = useMutation({
    mutationFn: (next: 'active' | 'paused' | 'archived') => {
      if (!initial.id) throw new Error('Save this workflow first.')
      return setAutomationStatus({ data: { id: initial.id, status: next } })
    },
    onSuccess: () => {
      refresh()
      setPreviewOpen(false)
      toast.success('Workflow status updated.')
    },
    onError: (error: Error) => toast.error(error.message),
  })
  const preview = useMutation({
    mutationFn: () =>
      simulateAutomation({ data: { graph, ...(sampleId ? { memberId: sampleId } : {}) } }),
    onError: (error: Error) => toast.error(error.message),
  })
  const manual = useMutation({
    mutationFn: () => {
      if (!initial.id) throw new Error('Publish this workflow first.')
      manualRequest.current ??= crypto.randomUUID()
      return runAutomationManually({ data: { id: initial.id, requestId: manualRequest.current } })
    },
    onSuccess: (result) => {
      manualRequest.current = null
      setManualOpen(false)
      refresh()
      toast.success(`${result.started} executions queued for ${result.matched} matching people.`, {
        description: 'Re-entry rules may exclude people who have already run this workflow.',
      })
    },
    onError: (error: Error) => toast.error(error.message),
  })
  const busy = save.isPending || status.isPending || manual.isPending
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 's' &&
        !active &&
        !previewOpen
      ) {
        event.preventDefault()
        if (!busy && name.trim()) save.mutate(false)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [active, previewOpen, busy, name, save])
  const changeGraph = (next: WorkflowGraph) => {
    if (!active) {
      savedNavigation.current = false
      setGraph(next)
      setDirty(true)
      preview.reset()
    }
  }
  const toolbar = (
    <div className="flex min-w-0 flex-[1_1_190px] items-center gap-2">
      <Button asChild variant="ghost" size="icon" aria-label="Back to automations">
        <BackLink to="/automations">
          <ArrowLeft />
          Back
        </BackLink>
      </Button>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label className="sr-only" htmlFor="workflow-name">
          Workflow name
        </label>
        <Input
          id="workflow-name"
          className="h-11 min-w-0 border-transparent bg-transparent px-1 font-display text-lg shadow-none"
          placeholder="Untitled automation"
          value={name}
          disabled={active || busy}
          onChange={(event) => {
            savedNavigation.current = false
            setName(event.target.value)
            setDirty(true)
          }}
        />
        <div className="flex items-center gap-2 pl-1">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            {initial.status}
            {initial.version ? ` · Revision ${initial.version}` : ''}
          </span>
          {dirty ? (
            <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <span className="size-1 rounded-full bg-accent" />
              Unsaved
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
  const actions = (
    <>
      {history ? (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Execution history"
          onClick={() => setHistoryOpen(true)}
        >
          <History />
          <span className="hidden lg:inline">History</span>
        </Button>
      ) : null}
      {initial.id ? (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Duplicate workflow"
          disabled={busy}
          onClick={() => save.mutate(true)}
        >
          <Copy />
          <span className="hidden xl:inline">Duplicate</span>
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        aria-label="Preview workflow"
        disabled={preview.isPending || errors.length > 0}
        onClick={(event) => {
          previewFocus.current = event.currentTarget
          setPreviewOpen(true)
          preview.mutate()
        }}
      >
        <FlaskConical />
        <span className="hidden md:inline">{preview.isPending ? 'Simulating…' : 'Preview'}</span>
      </Button>
      {active && graph.trigger.kind === 'manual' && initial.canRunManually ? (
        <Button size="sm" disabled={busy} onClick={() => setManualOpen(true)}>
          <Play /> Run now
        </Button>
      ) : null}
      {active ? (
        <Button size="sm" disabled={busy} onClick={() => status.mutate('paused')}>
          <Pause />
          Pause to edit
        </Button>
      ) : (
        <>
          <Button
            variant="outline"
            size="sm"
            title={`Save draft ${saveShortcut}`}
            aria-label={`Save draft ${saveShortcut}`}
            disabled={busy || !name.trim()}
            onClick={() => save.mutate(false)}
          >
            <Save />
            <span className="hidden lg:inline">{save.isPending ? 'Saving…' : 'Save draft'}</span>
          </Button>
          <Button
            size="sm"
            disabled={
              busy || !initial.id || dirty || errors.length > 0 || initial.status === 'archived'
            }
            onClick={(event) => {
              previewFocus.current = event.currentTarget
              setPreviewOpen(true)
              preview.mutate()
            }}
          >
            <Play />
            Publish
          </Button>
        </>
      )}
    </>
  )
  return (
    <div className="relative size-full min-h-0 overflow-hidden">
      <WorkflowBuilder
        graph={graph}
        onChange={changeGraph}
        options={options.data ?? { members: [], staff: [], groups: [], segments: [] }}
        toolbar={toolbar}
        actions={actions}
        readOnly={active || busy || options.isPending || options.isError}
      />
      {options.isPending ? (
        <output className="pointer-events-none absolute inset-x-4 bottom-16 text-center text-xs text-muted-foreground">
          Loading people and audiences…
        </output>
      ) : options.isError ? (
        <div
          role="alert"
          className="absolute bottom-16 left-1/2 w-[min(420px,90%)] -translate-x-1/2 rounded-xl border bg-card p-4 shadow-lg"
        >
          <p className="text-sm">Could not load workflow options. {options.error.message}</p>
          <Button variant="outline" className="mt-3" onClick={() => void options.refetch()}>
            Try again
          </Button>
        </div>
      ) : null}
      <Dialog
        open={manualOpen}
        onOpenChange={(open) => {
          if (!manual.isPending) setManualOpen(open)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Run {name} now?</DialogTitle>
            <DialogDescription>
              Queue the published revision for people matching its start conditions. This can send
              messages or change records as configured. Re-entry rules and allowed dates still
              apply; messages follow the workflow’s sending hours and limits. Use Preview to inspect
              the matching audience before running.
            </DialogDescription>
          </DialogHeader>
          {manual.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {manual.error.message}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={manual.isPending}
              onClick={() => setManualOpen(false)}
            >
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => manual.mutate()}>
              {manual.isPending ? 'Queueing…' : manual.isError ? 'Retry start' : 'Run now'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Execution history</DialogTitle>
            <DialogDescription>The latest executions and their recorded steps.</DialogDescription>
          </DialogHeader>
          {history}
          {initial.id && !active && initial.status !== 'archived' ? (
            <div className="flex justify-end border-t pt-4">
              <Button variant="ghost" disabled={busy} onClick={() => status.mutate('archived')}>
                Archive workflow
              </Button>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open && blocker.status === 'blocked') blocker.reset()
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Leave without saving?</DialogTitle>
            <DialogDescription>
              Your workflow has unsaved changes. Stay here to save them, or discard these edits and
              leave.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                if (blocker.status === 'blocked') blocker.reset()
              }}
            >
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (blocker.status === 'blocked') blocker.proceed()
              }}
            >
              Discard and leave
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent
          className="max-h-[85vh] overflow-auto sm:max-w-2xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            previewFocus.current?.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle>Preview {name || 'workflow'}</DialogTitle>
            <DialogDescription>
              Simulation sends no messages and changes no records. Future events and values may
              change which path a person takes.
            </DialogDescription>
          </DialogHeader>
          <Field label="Sample person">
            {(id) => (
              <Choice
                id={id}
                value={sampleId}
                options={[
                  { value: '', label: 'First matching person' },
                  ...(options.data?.members.map((member) => ({
                    value: member.id,
                    label: member.name,
                  })) ?? []),
                ]}
                onChange={(value) => {
                  setSampleId(value)
                  preview.reset()
                }}
              />
            )}
          </Field>
          <Button variant="outline" disabled={preview.isPending} onClick={() => preview.mutate()}>
            {preview.isPending ? 'Simulating…' : 'Run simulation'}
          </Button>
          {preview.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {preview.error.message}
            </p>
          ) : null}
          {preview.data ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm">
                <strong>{preview.data.matches}</strong> people currently match the trigger
                conditions. Event workflows require a matching event; manual workflows require Run
                now.
              </p>
              <p className="text-xs text-muted-foreground">
                Activation:{' '}
                {graph.trigger.kind === 'manual'
                  ? 'only when Run now is chosen'
                  : graph.policies.includeExisting
                    ? 'include existing condition matches'
                    : 'new qualifying activity only'}{' '}
                · SMS hours: {graph.policies.sendStart}–{graph.policies.sendEnd} Accra · daily
                limit: {graph.policies.dailyCap}.
              </p>
              {preview.data.smsEstimate ? (
                <div className="rounded-lg border bg-muted/30 p-3">
                  <p className="text-sm font-medium">
                    SMS estimate: {preview.data.smsEstimate.minimumUnits} units for the currently
                    reachable actions.
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {preview.data.smsEstimate.note} This is an estimate, not a quoted charge or
                    spending limit.
                  </p>
                </div>
              ) : null}
              {preview.data.errors.length ? (
                <ul className="text-sm text-destructive">
                  {preview.data.errors.map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                </ul>
              ) : null}
              <ol className="flex flex-col gap-2">
                {preview.data.trace.map((step, index) => (
                  <li key={`${step.nodeId}-${index}`} className="rounded-lg border p-3">
                    <div className="flex justify-between gap-2 text-sm">
                      <span className="font-medium">{step.label}</span>
                      <Badge variant="outline">{step.status}</Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{step.message}</p>
                  </li>
                ))}
              </ol>
              {preview.data.trace.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No sample path available. Select a person to inspect this workflow.
                </p>
              ) : null}
            </div>
          ) : null}
          {dirty || !initial.id ? (
            <p className="text-sm text-muted-foreground">Save your draft before publishing.</p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPreviewOpen(false)}>
              Close preview
            </Button>
            {!active && initial.status !== 'archived' ? (
              <Button
                disabled={
                  !initial.id ||
                  dirty ||
                  busy ||
                  preview.isPending ||
                  !preview.data ||
                  errors.length > 0 ||
                  Boolean(preview.data.errors.length)
                }
                onClick={() => status.mutate('active')}
              >
                <Play />
                {status.isPending ? 'Publishing…' : 'Activate workflow'}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
