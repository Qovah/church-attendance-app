import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { CheckCheck, ClipboardList, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { tasksQueryOptions, taskAssigneesQueryOptions } from '@/lib/queries/work'
import { createTask, updateTaskStatus } from '@/lib/server/work'

export const Route = createFileRoute('/_app/tasks')({
  loader: ({ context }) => context.queryClient.ensureQueryData(tasksQueryOptions()),
  component: TasksPage,
})

function TasksPage() {
  const [status, setStatus] = useState<'open' | 'completed' | 'all'>('open')
  const [offset, setOffset] = useState(0)
  const { data } = useSuspenseQuery(tasksQueryOptions(status, offset))
  const queryClient = useQueryClient()
  const update = useMutation({
    mutationFn: (input: { id: string; status: 'open' | 'completed' }) =>
      updateTaskStatus({ data: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tasks'] }),
    onError: (error: Error) => toast.error(error.message),
  })

  return (
    <div className="mx-auto w-full max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-light">Follow-up tasks</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Work assigned to you or created by you, including tasks from automations.
          </p>
        </div>
        {data.canCreate ? <CreateTaskDialog /> : null}
      </header>

      <div className="mt-6 flex items-center gap-3">
        <Label htmlFor="task-status">Show</Label>
        <select
          id="task-status"
          value={status}
          className="h-11 rounded-md border bg-background px-3 text-sm"
          onChange={(event) => {
            const next = event.target.value
            if (next === 'open' || next === 'completed' || next === 'all') {
              setStatus(next)
              setOffset(0)
            }
          }}
        >
          <option value="open">Open tasks</option>
          <option value="completed">Completed tasks</option>
          <option value="all">All tasks</option>
        </select>
      </div>

      {data.rows.length === 0 ? (
        <div className="mt-6 flex gap-3 rounded-xl border border-dashed p-6">
          <ClipboardList className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div>
            <p className="font-medium">No {status === 'all' ? '' : status} tasks</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Assigned follow-ups will appear here.{' '}
              {data.canCreate ? 'Use New task to add one.' : 'Your team can assign work here.'}
            </p>
          </div>
        </div>
      ) : (
        <ul className="mt-5 space-y-3">
          {data.rows.map((task) => {
            const overdue =
              task.status === 'open' &&
              task.dueAt &&
              new Date(task.dueAt) < new Date(data.evaluatedAt)
            return (
              <li key={task.id} className="rounded-xl border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h2 className="break-words font-medium">{task.title}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {task.assigneeName ?? 'Unassigned'}
                      {task.memberName ? ` · ${task.memberName}` : ''}
                    </p>
                  </div>
                  <Badge variant={overdue ? 'destructive' : 'outline'}>
                    {overdue ? 'Overdue' : task.status === 'completed' ? 'Completed' : 'Open'}
                  </Badge>
                </div>
                {task.description ? (
                  <p className="mt-3 whitespace-pre-wrap break-words text-sm">{task.description}</p>
                ) : null}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-muted-foreground">
                    {task.dueAt
                      ? `Due ${new Date(task.dueAt).toLocaleString('en-GB', { timeZone: 'Africa/Accra' })} (Accra)`
                      : 'No due date'}
                  </p>
                  {data.canUpdate ? (
                    <Button
                      variant="outline"
                      className="h-11"
                      disabled={update.isPending}
                      onClick={() =>
                        update.mutate({
                          id: task.id,
                          status: task.status === 'completed' ? 'open' : 'completed',
                        })
                      }
                    >
                      <CheckCheck className="size-4" />
                      {update.isPending && update.variables?.id === task.id
                        ? 'Updating…'
                        : task.status === 'completed'
                          ? 'Reopen task'
                          : 'Mark completed'}
                    </Button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <div className="mt-5 flex items-center justify-between gap-3">
        <Button
          variant="outline"
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - 50))}
        >
          Previous
        </Button>
        <span className="text-sm text-muted-foreground">Page {Math.floor(offset / 50) + 1}</span>
        <Button variant="outline" disabled={!data.hasMore} onClick={() => setOffset(offset + 50)}>
          Next
        </Button>
      </div>
    </div>
  )
}

function CreateTaskDialog() {
  const [open, setOpen] = useState(false)
  const [shortcut, setShortcut] = useState('Ctrl+Enter')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [assigneeUserId, setAssigneeUserId] = useState('')
  const [dueAt, setDueAt] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const queryClient = useQueryClient()
  const assignees = useQuery({ ...taskAssigneesQueryOptions, enabled: open })
  useEffect(() => {
    if (!open) return
    const submit = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        form.current?.requestSubmit()
      }
    }
    window.addEventListener('keydown', submit)
    return () => window.removeEventListener('keydown', submit)
  }, [open])
  const create = useMutation({
    mutationFn: () =>
      createTask({
        data: {
          title,
          description,
          assigneeUserId,
          dueAt: dueAt ? new Date(`${dueAt}:00Z`).toISOString() : null,
          memberId: null,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['tasks'] })
      setOpen(false)
      setTitle('')
      setDescription('')
      setDueAt('')
      setAssigneeUserId('')
      toast.success('Task created')
    },
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!create.isPending) {
          setShortcut(/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘↵' : 'Ctrl+Enter')
          setOpen(next)
          create.reset()
        }
      }}
    >
      <DialogTrigger asChild>
        <Button className="h-11">
          <Plus className="size-4" />
          New task
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New follow-up task</DialogTitle>
          <DialogDescription>
            Choose an active staff account to take responsibility for this follow-up.
          </DialogDescription>
        </DialogHeader>
        <form
          ref={form}
          className="space-y-4"
          aria-busy={create.isPending}
          onSubmit={(event) => {
            event.preventDefault()
            if (!create.isPending) create.mutate()
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="task-title">Task</Label>
            <Input
              id="task-title"
              required
              maxLength={160}
              value={title}
              disabled={create.isPending}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="task-assignee">Assigned to</Label>
            <select
              id="task-assignee"
              className="h-11 w-full rounded-md border bg-background px-3 text-sm"
              required
              value={assigneeUserId}
              disabled={create.isPending || assignees.isPending || assignees.isError}
              onChange={(event) => setAssigneeUserId(event.target.value)}
            >
              <option value="">{assignees.isPending ? 'Loading staff…' : 'Choose staff'}</option>
              {assignees.data?.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
            {assignees.isError ? (
              <div role="alert" className="text-sm text-destructive">
                Staff could not be loaded.{' '}
                <button
                  type="button"
                  className="underline"
                  onClick={() => void assignees.refetch()}
                >
                  Try again
                </button>
              </div>
            ) : null}
            {assignees.data?.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No active staff accounts are available. An administrator needs to grant access
                first.
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="task-due">Due date and time (Accra, optional)</Label>
            <Input
              id="task-due"
              type="datetime-local"
              value={dueAt}
              disabled={create.isPending}
              onChange={(event) => setDueAt(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="task-description">Details (optional)</Label>
            <textarea
              id="task-description"
              rows={4}
              maxLength={4000}
              value={description}
              disabled={create.isPending}
              onChange={(event) => setDescription(event.target.value)}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            />
          </div>
          {create.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {create.error.message}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={create.isPending}
              onClick={() => setOpen(false)}
            >
              Cancel Esc
            </Button>
            <Button type="submit" disabled={create.isPending || !assigneeUserId}>
              {create.isPending ? 'Creating…' : `Create task ${shortcut}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
