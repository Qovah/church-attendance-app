// oxlint-disable jsx-a11y/prefer-tag-over-role -- This is the ARIA 1.2 combobox
// + listbox pattern, which has no native equivalent: `<select>` has no search
// and `<datalist>` cannot show a second line per row, and both are what this
// deliberately replaces. The roles sit on an `<input>` and on `<li>`s, which is
// what the pattern prescribes; the rule cannot see the `<input>` through the
// `Input` wrapper.
// oxlint-disable jsx-a11y/no-noninteractive-element-to-interactive-role -- Same
// reason: `role="listbox"` on a `<ul>` and `role="option"` on an `<li>` is the
// markup the pattern calls for.
// oxlint-disable jsx-a11y/click-events-have-key-events -- Keyboard operation is
// on the input (arrow keys, Enter) via `aria-activedescendant`, which is how a
// listbox is specified to work. The click handlers are the pointer affordance
// for the same action, not the only route to it.
/**
 * Pick one member out of ~910.
 *
 * A `<Select>` cannot do this job (DECISIONS.md §2): a 910-row native select on
 * a phone is a scroll wheel with no search, and this is a phone-first app. So
 * this is a type-to-filter listbox.
 *
 * Three things about the roster drive the design:
 *
 *  - **Duplicate names are real.** Several people share a display name, so a
 *    row shows the member's cell and stage underneath. Without that the list
 *    is unchoosable rather than merely long.
 *  - **About 70 members have no phone number** and must still be selectable,
 *    so nothing here may key off a phone — not for matching, not for display.
 *  - **It renders inline, not in a popover.** The picker lives inside a dialog;
 *    nesting a second overlay inside one fights the focus trap and, on a
 *    phone, lands a floating list under the on-screen keyboard.
 *
 * Only the first `MAX_VISIBLE` matches are drawn, with a count of the rest, so
 * an empty query costs 40 DOM nodes instead of 910.
 */
import { Check, Search, X } from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { STAGES } from '@/components/member-form'
import { createSearcher } from '@/lib/search'
import type { SearchFields } from '@/lib/search'

export type MemberChoice = {
  id: string
  name: string
  cellName: string | null
  membershipStage: string
  /**
   * The member's number, already formatted, when the caller has it.
   *
   * Optional on purpose. Cell and stage alone do not separate two people who
   * share a display name, and this roster has real duplicates — so where the
   * consequence of picking the wrong one is serious (granting a login mails
   * that account's first password to a handset) the caller passes this and the
   * number is shown.
   *
   * `undefined` means "the caller does not supply numbers here" and `null`
   * means "there is no number, or you may not see it"; both render as before,
   * which is why the leader pickers are unaffected. Nothing in this component
   * may *depend* on it: ~70 members have no number and must stay selectable.
   */
  phoneDisplay?: string | null
}

/**
 * Enough that the answer is usually on screen, few enough that typing stays
 * responsive on a cheap Android phone — which is the actual target.
 */
const MAX_VISIBLE = 40

const STAGE_LABELS: Record<string, string> = Object.fromEntries(
  STAGES.map((s) => [s.value, s.label]),
)

/**
 * What of each row is searchable, for the shared ranked matcher.
 *
 * The number is included when present, so "ama 0244" finds the right Ama —
 * searching by number is how somebody with a phone in their hand actually
 * identifies a member. `phoneDisplay` is the already-redacted value, so a
 * viewer who may not see numbers cannot match on them either; absent or
 * redacted numbers contribute nothing and the row still matches on name.
 */
const searchFields = (option: MemberChoice): SearchFields => ({
  name: option.name,
  cellName: option.cellName,
  extra: STAGE_LABELS[option.membershipStage] ?? option.membershipStage,
  phoneDisplay: option.phoneDisplay,
})

