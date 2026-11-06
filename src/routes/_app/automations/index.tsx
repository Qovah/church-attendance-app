import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { ArrowUpRight, GitBranch, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { fetchAutomations } from '@/lib/server/automations'

export const Route = createFileRoute('/_app/automations/')({ component: AutomationsPage })

function AutomationsPage() {
  const workflows = useQuery({ queryKey: ['automations'], queryFn: () => fetchAutomations() })
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            Care, consistently
          </p>
          <h1 className="font-display text-3xl font-light">Automations</h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
            Turn the way your church follows up into a workflow. Choose what starts it, connect the
            steps, and see what happened.
          </p>
        </div>
        <Button asChild className="h-11">
          <Link to="/automations/new">
            <Plus />
            Build an automation
          </Link>
        </Button>
      </header>
      {workflows.isPending ? (
        <output className="py-10 text-sm text-muted-foreground">Loading automations…</output>
      ) : workflows.isError ? (
        <div role="alert" className="rounded-xl border p-5">
          <p className="text-sm">Could not load automations. {workflows.error.message}</p>
          <Button className="mt-3" variant="outline" onClick={() => void workflows.refetch()}>
            Try again
          </Button>
        </div>
      ) : workflows.data.length === 0 ? (
        <div className="flex flex-col items-start gap-4 rounded-2xl border border-dashed bg-card p-8">
          <GitBranch className="size-8 text-muted-foreground" />
          <h2 className="font-display text-2xl">Start with a blank canvas</h2>
          <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">
            Combine events, conditions, waits, and actions to create the follow-up your people need.
            Each workflow stays a draft until you activate it.
          </p>
          <Button asChild variant="outline">
            <Link to="/automations/new">
              <Plus />
              Create your first workflow
            </Link>
          </Button>
        </div>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {workflows.data.map((workflow) => (
            <li key={workflow.id}>
              <Link
                to="/automations/$automationId"
                params={{ automationId: workflow.id }}
                className="group flex h-full flex-col gap-4 rounded-xl border bg-card p-5 transition-colors hover:bg-muted/40"
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge variant={workflow.status === 'active' ? 'default' : 'outline'}>
                    {workflow.status}
                  </Badge>
                  <ArrowUpRight className="size-4 text-muted-foreground" />
                </div>
                <p className="text-lg font-medium">{workflow.name}</p>
                <p className="mt-auto text-xs text-muted-foreground">
                  Revision {workflow.version} · Updated{' '}
                  {new Date(workflow.updatedAt).toLocaleDateString('en-GB', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                    timeZone: 'Africa/Accra',
                  })}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Link
        to="/sms/birthdays"
        className="w-fit text-sm text-muted-foreground underline underline-offset-4"
      >
        Manage existing birthday messages
      </Link>
    </div>
  )
}
