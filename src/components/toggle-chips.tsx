/**
 * Multi-select as a row of chips.
 *
 * Chips rather than a listbox because every one of these screens is used on a
 * phone, often standing up: a chip is a 40px tap target that shows its own
 * state, where a multi-select needs a long press and a scroll to reveal what
 * is already chosen. The chips also stay readable when there are only two
 * options, which a dropdown does not.
 */

export type ChipOption<T extends string | number> = {
  value: T
  label: string
  /** Shown after the label, e.g. a member count. */
  hint?: string
}

export function ToggleChips<T extends string | number>({
  options,
  selected,
  onChange,
  label,
  /** Copy for the chip that clears the selection. Omitted when absent. */
  anyLabel,
}: {
  options: ChipOption<T>[]
  selected: T[]
  onChange: (next: T[]) => void
  label?: string
  anyLabel?: string
}) {
  const toggle = (value: T) =>
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value])

  return (
    <div>
      {label ? <p className="mb-2 text-sm font-medium">{label}</p> : null}
      <div className="flex flex-wrap gap-2">
        {/*
         * "Any" is a chip, not an unchecked state, because an empty filter row
         * reads as "nothing selected — broken" rather than "no constraint".
         */}
        {anyLabel ? (
          <button
            type="button"
            aria-pressed={selected.length === 0}
            onClick={() => onChange([])}
            className={chipClass(selected.length === 0)}
          >
            {anyLabel}
          </button>
        ) : null}

        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected.includes(option.value)}
            {...(option.hint ? { 'aria-label': `${option.label} (${option.hint})` } : {})}
            onClick={() => toggle(option.value)}
            className={chipClass(selected.includes(option.value))}
          >
            {option.label}
            {option.hint ? (
              <span className="ml-1.5 opacity-60 tabular-nums">{option.hint}</span>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  )
}

function chipClass(on: boolean): string {
  return `rounded-full border px-3.5 py-2 text-sm transition-colors ${
    on
      ? 'border-primary bg-primary text-primary-foreground'
      : 'bg-card text-muted-foreground hover:bg-accent/10'
  }`
}
