/**
 * Pick specific people to text, by name.
 *
 * The attribute filters cannot express "text Ama", which is the request the
 * office makes most often. Before this it was done from somebody's own phone,
 * outside the app — unrecorded, unaudited, and invisible to the next person
 * who wondered whether she had already been contacted.
 *
 * Two deliberate restraints:
 *
 * - **It searches, it does not browse.** Two characters minimum and twenty
 *   results, matching the server's own limits. A picker you can scroll from A
 *   to Z is a roster export, and this screen is reachable with `sms.create`
 *   alone, which is not permission to read the roll.
 * - **It shows the number the text would go to**, because "Ama Mensah" does
 *   not distinguish between two Amas and this roster has genuine duplicates.
 *   The number is redacted server-side for anyone without
 *   `members.read.phone`, so a viewer who may not read contact details sees
 *   only whether one exists. Someone unreachable is still selectable — the
 *   compose screen then reports them as an exclusion rather than letting the
 *   count quietly disagree with the selection.
 */
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Search, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { memberSearchQueryOptions, segmentMemberNamesQueryOptions } from '@/lib/queries/segments'
import type { MemberSearchResult } from '@/lib/server/segments'

/** Matches the server's `memberIds` cap, so the UI refuses before the request does. */
const MAX_SELECTED = 100

export function MemberPicker({
  selected,
  onChange,
}: {
  selected: string[]
  onChange: (next: string[]) => void
}) {
  const [term, setTerm] = useState('')
  const [debounced, setDebounced] = useState('')

  /*
   * Debounced, unlike the chip filters. Those are discrete taps with nothing
   * worth waiting out; this is typing, and querying every keystroke would fire
   * a request per character for a name nobody has finished spelling.
   */
  useEffect(() => {
    const id = setTimeout(() => setDebounced(term), 250)
    return () => clearTimeout(id)
  }, [term])

  const results = useQuery(memberSearchQueryOptions(debounced))

  /*
   * Labels for whatever ids we were handed. The component may be mounted
   * against a definition it did not build — a saved segment, or a draft
   * restored from elsewhere — in which case `selected` is uuids and nothing
   * else. Without this the chips would read "3 selected" and the sender could
   * not tell who they were about to text.
   */
  const names = useQuery(segmentMemberNamesQueryOptions(selected))
  const labels = new Map<string, MemberSearchResult>()
  for (const row of names.data ?? []) labels.set(row.id, row)
  for (const row of results.data ?? []) labels.set(row.id, row)

  const atCap = selected.length >= MAX_SELECTED

  const toggle = (id: string) => {
    if (selected.includes(id)) {
      onChange(selected.filter((s) => s !== id))
    } else if (!atCap) {
      onChange([...selected, id])
    }
  }

  return (
    <div>
      <p className="mb-2 text-sm font-medium">Specific people</p>

      {selected.length > 0 ? (
        <ul className="mb-3 flex flex-wrap gap-2">
          {selected.map((id) => {
            const row = labels.get(id)
            return (
              <li key={id}>
                <button
                  type="button"
                  onClick={() => toggle(id)}
                  className="flex items-center gap-1.5 rounded-full border border-primary bg-primary px-3 py-1.5 text-sm text-primary-foreground"
                  aria-label={`Remove ${row?.displayName ?? 'this person'}`}
                >
                  {/*
                   * The uuid is never shown. While the label query is in
                   * flight a neutral placeholder is honest; a raw id would
                   * read as a bug and tells the sender nothing.
                   */}
                  {row?.displayName ?? (names.isPending ? 'Loading…' : 'Unknown member')}
                  {/*
                   * The number rides along on the chip, not just in the search
                   * results: once the list is picked the results are gone, and
                   * this is what the sender re-reads before pressing send.
                   */}
                  {row && !row.hasPhone
                    ? ' · no number'
                    : row?.phoneDisplay
                      ? ` · ${row.phoneDisplay}`
                      : ''}
                  <X className="size-3.5" />
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}

      <div className="relative">
        <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="Search by name…"
          className="pl-9"
          aria-label="Search for a person by name"
        />
      </div>

      {atCap ? (
        <p className="mt-2 text-xs text-muted-foreground">
          That is the most people you can name on one campaign ({MAX_SELECTED}). For more than this,
          use the filters above — a long list of names is a frozen audience, which is what the
          filters exist to avoid.
        </p>
      ) : null}

      {term.trim().length > 0 && term.trim().length < 2 ? (
        <p className="mt-2 text-xs text-muted-foreground">Keep typing — two letters at least.</p>
      ) : null}

      {results.isPending && debounced.trim().length >= 2 ? (
        <p className="mt-2 text-xs text-muted-foreground">Searching…</p>
      ) : null}

      {results.data && results.data.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Nobody on the roll matches “{debounced}”.
        </p>
      ) : null}

      {results.data && results.data.length > 0 ? (
        <ul className="mt-2 divide-y rounded-lg border">
          {results.data.map((row) => {
            const on = selected.includes(row.id)
            return (
              <li key={row.id}>
                <button
                  type="button"
                  onClick={() => toggle(row.id)}
                  disabled={!on && atCap}
                  aria-pressed={on}
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent/10 disabled:opacity-50"
                >
                  <span
                    className={`flex size-4 shrink-0 items-center justify-center rounded border ${
                      on ? 'border-primary bg-primary text-primary-foreground' : ''
                    }`}
                  >
                    {on ? <Check className="size-3" /> : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{row.displayName}</span>
                    <span className="block text-xs text-muted-foreground">
                      {[
                        /*
                         * Number first: it is the field that tells two people
                         * of the same name apart, which is the mistake this
                         * list exists to prevent. "Hidden" rather than nothing
                         * when a number exists but the viewer may not read it,
                         * so an absent number is never confused with a
                         * withheld one.
                         */
                        row.hasPhone ? (row.phoneDisplay ?? 'number hidden') : 'no phone number',
                        row.cellName ?? 'No cell',
                        /*
                         * Status is shown because a non-active member will be
                         * dropped by the default `active` filter even though
                         * you named them. Seeing "inactive" here explains the
                         * exclusion the compose screen is about to report.
                         */
                        row.status === 'active' ? null : row.status,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}

      <p className="mt-2 text-xs text-muted-foreground">
        Naming people <strong>narrows</strong> the audience — it combines with the filters above
        rather than overriding them. To text only these people, leave the other filters on “any”.
      </p>
    </div>
  )
}