export function MemberCombobox({
  value,
  onChange,
  options,
  id,
  emptyLabel = 'Nobody yet',
}: {
  value: string | null
  onChange: (id: string | null) => void
  options: MemberChoice[]
  id?: string
  /** What "no selection" is called in this context. */
  emptyLabel?: string
}) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)

  const selected = useMemo(
    () => (value ? options.find((o) => o.id === value) : undefined),
    [options, value],
  )

  /* Tokenised once per option list, not once per keystroke. */
  const searcher = useMemo(() => createSearcher(options, searchFields), [options])

  const { visible, hiddenCount } = useMemo(() => {
    const found = searcher(query)
    return {
      visible: found.slice(0, MAX_VISIBLE),
      hiddenCount: Math.max(0, found.length - MAX_VISIBLE),
    }
  }, [searcher, query])

  function pick(option: MemberChoice) {
    onChange(option.id)
    setQuery('')
    setActiveIndex(0)
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((i) => Math.min(i + 1, visible.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((i) => Math.max(i - 1, 0))
    } else if (event.key === 'Enter') {
      // Never let a pick submit the surrounding form as well.
      event.preventDefault()
      const option = visible[activeIndex]
      if (option) pick(option)
    } else if (event.key === 'Escape' && query) {
      // Clear the filter before the dialog gets the key and closes.
      event.preventDefault()
      event.stopPropagation()
      setQuery('')
    }
  }

  return (
    /* `min-w-0` so the picker shrinks with its container rather than widening
       it — the dialogs it lives in are grids, where the default is the latter. */
    <div className="min-w-0 space-y-2">
      {/*
       * The current answer, stated in words rather than implied by a
       * highlighted row somewhere in a scrolling list.
       */}
      <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
        <span className="flex min-w-0 flex-1 items-baseline">
          {selected ? (
            <>
              {/*
               * The NAME is what truncates, and the detail after it does not.
               * Ghanaian names here run to four and five parts, and letting the
               * whole line truncate as one unit cut off the cell — which is the
               * very field that tells two people of the same name apart, and so
               * the last thing that should disappear.
               */}
              <span className="truncate font-medium">{selected.name}</span>
              <span className="shrink-0 whitespace-nowrap text-muted-foreground">
                {/*
                 * The number comes before the cell on the confirmed selection:
                 * this line is the last thing read before granting access, and
                 * the number is what proves it is the right person.
                 */}
                {selected.phoneDisplay ? ` · ${selected.phoneDisplay}` : ''}
                {selected.cellName ? ` · ${selected.cellName}` : ' · no cell'}
              </span>
            </>
          ) : (
            <span className="truncate text-muted-foreground">{emptyLabel}</span>
          )}
        </span>
        {selected ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 px-2 text-xs"
            onClick={() => {
              onChange(null)
              inputRef.current?.focus()
            }}
          >
            <X className="size-3.5" />
            Clear
          </Button>
        ) : null}
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id={id}
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            visible[activeIndex] ? `${listId}-${visible[activeIndex].id}` : undefined
          }
          autoComplete="off"
          className="pl-9"
          placeholder="Search by name or cell…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActiveIndex(0)
          }}
          onKeyDown={onKeyDown}
        />
      </div>

      <ul
        id={listId}
        role="listbox"
        aria-label="Members"
        className="max-h-56 overflow-y-auto rounded-lg border divide-y"
      >
        {visible.length === 0 ? (
          <li className="px-3 py-6 text-center text-sm text-muted-foreground">
            Nobody on the roll matches “{query}”.
          </li>
        ) : (
          visible.map((option, index) => {
            const isSelected = option.id === value
            return (
              <li
                key={option.id}
                id={`${listId}-${option.id}`}
                role="option"
                aria-selected={isSelected}
                onClick={() => pick(option)}
                onMouseEnter={() => setActiveIndex(index)}
                className={`flex cursor-pointer items-center gap-3 px-3 py-2 text-sm ${
                  index === activeIndex ? 'bg-accent' : ''
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{option.name}</span>
                  {/*
                   * Cell and stage, always both, because this is what tells two
                   * people with the same name apart. "No cell" is said out loud
                   * rather than left blank — a leader with no cell of their own
                   * is worth noticing.
                   */}
                  <span className="block truncate text-xs text-muted-foreground">
                    {/*
                     * Number first where the caller supplies one, because it
                     * is the only field here that is unique to a person.
                     */}
                    {option.phoneDisplay ? `${option.phoneDisplay} · ` : ''}
                    {option.cellName ?? 'No cell'} ·{' '}
                    {STAGE_LABELS[option.membershipStage] ?? option.membershipStage}
                  </span>
                </span>
                {isSelected ? <Check className="size-4 shrink-0 text-primary" /> : null}
              </li>
            )
          })
        )}
      </ul>

      {hiddenCount > 0 ? (
        <p className="text-xs text-muted-foreground">
          {hiddenCount.toLocaleString()} more {hiddenCount === 1 ? 'match' : 'matches'} — keep
          typing to narrow it down.
        </p>
      ) : null}
    </div>
  )
}
