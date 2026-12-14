import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { toast } from 'sonner'
import { AutomationEditor } from '@/components/automations/automation-editor'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { cancelAutomationRun, fetchAutomation } from '@/lib/server/automations'

export const Route = createFileRoute('/_app/automations/$automationId')({
  component: AutomationDetailPage,
})

function AutomationDetailPage() {
  const { automationId } = Route.useParams()
  const queryClient = useQueryClient()
  const workflow = useQuery({
    queryKey: ['automation', automationId],
    queryFn: () => fetchAutomation({ data: { id: automationId } }),
    refetchInterval: 30000,
  })
  const [selectedRun, setSelectedRun] = useState<string | null>(null)
  const cancel = useMutation({
    mutationFn: (id: string) => cancelAutomationRun({ data: { id } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['automation', automationId] })
      toast.success('Execution canceled.')
    },
    onError: (error: Error) => toast.error(error.message),
  })
  if (workflow.isPending)
    return <output className="py-10 text-sm text-muted-foreground">Loading workflow…</output>
  if (workflow.isError)
    return (
      <div role="alert" className="rounded-xl border p-5">
        <p className="text-sm">Could not load this workflow. {workflow.error.message}</p>
        <Button className="mt-3" variant="outline" onClick={() => void workflow.refetch()}>
          Try again
        </Button>
      </div>
    )
  const data = workflow.data
  const trace = data.nodeRuns.filter((node) => node.runId === selectedRun)
  return (
    <AutomationEditor
      key={`${data.id}-${data.version}-${data.status}`}
      initial={data}
      history={
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              Showing up to 50 recent executions. Select one to inspect its steps.
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void workflow.refetch()}
              disabled={workflow.isFetching}
            >
              Refresh
            </Button>
          </div>
          {data.runs.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">
              No executions yet. Published workflows start when their trigger matches.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {data.runs.map((run) => (
                <li key={run.id} className="p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      variant="ghost"
                      className="h-auto min-w-0 justify-start whitespace-normal p-0 text-left"
                      onClick={() => setSelectedRun(run.id)}
                    >
                      <span className="min-w-0 break-all text-sm">
                        {run.subjectLabel ?? 'Audience'} ·{' '}
                        {new Date(run.createdAt).toLocaleString('en-GB', {
                          timeZone: 'Africa/Accra',
                        })}
                      </span>
                    </Button>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{run.status}</Badge>
                      {run.status === 'running' ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={cancel.isPending}
                          onClick={() => cancel.mutate(run.id)}
                        >
                          Cancel execution
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {run.error ? (
                    <p className="mt-2 text-xs text-muted-foreground">{run.error}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {selectedRun ? (
            <div className="border-t pt-4">
              <h3 className="text-sm font-medium">Steps in this execution</h3>
              {trace.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  No recorded steps in the loaded history.
                </p>
              ) : (
                <ol className="mt-3 divide-y rounded-lg border">
                  {trace.map((node) => (
                    <li key={node.id} className="p-3">
                      <div className="flex justify-between gap-2 text-sm">
                        <span>
                          {data.graph.nodes.find((definition) => definition.id === node.nodeId)
                            ?.label ?? node.nodeId}
                        </span>
                        <Badge variant="outline">{node.status}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {node.result ??
                          `Due ${new Date(node.dueAt).toLocaleString('en-GB', { timeZone: 'Africa/Accra' })}`}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ) : null}
        </div>
      }
    />
  )
}
