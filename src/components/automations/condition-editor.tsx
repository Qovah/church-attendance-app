import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { EVENT_TYPES, FIELD_TYPES, fieldSchema, operatorSchema } from '@/lib/automations/types'
import type { Condition } from '@/lib/automations/types'
import { Choice, Field } from './fields'
import type { BuilderOptions } from './fields'

export const emptyCondition = (): Condition => ({
  kind: 'predicate',
  field: 'member.membershipStage',
  operator: 'eq',
  value: 'first_timer',
})
const operatorNames: Record<string, string> = {
  eq: 'equals',
  neq: 'does not equal',
  gt: 'greater than',
  gte: 'at least',
  lt: 'less than',
  lte: 'at most',
  contains: 'contains',
  in: 'is one of',
  exists: 'has a value',
  not_exists: 'has no value',
}

const VALUE_CHOICES: Record<string, readonly string[]> = {
  'member.membershipStage': ['first_timer', 'visitor', 'regular', 'member'],
  'enrollment.membershipStage': ['first_timer', 'visitor', 'regular', 'member'],
  'event.membershipStage': ['first_timer', 'visitor', 'regular', 'member'],
  'member.status': ['active', 'inactive', 'relocated', 'deceased'],
  'member.gender': ['male', 'female'],
  'member.maritalStatus': ['single', 'married', 'divorced', 'separated', 'widowed'],
  'service.cadence': ['weekly', 'monthly', 'occasional'],
  'event.type': EVENT_TYPES,
  'task.status': ['open', 'completed'],
}

export function ConditionEditor({
  value,
  onChange,
  depth = 0,
  options,
}: {
  value: Condition
  onChange: (value: Condition) => void
  depth?: number
  options?: BuilderOptions
}) {
  const namedChoices =
    value.kind !== 'predicate'
      ? []
      : value.field === 'member.primaryCellId'
        ? (options?.groups
            .filter((group) => group.type === 'cell')
            .map((group) => ({ value: group.id, label: group.name })) ?? [])
        : value.field === 'member.ministryIds' || value.field === 'event.groupId'
          ? (options?.groups
              .filter((group) => group.type === 'ministry')
              .map((group) => ({ value: group.id, label: group.name })) ?? [])
          : value.field === 'member.id'
            ? (options?.members.map((member) => ({ value: member.id, label: member.name })) ?? [])
            : (VALUE_CHOICES[value.field] ?? []).map((item) => ({
                value: item,
                label: item.replaceAll('_', ' '),
              }))
  return (
    <div
      className={
        depth === 0
          ? 'flex flex-col gap-3 rounded-lg border bg-background p-3'
          : 'flex flex-col gap-3 border-l-2 border-border/80 pl-3 py-1'
      }
    >
      <Choice
        ariaLabel="Condition group type"
        value={value.kind}
        options={[
          { value: 'predicate', label: 'A field matches' },
          { value: 'all', label: 'All conditions match' },
          { value: 'any', label: 'Any condition matches' },
        ]}
        onChange={(kind) =>
          onChange(
            kind === 'predicate' ? emptyCondition() : { kind, conditions: [emptyCondition()] },
          )
        }
      />
      {value.kind === 'predicate' ? (
        <>
          <Field label="Field">
            {(id) => (
              <Choice
                id={id}
                value={value.field}
                options={fieldSchema.options.map((field) => ({
                  value: field,
                  label: field.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('.', ' · '),
                }))}
                onChange={(field) =>
                  onChange({
                    ...value,
                    field,
                    operator: FIELD_TYPES[field] === 'list' ? 'contains' : 'eq',
                    value: FIELD_TYPES[field] === 'number' ? 0 : '',
                  })
                }
              />
            )}
          </Field>
          <Field label="Comparison">
            {(id) => (
              <Choice
                id={id}
                value={value.operator}
                options={operatorSchema.options
                  .filter(
                    (operator) =>
                      ['exists', 'not_exists'].includes(operator) ||
                      (FIELD_TYPES[value.field] === 'number'
                        ? ['eq', 'neq', 'gt', 'gte', 'lt', 'lte'].includes(operator)
                        : FIELD_TYPES[value.field] === 'list'
                          ? operator === 'contains'
                          : ['eq', 'neq', 'contains', 'in'].includes(operator)),
                  )
                  .map((operator) => ({
                    value: operator,
                    label: operatorNames[operator] ?? operator,
                  }))}
                onChange={(operator) =>
                  onChange({
                    ...value,
                    operator,
                    value: operator === 'in' ? [] : Array.isArray(value.value) ? '' : value.value,
                  })
                }
              />
            )}
          </Field>
          {!['exists', 'not_exists'].includes(value.operator) ? (
            <Field
              label={value.operator === 'in' ? 'Values, separated by commas' : 'Value'}
              hint={
                value.field.includes('Stage')
                  ? 'Use first_timer, visitor, regular, or member.'
                  : undefined
              }
            >
              {(id) =>
                namedChoices.length > 0 && value.operator !== 'in' ? (
                  <Choice
                    id={id}
                    value={String(value.value ?? '')}
                    options={[{ value: '', label: 'Choose a value' }, ...namedChoices]}
                    onChange={(next) => onChange({ ...value, value: next })}
                  />
                ) : (
                  <Input
                    id={id}
                    type={
                      FIELD_TYPES[value.field] === 'number' && value.operator !== 'in'
                        ? 'number'
                        : 'text'
                    }
                    value={
                      Array.isArray(value.value)
                        ? value.value.join(', ')
                        : String(value.value ?? '')
                    }
                    onChange={(event) =>
                      onChange({
                        ...value,
                        value:
                          value.operator === 'in'
                            ? event.target.value
                                .split(',')
                                .map((item) => item.trim())
                                .filter(Boolean)
                            : FIELD_TYPES[value.field] === 'number'
                              ? Number(event.target.value)
                              : event.target.value,
                      })
                    }
                  />
                )
              }
            </Field>
          ) : null}
        </>
      ) : (
        <>
          {value.conditions.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No filters. Add a condition to narrow the audience.
            </p>
          ) : null}
          {value.conditions.map((condition, index) => (
            <div key={index} className="flex min-w-0 items-start gap-1">
              <div className="min-w-0 flex-1">
                {depth < 5 ? (
                  <ConditionEditor
                    value={condition}
                    depth={depth + 1}
                    options={options}
                    onChange={(next) =>
                      onChange({
                        ...value,
                        conditions: value.conditions.map((item, i) => (i === index ? next : item)),
                      })
                    }
                  />
                ) : (
                  <p className="text-sm">Maximum editor nesting reached.</p>
                )}
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove condition ${index + 1}`}
                onClick={() =>
                  onChange({ ...value, conditions: value.conditions.filter((_, i) => i !== index) })
                }
              >
                <Trash2 />
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            disabled={value.conditions.length >= 20}
            onClick={() =>
              onChange({ ...value, conditions: [...value.conditions, emptyCondition()] })
            }
          >
            <Plus /> Add condition
          </Button>
        </>
      )}
    </div>
  )
}
