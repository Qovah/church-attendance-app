import { Input } from '@/components/ui/input'
import { EVENT_TYPES } from '@/lib/automations/types'
import type { WorkflowGraph } from '@/lib/automations/types'
import { ConditionEditor, emptyCondition } from './condition-editor'
import { Choice, Field, IntervalInput } from './fields'
import type { BuilderOptions } from './fields'

export function WorkflowSettings({
  graph,
  onChange,
  options,
}: {
  graph: WorkflowGraph
  onChange: (graph: WorkflowGraph) => void
  options: BuilderOptions
}) {
  const trigger = graph.trigger
  const policies = graph.policies
  const patchPolicies = (patch: Partial<WorkflowGraph['policies']>) =>
    onChange({ ...graph, policies: { ...policies, ...patch } })
  return (
    <div className="flex flex-col gap-5">
      <Field label="Start when">
        {(id) => (
          <Choice
            id={id}
            value={trigger.kind}
            options={[
              { value: 'event', label: 'An event happens' },
              { value: 'schedule', label: 'A schedule comes due' },
              { value: 'audience', label: 'A person matches conditions' },
              { value: 'manual', label: 'I run it manually' },
            ]}
            onChange={(kind) => {
              onChange({
                ...graph,
                trigger:
                  kind === 'event'
                    ? { kind, event: 'member.created', condition: trigger.condition }
                    : kind === 'schedule'
                      ? {
                          kind,
                          everyMinutes: 1440,
                          anchor: new Date().toISOString(),
                          mode: 'per_member',
                          condition: trigger.condition,
                        }
                      : kind === 'manual'
                        ? { kind, mode: 'per_member', condition: trigger.condition }
                        : { kind, condition: trigger.condition },
              })
            }}
          />
        )}
      </Field>
      {trigger.kind === 'event' ? (
        <Field label="App event">
          {(id) => (
            <Choice
              id={id}
              value={trigger.event}
              options={EVENT_TYPES.map((value) => ({ value, label: value.replaceAll('.', ' · ') }))}
              onChange={(event) => onChange({ ...graph, trigger: { ...trigger, event } })}
            />
          )}
        </Field>
      ) : null}
      {trigger.kind === 'schedule' ? (
        <>
          <IntervalInput
            label="Repeat every (minutes)"
            value={trigger.everyMinutes}
            onChange={(everyMinutes) =>
              onChange({ ...graph, trigger: { ...trigger, everyMinutes } })
            }
          />
          <Field label="First scheduled time (Accra)">
            {(id) => (
              <Input
                id={id}
                type="datetime-local"
                value={trigger.anchor.slice(0, 16)}
                onChange={(event) => {
                  const date = new Date(`${event.target.value}:00Z`)
                  if (!Number.isNaN(date.getTime()))
                    onChange({ ...graph, trigger: { ...trigger, anchor: date.toISOString() } })
                }}
              />
            )}
          </Field>
        </>
      ) : null}
      {trigger.kind === 'schedule' || trigger.kind === 'manual' ? (
        <Field label="Execution mode">
          {(id) => (
            <Choice
              id={id}
              value={trigger.mode}
              options={[
                { value: 'per_member', label: 'Run separately for each matching person' },
                { value: 'audience', label: 'Run once for the matching audience' },
              ]}
              onChange={(mode) => onChange({ ...graph, trigger: { ...trigger, mode } })}
            />
          )}
        </Field>
      ) : null}
      {trigger.kind === 'manual' ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          This workflow starts only when you choose Run now after publishing. Its conditions, timing
          rules, and re-entry policy still apply.
        </p>
      ) : null}
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Who / what qualifies</legend>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Use event fields for triggering values and member fields for current information. An empty
          All group matches everyone.
        </p>
        <ConditionEditor
          options={options}
          value={trigger.condition}
          onChange={(condition) => onChange({ ...graph, trigger: { ...trigger, condition } })}
        />
      </fieldset>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Start date">
          {(id) => (
            <Input
              id={id}
              type="date"
              value={policies.startDate ?? ''}
              onChange={(event) => patchPolicies({ startDate: event.target.value || null })}
            />
          )}
        </Field>
        <Field label="End date">
          {(id) => (
            <Input
              id={id}
              type="date"
              value={policies.endDate ?? ''}
              onChange={(event) => patchPolicies({ endDate: event.target.value || null })}
            />
          )}
        </Field>
        <Field label="SMS allowed from">
          {(id) => (
            <Input
              id={id}
              type="time"
              value={policies.sendStart}
              onChange={(event) => patchPolicies({ sendStart: event.target.value })}
            />
          )}
        </Field>
        <Field label="SMS allowed until">
          {(id) => (
            <Input
              id={id}
              type="time"
              value={policies.sendEnd}
              onChange={(event) => patchPolicies({ sendEnd: event.target.value })}
            />
          )}
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">
        All times use Accra time. An end time before the start time creates an overnight window.
        Matching start/end times allow all day.
      </p>
      <Field label="Daily SMS limit">
        {(id) => (
          <Input
            id={id}
            type="number"
            min={1}
            max={10000}
            value={policies.dailyCap}
            onChange={(event) => patchPolicies({ dailyCap: Number(event.target.value) })}
          />
        )}
      </Field>
      {trigger.kind !== 'manual' ? (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={policies.includeExisting}
            onChange={(event) => patchPolicies({ includeExisting: event.target.checked })}
          />
          Include people already matching at activation. Past events are not replayed.
        </label>
      ) : null}
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={policies.retainEnrollment}
          onChange={(event) => patchPolicies({ retainEnrollment: event.target.checked })}
        />
        Keep enrolled if the original audience conditions stop matching.
      </label>
      <Field label="When the person qualifies again">
        {(id) => (
          <Choice
            id={id}
            value={policies.reentry}
            options={[
              { value: 'never', label: 'Never start again' },
              { value: 'after_end', label: 'Start again after the previous run ends' },
              { value: 'restart', label: 'Cancel and restart the current run' },
              { value: 'parallel', label: 'Start another run alongside the current one' },
            ]}
            onChange={(reentry) => patchPolicies({ reentry })}
          />
        )}
      </Field>
      <fieldset className="flex flex-col gap-3 rounded-lg border p-3">
        <legend className="px-1 text-sm font-medium">
          Stop when these events happen for this subject
        </legend>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Cancel the current execution when a selected event happens for its person, including
          during a long wait. Re-entry follows the rule above.
        </p>
        {EVENT_TYPES.map((eventType) => (
          <label key={eventType} className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={(policies.stopEvents ?? []).includes(eventType)}
              onChange={(event) =>
                patchPolicies({
                  stopEvents: event.target.checked
                    ? [...(policies.stopEvents ?? []), eventType]
                    : (policies.stopEvents ?? []).filter((item) => item !== eventType),
                })
              }
            />
            {eventType.replaceAll('.', ' · ')}
          </label>
        ))}
      </fieldset>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={Boolean(policies.stopCondition)}
          onChange={(event) => {
            const { stopCondition: _condition, ...rest } = policies
            onChange({
              ...graph,
              policies: event.target.checked
                ? { ...policies, stopCondition: emptyCondition() }
                : rest,
            })
          }}
        />
        Stop this workflow when a condition matches
      </label>
      {policies.stopCondition ? (
        <ConditionEditor
          options={options}
          value={policies.stopCondition}
          onChange={(stopCondition) => patchPolicies({ stopCondition })}
        />
      ) : null}
    </div>
  )
}
