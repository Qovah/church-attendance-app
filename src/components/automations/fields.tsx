import { useId } from 'react'
import type { ReactNode } from 'react'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'

export function Field({
  label,
  children,
  hint,
}: {
  label: string
  children: (id: string) => ReactNode
  hint?: string
}) {
  const id = useId()
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint ? <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

export function Choice<T extends string>({
  id,
  value,
  options,
  onChange,
  disabled,
  ariaLabel,
}: {
  id?: string
  ariaLabel?: string
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (value: T) => void
  disabled?: boolean
}) {
  return (
    <select
      id={id}
      aria-label={ariaLabel ?? (id ? undefined : 'Choose an option')}
      value={value}
      disabled={disabled}
      onChange={(event) => {
        const option = options.find((item) => item.value === event.target.value)
        if (option) onChange(option.value)
      }}
      className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

export type BuilderOptions = {
  members: { id: string; name: string }[]
  staff: { id: string; name: string }[]
  groups: { id: string; name: string; type: string }[]
  segments: { id: string; name: string }[]
}

export function TextArea({
  id,
  value,
  onChange,
  placeholder,
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <textarea
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      rows={4}
      className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
    />
  )
}

const INTERVALS = [
  { value: '60', label: '1 hour' },
  { value: '1440', label: '1 day' },
  { value: '10080', label: '1 week' },
  { value: '43200', label: '30 days' },
]

export function IntervalInput({
  label,
  value,
  onChange,
  min = 1,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
}) {
  return (
    <Field label={label} hint="Choose a common interval or enter any number of minutes.">
      {(id) => (
        <div className="flex flex-col gap-2">
          <Input
            id={id}
            type="number"
            min={min}
            value={value}
            onChange={(event) => onChange(Number(event.target.value))}
          />
          <Choice
            ariaLabel={`${label}: common intervals`}
            value={
              INTERVALS.some((interval) => Number(interval.value) === value) ? String(value) : ''
            }
            options={[{ value: '', label: 'Custom interval' }, ...INTERVALS]}
            onChange={(next) => {
              if (next) onChange(Number(next))
            }}
          />
        </div>
      )}
    </Field>
  )
}
