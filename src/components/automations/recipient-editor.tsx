import { useState } from 'react'
import type { Recipient } from '@/lib/automations/types'
import { Input } from '@/components/ui/input'
import { Choice, Field } from './fields'
import type { BuilderOptions } from './fields'

export function RecipientEditor({
  value,
  onChange,
  options,
}: {
  value: Recipient
  onChange: (next: Recipient) => void
  options: BuilderOptions
}) {
  const [search, setSearch] = useState('')
  const choices: ReadonlyArray<{ value: Recipient['kind']; label: string }> = [
    { value: 'subject', label: 'The person in this workflow' },
    { value: 'audience', label: 'Triggering audience' },
    { value: 'cell_leader', label: "The person's cell leader" },
    { value: 'ministry_leader', label: 'Ministry leaders' },
    { value: 'members', label: 'Selected people' },
    { value: 'staff', label: 'Selected staff' },
    { value: 'segment', label: 'Saved audience' },
  ]
  const rows = value.kind === 'staff' ? options.staff : options.members
  return (
    <div className="flex flex-col gap-3">
      <Field label="Recipients / assignees">
        {(id) => (
          <Choice
            id={id}
            value={value.kind}
            options={choices}
            onChange={(kind) => {
              if (kind === 'members') onChange({ kind, memberIds: [] })
              else if (kind === 'staff') onChange({ kind, userIds: [] })
              else if (kind === 'segment') onChange({ kind, segmentId: '' })
              else onChange({ kind })
            }}
          />
        )}
      </Field>
      {value.kind === 'audience' ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          Uses the audience matched when this execution starts. Choose a schedule or manual trigger
          with “Run once for the matching audience”.
        </p>
      ) : null}
      {value.kind === 'ministry_leader' ? (
        <Field
          label="Ministry"
          hint="Choose all related ministries to notify the subject's current ministry leaders."
        >
          {(id) => (
            <Choice
              id={id}
              value={value.groupId ?? ''}
              options={[
                { value: '', label: 'All related ministries' },
                ...options.groups
                  .filter((group) => group.type === 'ministry')
                  .map((group) => ({ value: group.id, label: group.name })),
              ]}
              onChange={(groupId) =>
                onChange(groupId ? { ...value, groupId } : { kind: 'ministry_leader' })
              }
            />
          )}
        </Field>
      ) : null}
      {value.kind === 'segment' ? (
        <Field label="Saved audience">
          {(id) => (
            <Choice
              id={id}
              value={value.segmentId}
              options={[
                { value: '', label: 'Choose an audience' },
                ...options.segments.map((segment) => ({ value: segment.id, label: segment.name })),
              ]}
              onChange={(segmentId) => onChange({ ...value, segmentId })}
            />
          )}
        </Field>
      ) : null}
      {value.kind === 'members' || value.kind === 'staff' ? (
        <div className="flex flex-col gap-2">
          <Field label="Find people">
            {(id) => (
              <Input
                id={id}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search names"
              />
            )}
          </Field>
          <div className="flex max-h-48 flex-col gap-1 overflow-auto rounded-lg border p-2">
            {rows
              .filter((row) => row.name.toLowerCase().includes(search.toLowerCase()))
              .map((row) => {
                const selected = value.kind === 'members' ? value.memberIds : value.userIds
                return (
                  <label
                    key={row.id}
                    className="flex items-center gap-2 rounded p-1.5 text-sm hover:bg-muted"
                  >
                    <input
                      type="checkbox"
                      checked={selected.includes(row.id)}
                      onChange={(event) => {
                        const ids = event.target.checked
                          ? [...selected, row.id]
                          : selected.filter((id) => id !== row.id)
                        onChange(
                          value.kind === 'members'
                            ? { ...value, memberIds: ids }
                            : { ...value, userIds: ids },
                        )
                      }}
                    />
                    {row.name}
                  </label>
                )
              })}
            {rows.length === 0 ? (
              <p className="text-xs text-muted-foreground">No people available.</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
