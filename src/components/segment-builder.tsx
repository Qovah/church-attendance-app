/**
 * The segment builder: who a campaign goes to.
 *
 * Flat by design. Every clause ANDs with the others and every chip within a
 * clause ORs with its siblings, which is enough for every segment the church
 * actually asked for and is readable without training. A nested AND/OR tree
 * would be more expressive and, on a phone, unusable — and an audience nobody
 * can read back before spending money on it is a liability, not a feature.
 */
import { MemberPicker } from '@/components/member-picker'
import { ToggleChips } from '@/components/toggle-chips'
import { MONTH_NAMES } from '@/lib/dates'
import type { SegmentBuilderOptions, SegmentDefinition } from '@/lib/server/segments'

const STAGES = [
  { value: 'first_timer' as const, label: 'First timer' },
  { value: 'visitor' as const, label: 'Visitor' },
  { value: 'regular' as const, label: 'Regular' },
  { value: 'member' as const, label: 'Member' },
]

const GENDERS = [
  { value: 'male' as const, label: 'Male' },
  { value: 'female' as const, label: 'Female' },
]

const MARITAL = [
  { value: 'single' as const, label: 'Single' },
  { value: 'married' as const, label: 'Married' },
  { value: 'widowed' as const, label: 'Widowed' },
  { value: 'divorced' as const, label: 'Divorced' },
  { value: 'separated' as const, label: 'Separated' },
]

const MONTHS = MONTH_NAMES.slice(1).map((name, i) => ({
  value: i + 1,
  label: name.slice(0, 3),
}))

const ABSENCE = [1, 2, 3, 4, 6, 8]

export function SegmentBuilder({
  value,
  onChange,
  options,
}: {
  value: SegmentDefinition
  onChange: (next: SegmentDefinition) => void
  options: SegmentBuilderOptions
}) {
  const patch = (next: Partial<SegmentDefinition>) => onChange({ ...value, ...next })

  return (
    <div className="space-y-6">
      {/*
       * First, above the attribute filters, because "text this one person" is
       * a different intent from "text everyone who matches" and the person
       * holding that intent should not have to scroll past six filters they do
       * not want to find it.
       */}
      <MemberPicker
        selected={value.memberIds ?? []}
        onChange={(memberIds) => patch({ memberIds })}
      />

      <ToggleChips
        label="Membership stage"
        anyLabel="Any stage"
        options={STAGES}
        selected={value.stages ?? []}
        onChange={(stages) => patch({ stages })}
      />

      <ToggleChips
        label="Gender"
        anyLabel="Any"
        options={GENDERS}
        selected={value.genders ?? []}
        onChange={(genders) => patch({ genders })}
      />

      <ToggleChips
        label="Marital status"
        anyLabel="Any"
        options={MARITAL}
        selected={value.maritalStatuses ?? []}
        onChange={(maritalStatuses) => patch({ maritalStatuses })}
      />

      <div>
        <ToggleChips
          label="Month of Birth"
          anyLabel="Any month"
          options={MONTHS}
          selected={value.birthMonths ?? []}
          onChange={(birthMonths) => patch({ birthMonths })}
        />
        <p className="mt-2 text-xs text-muted-foreground">
          This is what replaces the twelve birthday tabs — March is a filter, not a list somebody
          retypes each year.
        </p>
      </div>

      {options.cells.length > 0 ? (
        <ToggleChips
          label="Cell"
          anyLabel="Any cell"
          options={options.cells.map((c) => ({ value: c.id, label: c.name }))}
          selected={value.cellIds ?? []}
          onChange={(cellIds) => patch({ cellIds })}
        />
      ) : null}

      {options.ministries.length > 0 ? (
        <ToggleChips
          label="Ministry"
          anyLabel="Any ministry"
          options={options.ministries.map((m) => ({ value: m.id, label: m.name }))}
          selected={value.ministryIds ?? []}
          onChange={(ministryIds) => patch({ ministryIds })}
        />
      ) : null}

      {options.ageGroups.length > 0 ? (
        <div>
          <ToggleChips
            label="Age group"
            anyLabel="Any age"
            options={options.ageGroups.map((a) => ({
              value: a.value,
              label: a.value,
              hint: String(a.count),
            }))}
            selected={value.ageGroupsReported ?? []}
            onChange={(ageGroupsReported) => patch({ ageGroupsReported })}
          />
          {/*
           * Said plainly, because the overlap is real: this roster holds both
           * "13 to 19" and "16 to 21" from different versions of the form, so
           * a 17-year-old may be filed under either. Selecting one bracket can
           * miss people the other bracket holds.
           */}
          <p className="mt-2 text-xs text-muted-foreground">
            Brackets are exactly as each person reported them at signup, and older forms used
            different ranges that overlap — so these are approximate and do not update as people get
            older.
          </p>
        </div>
      ) : null}

      <div>
        <p className="mb-2 text-sm font-medium">Absence</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={value.absentAtLeast == null}
            onClick={() => patch({ absentAtLeast: null })}
            className={chip(value.absentAtLeast == null)}
          >
            Anyone
          </button>
          {ABSENCE.map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={value.absentAtLeast === n}
              onClick={() => patch({ absentAtLeast: n })}
              className={chip(value.absentAtLeast === n)}
            >
              Missed {n}+
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Uses the same rule as the absence watchlist: consecutive closed gatherings that count
          toward the streak, never counting a service held before someone joined.
        </p>
      </div>
    </div>
  )
}

function chip(on: boolean): string {
  return `rounded-full border px-3.5 py-2 text-sm transition-colors ${
    on
      ? 'border-primary bg-primary text-primary-foreground'
      : 'bg-card text-muted-foreground hover:bg-accent/10'
  }`
}
