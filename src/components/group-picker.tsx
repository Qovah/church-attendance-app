// oxlint-disable jsx-a11y/prefer-tag-over-role -- The ARIA 1.2 combobox +
// listbox pattern, which has no native equivalent: `<select>` has no search and
// `<datalist>` cannot show a second line per row. Both are what this replaces.
// oxlint-disable jsx-a11y/no-noninteractive-element-to-interactive-role -- Same
// reason: `role="listbox"` on a `<ul>` and `role="option"` on an `<li>` is the
// markup the pattern prescribes.
// oxlint-disable jsx-a11y/click-events-have-key-events -- Keyboard operation is
// on the search input (arrows, Enter) via `aria-activedescendant`, which is how
// a listbox is specified to work. The click handlers are the pointer affordance
// for the same action, not the only route to it.
/**
 * Choosing where a member belongs: a region, and then a cell inside it.
 *
 * ## Why two controls and not one
 *
 * A member's region is not stored — it is read back through their cell
 * (`src/db/schema/groups.ts`), so the only thing this writes is a cell id. The
 * region control exists to *narrow* the cell list, and that narrowing is the
 * whole point: the roster is heading for several dozen cells, and a flat list
 * of all of them with the region glued onto each label ("Sakaman · Region A")
 * is unreadable at that size and unscrollable on a phone.
 *
 * So region is deliberately a filter, not a second saved field. There is no
 * state in which the two can disagree, because only one of them is persisted.
 *
 * ## Why a combobox and not a `<Select>`
 *
 * Same reason `MemberCombobox` exists (DECISIONS.md §2): a native select is a
 * scroll wheel with no search, and this is a phone-first app. Searching matches
 * the cell's name, its region and **its leader's name**, because "which cell is
 * Esi's?" is a question people actually have and the cell's own name is the
 * thing they cannot remember.
 */
import { Check, ChevronDown, Search } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { createSearcher } from '@/lib/search'

/**
 * A cell as every caller of this picker already has it.
 *
 * `leaderName` and `memberCount` are optional because two callers cannot supply
 * them cheaply; the row then simply shows less. Nothing here may *depend* on
 * them — a cell with no leader and no count must still be selectable.
 */
export type CellChoice = {
  id: string
  name: string
  regionId: string | null
  regionName: string | null
  isUnassignedBucket?: boolean
  leaderName?: string | null
  memberCount?: number | null
}

export type ComboOption = {
  value: string
  label: string
  /** The second line: leader, counts, whatever tells two rows apart. */
  meta?: string | null
  /** Built-in buckets read as italic, so "Unassigned" never looks like a cell. */
  italic?: boolean
  /** Green for "has a leader", red for "nobody would mark this person". */
  dot?: 'ok' | 'none'
}

/** Only the first this many rows are drawn; the rest are reported as a count. */
const MAX_VISIBLE = 50

/**
 * A searchable single-select, rendered as a popover over the trigger.
 *
 * Deliberately NOT a portal. These render inside dialogs, and a second portalled
 * overlay inside a Radix dialog fights the focus trap and, on a phone, lands the
 * floating list underneath the on-screen keyboard. Rendered inline it is simply
 * part of the dialog and behaves.
 */
