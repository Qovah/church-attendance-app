import { Input } from '@/components/ui/input'
import { EVENT_TYPES } from '@/lib/automations/types'
import type { WorkflowNode } from '@/lib/automations/types'
import { ConditionEditor, emptyCondition } from './condition-editor'
import { Choice, Field, TextArea, IntervalInput } from './fields'
import type { BuilderOptions } from './fields'
import { RecipientEditor } from './recipient-editor'

const numberField = (label: string, value: number, update: (value: number) => void, min = 1) => (
  <Field label={label}>
    {(id) => (
      <Input
        id={id}
        type="number"
        min={min}
        value={value}
        onChange={(event) => update(Number(event.target.value))}
      />
    )}
  </Field>
)

export function NodeEditor({
  node,
  onChange,
  options,
}: {
  node: WorkflowNode
  onChange: (node: WorkflowNode) => void
  options: BuilderOptions
}) {
  return (
    <div className="flex flex-col gap-4">
      <Field label="Step name">
        {(id) => (
          <Input
            id={id}
            value={node.label}
            onChange={(event) => onChange({ ...node, label: event.target.value })}
          />
        )}
      </Field>
      {node.kind === 'entry' ? (
        <p className="text-sm text-muted-foreground">
          Every execution starts here. Choose its trigger in Workflow settings, then connect this
          step to what happens next.
        </p>
      ) : null}
      {node.kind === 'end' ? (
        <p className="text-sm text-muted-foreground">
          This path completes here. Stop rules can also cancel an execution while it is waiting.
        </p>
      ) : null}
      {node.kind === 'condition' ? (
        <ConditionEditor
          options={options}
          value={node.condition}
          onChange={(condition) => onChange({ ...node, condition })}
        />
      ) : null}
      {node.kind === 'wait' ? (
        <>
          <Field label="Wait for">
            {(id) => (
              <Choice
                id={id}
                value={node.mode}
                options={[
                  { value: 'duration', label: 'A duration' },
                  { value: 'date', label: 'A date and time' },
                  { value: 'condition', label: 'A condition to become true' },
                  { value: 'event', label: 'An event involving this person' },
                ]}
                onChange={(mode) => {
                  const base = {
                    id: node.id,
                    kind: node.kind,
                    label: node.label,
                    position: node.position,
                  }
                  if (mode === 'duration') onChange({ ...base, mode, minutes: 60 })
                  if (mode === 'date')
                    onChange({
                      ...base,
                      mode,
                      at: new Date(Date.now() + 86400000).toISOString(),
                      pastPolicy: 'skip',
                    })
                  if (mode === 'condition')
                    onChange({ ...base, mode, condition: emptyCondition(), pastPolicy: 'run_once' })
                  if (mode === 'event') onChange({ ...base, mode, event: 'attendance.recorded' })
                }}
              />
            )}
          </Field>
          {node.mode === 'duration' ? (
            <IntervalInput
              label="Minutes to wait"
              value={node.minutes}
              onChange={(minutes) => onChange({ ...node, minutes })}
            />
          ) : null}
          {node.mode === 'date' ? (
            <Field label="Date and time (Accra)">
              {(id) => (
                <Input
                  id={id}
                  type="datetime-local"
                  value={node.at.slice(0, 16)}
                  onChange={(event) => {
                    const parsed = new Date(`${event.target.value}:00Z`)
                    if (!Number.isNaN(parsed.getTime()))
                      onChange({ ...node, at: parsed.toISOString() })
                  }}
                />
              )}
            </Field>
          ) : null}
          {node.mode === 'condition' ? (
            <ConditionEditor
              options={options}
              value={node.condition}
              onChange={(condition) => onChange({ ...node, condition })}
            />
          ) : null}
          {node.mode === 'event' ? (
            <Field label="Event">
              {(id) => (
                <Choice
                  id={id}
                  value={node.event}
                  options={EVENT_TYPES.map((value) => ({
                    value,
                    label: value.replaceAll('.', ' · '),
                  }))}
                  onChange={(event) => onChange({ ...node, event })}
                />
              )}
            </Field>
          ) : null}
          {node.mode === 'date' || node.mode === 'condition' ? (
            <Field
              label="When the target was already reached"
              hint="Choose skip for old milestones when enrolling existing matches."
            >
              {(id) => (
                <Choice
                  id={id}
                  value={node.pastPolicy}
                  options={[
                    { value: 'skip', label: 'Follow the timeout / skipped path' },
                    { value: 'run_once', label: 'Run once now' },
                    { value: 'next_future', label: 'Wait for a future occurrence' },
                  ]}
                  onChange={(pastPolicy) => onChange({ ...node, pastPolicy })}
                />
              )}
            </Field>
          ) : null}
          {node.mode === 'condition' || node.mode === 'event' ? (
            <Field
              label="Timeout in minutes (optional)"
              hint="Connect the timeout path to choose what happens if the wait expires."
            >
              {(id) => (
                <Input
                  id={id}
                  type="number"
                  min={1}
                  value={node.timeoutMinutes ?? ''}
                  onChange={(event) => {
                    const { timeoutMinutes: _timeout, ...rest } = node
                    onChange(
                      event.target.value
                        ? { ...node, timeoutMinutes: Number(event.target.value) }
                        : rest,
                    )
                  }}
                />
              )}
            </Field>
          ) : null}
        </>
      ) : null}
      {node.kind === 'repeat' ? (
        <>
          <IntervalInput
            label="Minutes between repetitions"
            value={node.everyMinutes}
            onChange={(everyMinutes) => onChange({ ...node, everyMinutes })}
          />
          {numberField('Maximum repetitions', node.maxIterations, (maxIterations) =>
            onChange({ ...node, maxIterations }),
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={Boolean(node.until)}
              onChange={(event) => {
                const { until: _until, ...rest } = node
                onChange(event.target.checked ? { ...node, until: emptyCondition() } : rest)
              }}
            />
            Stop repeating when a condition matches
          </label>
          {node.until ? (
            <ConditionEditor
              options={options}
              value={node.until}
              onChange={(until) => onChange({ ...node, until })}
            />
          ) : null}
          <p className="text-xs text-muted-foreground">
            Connect Repeat to the steps to repeat, return their last step here, and connect Done to
            the next step.
          </p>
        </>
      ) : null}
      {node.kind === 'sms' || node.kind === 'notify' || node.kind === 'task' ? (
        <>
          {node.kind !== 'sms' ? (
            <Field label="Title">
              {(id) => (
                <Input
                  id={id}
                  value={node.title}
                  onChange={(event) => onChange({ ...node, title: event.target.value })}
                />
              )}
            </Field>
          ) : null}
          {node.kind === 'task' ? (
            <>
              <Field label="Task details">
                {(id) => (
                  <TextArea
                    id={id}
                    value={node.description}
                    onChange={(description) => onChange({ ...node, description })}
                  />
                )}
              </Field>
              <IntervalInput
                label="Due after (minutes)"
                value={node.dueInMinutes}
                min={0}
                onChange={(dueInMinutes) => onChange({ ...node, dueInMinutes })}
              />
            </>
          ) : (
            <Field label="Message" hint="Personalize with {firstname} and {lastname}.">
              {(id) => (
                <TextArea
                  id={id}
                  value={node.message}
                  onChange={(message) => onChange({ ...node, message })}
                />
              )}
            </Field>
          )}
          <RecipientEditor
            value={node.recipients}
            onChange={(recipients) => onChange({ ...node, recipients })}
            options={options}
          />
          {node.kind === 'notify' || node.kind === 'task' ? (
            <p className="text-xs text-muted-foreground">
              Recipients need an active staff login to receive an inbox notification or an assigned
              task.
            </p>
          ) : null}
        </>
      ) : null}
      {node.kind === 'update_member' ? (
        <>
          <Field label="Member field">
            {(id) => (
              <Choice
                id={id}
                value={node.field}
                options={[
                  { value: 'membershipStage', label: 'Membership stage' },
                  { value: 'status', label: 'Member status' },
                  { value: 'maritalStatus', label: 'Marital status' },
                ]}
                onChange={(field) =>
                  onChange({
                    ...node,
                    field,
                    value:
                      field === 'membershipStage'
                        ? 'regular'
                        : field === 'status'
                          ? 'active'
                          : 'single',
                  })
                }
              />
            )}
          </Field>
          <Field label="New value">
            {(id) => (
              <Choice
                id={id}
                value={node.value}
                options={(node.field === 'membershipStage'
                  ? ['first_timer', 'visitor', 'regular', 'member']
                  : node.field === 'status'
                    ? ['active', 'inactive', 'relocated', 'deceased']
                    : ['single', 'married', 'divorced', 'separated', 'widowed']
                ).map((value) => ({ value, label: value.replaceAll('_', ' ') }))}
                onChange={(value) => onChange({ ...node, value })}
              />
            )}
          </Field>
        </>
      ) : null}
      {node.kind === 'ministry' ? (
        <>
          <Field label="Operation">
            {(id) => (
              <Choice
                id={id}
                value={node.operation}
                options={[
                  { value: 'add', label: 'Add to ministry' },
                  { value: 'remove', label: 'Remove from ministry' },
                ]}
                onChange={(operation) => onChange({ ...node, operation })}
              />
            )}
          </Field>
          <Field label="Ministry">
            {(id) => (
              <Choice
                id={id}
                value={node.groupId}
                options={[
                  { value: '', label: 'Choose a ministry' },
                  ...options.groups
                    .filter((group) => group.type === 'ministry')
                    .map((group) => ({ value: group.id, label: group.name })),
                ]}
                onChange={(groupId) => onChange({ ...node, groupId })}
              />
            )}
          </Field>
        </>
      ) : null}
    </div>
  )
}