export function Combobox({
  id,
  value,
  onChange,
  options,
  placeholder,
  searchPlaceholder = 'Type to filter',
  disabled = false,
  disabledText,
  emptyText = 'Nothing matches',
  'aria-label': ariaLabel,
}: {
  id: string
  value: string | null
  onChange: (value: string) => void
  options: ComboOption[]
  placeholder: string
  searchPlaceholder?: string
  disabled?: boolean
  /** What the closed trigger reads while disabled — why, not just a dash. */
  disabledText?: string
  emptyText?: string
  'aria-label'?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const selected = value ? options.find((o) => o.value === value) : undefined

  const searcher = useMemo(
    () => createSearcher(options, (o) => ({ name: o.label, extra: o.meta })),
    [options],
  )
  const found = useMemo(() => searcher(query), [searcher, query])
  const visible = found.slice(0, MAX_VISIBLE)
  const hidden = Math.max(0, found.length - MAX_VISIBLE)

  /*
   * Close on a click anywhere else. `pointerdown` rather than `click` so the
   * list is gone before the thing underneath reacts, which is what stops a tap
   * on a second combobox from opening it and then immediately closing it.
   */
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  /*
   * A disabled control must not show its list. Derived rather than closed in
   * an effect: the region can be cleared while its cell list is open, and an
   * effect would render one frame of a disabled control with a live popover.
   */
  const showList = open && !disabled

  function openList() {
    setQuery('')
    setActive(0)
    setOpen(true)
    /* After paint, or the input does not exist yet to be focused. */
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  function pick(option: ComboOption) {
    onChange(option.value)
    setOpen(false)
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((i) => Math.min(i + 1, visible.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (event.key === 'Enter') {
      /* Never let picking an option submit the surrounding form as well. */
      event.preventDefault()
      const option = visible[active]
      if (option) pick(option)
    } else if (event.key === 'Escape') {
      /* Stop here, or a dialog wrapping this closes along with the list. */
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
  }

  return (
    <div ref={wrapRef} className="relative min-w-0">
      <button
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => (open ? setOpen(false) : openList())}
        className="flex h-11 w-full items-center gap-2 rounded-lg border bg-card px-3 text-left text-sm transition-colors hover:border-primary/40 focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/35 focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground disabled:hover:border-border"
      >
        {selected?.dot ? <Dot kind={selected.dot} /> : null}
        <span className="min-w-0 flex-1 truncate">
          {disabled ? (
            <span className="text-muted-foreground">{disabledText ?? placeholder}</span>
          ) : selected ? (
            <span className={selected.italic ? 'font-medium italic' : 'font-medium'}>
              {selected.label}
            </span>
          ) : (
            <span className="text-muted-foreground">{placeholder}</span>
          )}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
      </button>

      {showList ? (
        <div className="absolute top-[calc(100%+4px)] right-0 left-0 z-50 overflow-hidden rounded-xl border bg-popover shadow-lg">
          <div className="relative border-b p-2">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={
                visible[active] ? `${listId}-${visible[active].value}` : undefined
              }
              autoComplete="off"
              className="h-9 pl-8"
              placeholder={searchPlaceholder}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setActive(0)
              }}
              onKeyDown={onKeyDown}
            />
          </div>

          <ul
            id={listId}
            role="listbox"
            aria-label={ariaLabel ?? placeholder}
            className="max-h-64 overflow-y-auto p-1"
          >
            {visible.length === 0 ? (
              <li className="px-3 py-6 text-center text-sm text-muted-foreground">{emptyText}</li>
            ) : (
              visible.map((option, index) => {
                const isSelected = option.value === value
                return (
                  <li
                    key={option.value}
                    id={`${listId}-${option.value}`}
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => pick(option)}
                    onMouseEnter={() => setActive(index)}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm ${
                      index === active ? 'bg-accent/10' : ''
                    } ${isSelected ? 'bg-primary/10' : ''}`}
                  >
                    {option.dot ? <Dot kind={option.dot} /> : null}
                    <span className="min-w-0 flex-1">
                      <span
                        className={`block truncate ${option.italic ? 'italic' : 'font-medium'}`}
                      >
                        {option.label}
                      </span>
                      {option.meta ? (
                        <span className="block truncate text-xs text-muted-foreground">
                          {option.meta}
                        </span>
                      ) : null}
                    </span>
                    {isSelected ? <Check className="size-4 shrink-0 text-primary" /> : null}
                  </li>
                )
              })
            )}
          </ul>

          {hidden > 0 ? (
            <p className="border-t px-3 py-2 text-xs text-muted-foreground">
              {hidden.toLocaleString()} more — keep typing to narrow it down.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function Dot({ kind }: { kind: 'ok' | 'none' }) {
  return (
    <span
      aria-hidden="true"
      className={`size-1.5 shrink-0 rounded-full ${
        kind === 'ok' ? 'bg-emerald-600' : 'bg-destructive'
      }`}
    />
  )
}

/** The pseudo-region holding cells that are filed under nothing. */
const NO_REGION = '__no_region__'

function regionKeyOf(cell: CellChoice | undefined): string | null {
  if (!cell) return null
  return cell.regionId ?? NO_REGION
}

function cellMeta(cell: CellChoice): string {
  const parts: string[] = [cell.leaderName ? cell.leaderName : 'No leader']
  if (typeof cell.memberCount === 'number') {
    parts.push(
      `${cell.memberCount.toLocaleString()} ${cell.memberCount === 1 ? 'member' : 'members'}`,
    )
  }
  return parts.join(' · ')
}

/**
 * Region, then cell. Writes only a cell id.
 *
 * The region is component state rather than a prop because it is not a value
 * anybody stores — see the module comment. It is seeded from whatever cell is
 * selected and re-seeded if that selection changes from outside, which is the
 * adjust-during-render pattern rather than an effect: deriving it in an effect
 * would render one frame showing the wrong region.
 */
export function RegionCellPicker({
  cells,
  value,
  onChange,
  idPrefix = 'cell',
  showLabels = true,
  showHints = true,
  defaultToRegionBucket = false,
  className = 'grid gap-5 sm:grid-cols-2',
}: {
  cells: CellChoice[]
  value: string | null
  onChange: (cellId: string | null) => void
  idPrefix?: string
  showLabels?: boolean
  showHints?: boolean
  defaultToRegionBucket?: boolean
  className?: string
}) {
  const selectedCell = value ? cells.find((c) => c.id === value) : undefined

  const [region, setRegion] = useState<string | null>(() => regionKeyOf(selectedCell))
  const [seenValue, setSeenValue] = useState(value)
  if (seenValue !== value) {
    setSeenValue(value)
    const next = regionKeyOf(selectedCell)
    /* Only follow the cell when there is one. Clearing the cell keeps the
       region, so "wrong cell, right region" is one tap to fix, not two. */
    if (next !== null) setRegion(next)
  }

  const regions = useMemo(() => {
    const seen = new Map<string, { value: string; name: string; cells: number }>()
    for (const cell of cells) {
      const key = cell.regionId ?? NO_REGION
      const name = cell.regionName ?? 'No region'
      const existing = seen.get(key)
      if (existing) existing.cells += cell.isUnassignedBucket ? 0 : 1
      else seen.set(key, { value: key, name, cells: cell.isUnassignedBucket ? 0 : 1 })
    }
    return [...seen.values()].toSorted((a, b) => a.name.localeCompare(b.name))
  }, [cells])

  const regionOptions: ComboOption[] = regions.map((r) => ({
    value: r.value,
    label: r.name,
    meta: `${r.cells.toLocaleString()} ${r.cells === 1 ? 'cell' : 'cells'}`,
  }))

  const inRegion = region === null ? [] : cells.filter((c) => (c.regionId ?? NO_REGION) === region)
  const cellOptions: ComboOption[] = inRegion.map((c) => ({
    value: c.id,
    label: c.name,
    meta: cellMeta(c),
    italic: c.isUnassignedBucket,
    dot: c.leaderName ? 'ok' : 'none',
  }))

  const regionName = regions.find((r) => r.value === region)?.name

  return (
    <div className={className}>
      <div className="space-y-2">
        {showLabels ? (
          <Label htmlFor={`${idPrefix}-region`} className="text-sm font-medium">
            Region
          </Label>
        ) : null}
        <Combobox
          id={`${idPrefix}-region`}
          aria-label="Region"
          value={region}
          /* Never carry a cell from the previous region into the new one. */
          onChange={(next) => {
            setRegion(next)
            const bucket =
              defaultToRegionBucket && next !== null
                ? cells.find(
                    (cell) => (cell.regionId ?? NO_REGION) === next && cell.isUnassignedBucket,
                  )
                : undefined
            onChange(bucket?.id ?? null)
          }}
          options={regionOptions}
          placeholder="Choose a region"
          searchPlaceholder="Type a region"
          emptyText="No region by that name."
        />
        {showHints ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            Pick the region first — the cells follow.
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        {showLabels ? (
          <Label htmlFor={`${idPrefix}-cell`} className="text-sm font-medium">
            Cell
          </Label>
        ) : null}
        <Combobox
          id={`${idPrefix}-cell`}
          aria-label="Cell"
          value={value}
          onChange={onChange}
          options={cellOptions}
          disabled={region === null}
          disabledText="Pick a region first"
          placeholder={regionName ? `Choose a cell in ${regionName}` : 'Choose a cell'}
          searchPlaceholder="Type a cell or its leader"
          emptyText="No cell in this region matches."
        />
        {showHints ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {region === null
              ? 'Enabled once a region is chosen.'
              : 'Whoever leads this cell looks after them. A red dot means nobody does yet.'}
          </p>
        ) : null}
      </div>
    </div>
  )
}
