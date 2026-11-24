/**
 * The one member form, shared by "add" and "edit".
 *
 * The birthday is a day and a month, with the year beside them as a separate
 * optional field. Most of the roster has a month and no day; that is a whole
 * record as far as this form is concerned, and the "birthdays still to
 * collect" worklist is where the missing days get filled in.
 */
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ExternalLink, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { similarMembersQueryOptions } from '@/lib/queries/members'
import {
  EDUCATION_LEVELS,
  EDUCATION_LEVEL_LABELS,
  EMPLOYMENT_STATUSES,
  EMPLOYMENT_STATUS_LABELS,
  type EducationLevel,
  type EmploymentStatus,
  followUpFor,
} from '@/lib/employment'
import { qualifiedCellName } from '@/lib/groups'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export const STAGES = [
  { value: 'first_timer', label: 'First timer' },
  { value: 'visitor', label: 'Visitor' },
  { value: 'regular', label: 'Regular' },
  { value: 'member', label: 'Member' },
] as const

export const STATUSES = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'relocated', label: 'Relocated' },
  { value: 'deceased', label: 'Deceased' },
] as const

export const MARITAL = [
  { value: 'single', label: 'Single' },
  { value: 'married', label: 'Married' },
  { value: 'divorced', label: 'Divorced' },
  { value: 'separated', label: 'Separated' },
  { value: 'widowed', label: 'Widowed' },
] as const

const NONE = '__none__'

export type MemberFormValues = {
  markPresent?: boolean
  registrationServiceId?: string | null
  displayName: string
  gender: 'male' | 'female' | null
  maritalStatus: 'single' | 'married' | 'divorced' | 'separated' | 'widowed' | null
  membershipStage: 'first_timer' | 'visitor' | 'regular' | 'member'
  status: 'active' | 'inactive' | 'relocated' | 'deceased'
  /** Day and month are a pair: both set, or both null. */
  birthMonth: number | null
  birthDay: number | null
  /** Independently optional — a birthday can be known without a year. */
  birthYear: number | null
  cellId: string | null
  ministryIds: string[]
  phone: string | null
  email: string | null
  employmentStatus: EmploymentStatus | null
  educationLevel: EducationLevel | null
  jobTitle: string | null
  industry: string | null
  businessType: string | null
  skills: string | null
  otherStatus: string | null
  residentialAddress: string | null
  notes: string | null
}

export const EMPTY_MEMBER: MemberFormValues = {
  displayName: '',
  gender: null,
  maritalStatus: null,
  membershipStage: 'first_timer',
  status: 'active',
  birthMonth: null,
  birthDay: null,
  birthYear: null,
  cellId: null,
  ministryIds: [],
  phone: null,
  email: null,
  employmentStatus: null,
  educationLevel: null,
  jobTitle: null,
  industry: null,
  businessType: null,
  skills: null,
  otherStatus: null,
  residentialAddress: null,
  notes: null,
}

export function MemberForm({
  initial,
  cells,
  ministries,
  registrationServices,
  allowMarkPresent = false,
  existingMemberId = null,
  canSeeContacts,
  canSeeAddress,
  submitLabel,
  pending,
  onSubmit,
  onCancel,
}: {
  initial: MemberFormValues
  cells: { id: string; name: string; regionName?: string | null }[]
  ministries: { id: string; name: string }[]
  allowMarkPresent?: boolean
  /**
   * The record being edited, so it is not offered as a match for itself.
   * Null when registering somebody new.
   */
  existingMemberId?: string | null
  registrationServices?: { id: string; date: string; typeName: string; canMarkPresent?: boolean }[]
  canSeeContacts: boolean
  canSeeAddress: boolean
  submitLabel: string
  pending: boolean
  onSubmit: (values: MemberFormValues) => void
  onCancel: () => void
}) {
  const [values, setValues] = useState(initial)

  /*
   * The year cap, read once per mount rather than once per module.
   *
   * It cannot be a module constant: this component is server-rendered, and on
   * Workers a module-scope `new Date()` is the Unix epoch — module evaluation
   * runs before any I/O and workerd advances the clock only on I/O, so as a
   * file-level constant this shipped `max="1970"` into the HTML.
   *
   * Nor can it be a bare `new Date()` in the body: that is an impure render,
   * and React may call a render any number of times. A lazy state initialiser
   * is both — evaluated during the first render, which on the server is
   * inside a request and therefore after I/O, and never re-evaluated.
   *
   * It is only a spinner bound either way. A future year is actually refused
   * by the server validator, which re-checks on every request.
   */

  const set = <K extends keyof MemberFormValues>(key: K, value: MemberFormValues[K]) =>
    setValues((v) => ({ ...v, [key]: value }))

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit({
          ...values,
          markPresent:
            allowMarkPresent &&
            Boolean(values.markPresent) &&
            Boolean(
              registrationServices?.find((service) => service.id === values.registrationServiceId)
                ?.canMarkPresent,
            ),
        })
      }}
      className="space-y-7"
    >
      <Field label="Full name" htmlFor="displayName">
        <Input
          id="displayName"
          required
          value={values.displayName}
          onChange={(e) => set('displayName', e.target.value)}
          className="h-11"
          placeholder="As they write it themselves"
        />
      </Field>

      <PossibleMatches
        name={values.displayName}
        phone={canSeeContacts ? values.phone : null}
        gender={values.gender}
        excludeId={existingMemberId}
      />

      {registrationServices ? (
        <Field
          label="Registered at service"
          htmlFor="registrationServiceId"
          hint="Optional. Records where this person registered; attendance is marked separately."
        >
          <Picker
            id="registrationServiceId"
            value={values.registrationServiceId ?? NONE}
            onChange={(v) =>
              setValues((current) => ({
                ...current,
                registrationServiceId: v === NONE ? null : v,
                markPresent: false,
              }))
            }
            placeholder="No service attribution"
            options={registrationServices.map((service) => ({
              value: service.id,
              label: `${service.typeName} · ${service.date}`,
            }))}
          />
        </Field>
      ) : null}

      {allowMarkPresent &&
      registrationServices?.find((service) => service.id === values.registrationServiceId)
        ?.canMarkPresent ? (
        <label className="flex items-center gap-3 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={Boolean(values.markPresent)}
            disabled={pending}
            onChange={(event) => set('markPresent', event.target.checked)}
          />
          Mark this person present at the selected service
        </label>
      ) : null}

      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Gender" htmlFor="gender">
          <Picker
            id="gender"
            value={values.gender ?? NONE}
            onChange={(v) => set('gender', v === NONE ? null : (v as 'male' | 'female'))}
            placeholder="Not recorded"
            options={[
              { value: 'male', label: 'Male' },
              { value: 'female', label: 'Female' },
            ]}
          />
        </Field>

        <Field label="Marital status" htmlFor="marital">
          <Picker
            id="marital"
            value={values.maritalStatus ?? NONE}
            onChange={(v) =>
              set('maritalStatus', v === NONE ? null : (v as MemberFormValues['maritalStatus']))
            }
            placeholder="Not recorded"
            options={MARITAL.map((m) => ({ value: m.value, label: m.label }))}
          />
        </Field>

        {/*
         * One fact, one control. The day and the month are the birthday —
         * both or neither, which the server enforces too. The year sits
         * beside them and is genuinely optional: people give the day they
         * were born on far more readily than the year, and nothing in this
         * app has ever needed the year to do its job.
         */}
        <Field
          label="Birthday"
          htmlFor="birthDay"
          hint="The day is what a birthday message needs. A month on its own can be saved, but nothing is sent for it."
        >
          <div className="grid grid-cols-2 gap-2">
            <Input
              id="birthDay"
              aria-label="Day of birth"
              type="number"
              inputMode="numeric"
              min={1}
              max={31}
              value={values.birthDay ?? ''}
              onChange={(e) => set('birthDay', e.target.value ? Number(e.target.value) : null)}
              placeholder="Day"
              className="h-11 w-full tabular-nums"
            />
            <Picker
              id="birthMonth"
              aria-label="Month of birth"
              value={values.birthMonth ? String(values.birthMonth) : NONE}
              onChange={(v) => set('birthMonth', v === NONE ? null : Number(v))}
              placeholder="Month"
              options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))}
            />
          </div>
        </Field>

        {/*
         * Year of birth is deliberately not asked for here.
         *
         * Nothing in the app uses it: the birthday job, the monthly report and
         * the segment builder all ask month-and-day questions. It was also the
         * one field that could be filled in and silently lost — the server
         * nulls `birthYear` unless a month is present, so "born 1994, day not
         * given" saved cleanly and kept nothing.
         *
         * `birthYear` stays in `MemberFormValues` and is still submitted, so a
         * year already on a record survives an edit untouched. Removing it
         * from the type would send `null` on every save and quietly erase the
         * years the import captured.
         */}
        <Field label="Cell" htmlFor="cell" hint="Whoever leads this cell looks after them.">
          <Picker
            id="cell"
            value={values.cellId ?? NONE}
            onChange={(v) => set('cellId', v === NONE ? null : v)}
            placeholder="Unassigned"
            /* Region-qualified: every region has an "Unassigned" cell, so a
               bare name cannot say whose. */
            options={cells.map((c) => ({
              value: c.id,
              label: qualifiedCellName(c.name, c.regionName),
            }))}
          />
        </Field>

        <Field label="Stage" htmlFor="stage">
          <Picker
            id="stage"
            value={values.membershipStage}
            onChange={(v) => set('membershipStage', v as MemberFormValues['membershipStage'])}
            options={STAGES.map((s) => ({ value: s.value, label: s.label }))}
          />
        </Field>

        <Field label="Status" htmlFor="status">
          <Picker
            id="status"
            value={values.status}
            onChange={(v) => set('status', v as MemberFormValues['status'])}
            options={STATUSES.map((s) => ({ value: s.value, label: s.label }))}
          />
        </Field>
      </div>

      {/*
       * Ministries are PLURAL and a cell is singular, and that asymmetry is
       * the data model showing through rather than an inconsistency: exactly
       * one cell owns a member's attendance, while serving in the choir and
       * ushering at the same time is normal. Toggle chips rather than a
       * multi-select listbox — they work with a thumb.
       */}
      <div className="space-y-2">
        <Label className="text-sm font-medium">Ministry</Label>
        {ministries.length === 0 ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            No ministries have been set up yet. Create them under Cells &amp; ministries, and they
            will appear here.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {ministries.map((m) => {
                const on = values.ministryIds.includes(m.id)
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      set(
                        'ministryIds',
                        on
                          ? values.ministryIds.filter((id) => id !== m.id)
                          : [...values.ministryIds, m.id],
                      )
                    }
                    className={`rounded-full border px-3.5 py-2 text-sm transition-colors ${
                      on
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'bg-card text-muted-foreground hover:bg-accent/10'
                    }`}
                  >
                    {m.name}
                  </button>
                )
              })}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Pick as many as apply, or none. Ministries do not affect attendance — that is the
              cell&rsquo;s job.
            </p>
          </>
        )}
      </div>

      {canSeeContacts || canSeeAddress ? (
        <div className="grid gap-5 sm:grid-cols-2">
          {canSeeContacts ? (
            <Field
              label="Phone"
              htmlFor="phone"
              hint="For foreign numbers, include the country code, e.g. +44. Leave blank if they have none."
            >
              <Input
                id="phone"
                type="tel"
                inputMode="tel"
                value={values.phone ?? ''}
                onChange={(e) => set('phone', e.target.value || null)}
                className="h-11"
                placeholder="024 123 4567"
              />
            </Field>
          ) : null}

          {canSeeContacts ? (
            <Field
              label="Email"
              htmlFor="email"
              hint="Only needed if they should get their sign-in details by email."
            >
              <Input
                id="email"
                type="email"
                inputMode="email"
                autoComplete="off"
                value={values.email ?? ''}
                onChange={(e) => set('email', e.target.value || null)}
                className="h-11"
                placeholder="name@example.com"
              />
            </Field>
          ) : null}

          {canSeeAddress ? (
            <Field label="Address" htmlFor="address">
              <Input
                id="address"
                value={values.residentialAddress ?? ''}
                onChange={(e) => set('residentialAddress', e.target.value || null)}
                className="h-11"
                placeholder="Area or suburb"
              />
            </Field>
          ) : null}
        </div>
      ) : null}

      {/*
       * One status, then only the follow-up that status implies. The branching
       * lives in `followUpFor` so the form, the detail page and the server all
       * agree on what each status asks for.
       */}
      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label="Employment or academic status"
          htmlFor="employmentStatus"
          hint="What they do — this decides which follow-up question is asked."
        >
          <Picker
            id="employmentStatus"
            value={values.employmentStatus ?? NONE}
            onChange={(v) => {
              const next = v === NONE ? null : (v as EmploymentStatus)
              set('employmentStatus', next)
              /*
               * Clear the follow-ups that no longer apply. Without this,
               * changing "employed" to "student" leaves a job title attached
               * to somebody the record now says is at school — invisible on
               * the form, and wrong in every report that reads it.
               */
              const keep = followUpFor(next)
              if (!keep.education) set('educationLevel', null)
              if (!keep.job) {
                set('jobTitle', null)
                set('industry', null)
              }
              if (!keep.business) set('businessType', null)
              if (!keep.skills) set('skills', null)
              if (!keep.other) set('otherStatus', null)
            }}
            placeholder="Not recorded"
            options={EMPLOYMENT_STATUSES.map((v) => ({
              value: v,
              label: EMPLOYMENT_STATUS_LABELS[v],
            }))}
          />
        </Field>

        {followUpFor(values.employmentStatus).education ? (
          <Field label="Level of education" htmlFor="educationLevel">
            <Picker
              id="educationLevel"
              value={values.educationLevel ?? NONE}
              onChange={(v) => set('educationLevel', v === NONE ? null : (v as EducationLevel))}
              placeholder="Not recorded"
              options={EDUCATION_LEVELS.map((v) => ({
                value: v,
                label: EDUCATION_LEVEL_LABELS[v],
              }))}
            />
          </Field>
        ) : null}

        {followUpFor(values.employmentStatus).job ? (
          <>
            <Field label="Job title or role" htmlFor="jobTitle">
              <Input
                id="jobTitle"
                value={values.jobTitle ?? ''}
                onChange={(e) => set('jobTitle', e.target.value || null)}
                className="h-11"
                placeholder="e.g. Nurse"
              />
            </Field>
            <Field
              label="Industry"
              htmlFor="industry"
              hint="Education, healthcare, banking, manufacturing, agriculture, construction…"
            >
              <Input
                id="industry"
                value={values.industry ?? ''}
                onChange={(e) => set('industry', e.target.value || null)}
                className="h-11"
                placeholder="e.g. Healthcare"
              />
            </Field>
          </>
        ) : null}

        {followUpFor(values.employmentStatus).business ? (
          <Field label="Business or services provided" htmlFor="businessType">
            <Input
              id="businessType"
              value={values.businessType ?? ''}
              onChange={(e) => set('businessType', e.target.value || null)}
              className="h-11"
              placeholder="e.g. Tailoring"
            />
          </Field>
        ) : null}

        {followUpFor(values.employmentStatus).skills ? (
          <Field
            label="Skills they could work with"
            htmlFor="skills"
            hint="Construction, car repairs, sewing, fashion, civil engineering, banking…"
          >
            <Input
              id="skills"
              value={values.skills ?? ''}
              onChange={(e) => set('skills', e.target.value || null)}
              className="h-11"
              placeholder="What they can do"
            />
          </Field>
        ) : null}

        {followUpFor(values.employmentStatus).other ? (
          <Field
            label="What they do"
            htmlFor="otherStatus"
            hint="In their own words. Saving “Other” on its own records nothing."
          >
            <Input
              id="otherStatus"
              value={values.otherStatus ?? ''}
              onChange={(e) => set('otherStatus', e.target.value || null)}
              className="h-11"
              placeholder="e.g. Retired, National Service"
            />
          </Field>
        ) : null}
      </div>

      <Field label="Notes" htmlFor="notes">
        <Input
          id="notes"
          value={values.notes ?? ''}
          onChange={(e) => set('notes', e.target.value || null)}
          className="h-11"
          placeholder="Anything worth remembering"
        />
      </Field>

      <div className="flex items-center justify-end gap-2 border-t pt-5">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending || values.displayName.trim().length < 2}>
          {pending ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  )
}

/**
 * "This person may already be on the roll."
 *
 * Shown while the name is being typed, because the only moment this warning is
 * worth anything is before the record exists. Three deliberate restraints:
 *
 *  - **It never blocks.** Families share handsets and distinct people share
 *    names on this roster, so the registrar decides — the panel is evidence,
 *    not a gate. Nothing here disables the submit button.
 *  - **It opens matches in a new tab.** Checking a suspected match must not
 *    throw away a half-filled form, which is what navigating in place would
 *    do on a phone.
 *  - **It stays quiet until it has something to say.** No spinner, no "no
 *    matches found" — a registrar entering a genuinely new person should see
 *    nothing at all, so that when something does appear it is read.
 */
function PossibleMatches({
  name,
  phone,
  gender,
  excludeId,
}: {
  name: string
  phone: string | null
  gender: 'male' | 'female' | null
  excludeId: string | null
}) {
  /*
   * Debounced: each call scans the whole roster, and a request per keystroke
   * for a name nobody has finished spelling is wasted work on a phone with one
   * bar of signal.
   */
  const [debounced, setDebounced] = useState({ name: '', phone: null as string | null })
  useEffect(() => {
    const id = setTimeout(() => setDebounced({ name, phone }), 350)
    return () => clearTimeout(id)
  }, [name, phone])

  const trimmed = debounced.name.trim()
  const { data } = useQuery({
    ...similarMembersQueryOptions({
      name: trimmed,
      phone: debounced.phone,
      gender,
      excludeId,
    }),
    /*
     * Two characters is the floor for a name, matching every other search in
     * the app; a phone number on its own is enough by itself.
     */
    enabled: trimmed.length >= 2 || Boolean(debounced.phone && debounced.phone.length >= 9),
  })

  if (!data || data.length === 0) return null

  return (
    <output
      className="block rounded-xl border border-accent/40 bg-accent/5 p-4"
      data-possible-matches
    >
      <p className="flex items-start gap-2 text-sm font-medium">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-accent" />
        <span>
          {data.length === 1
            ? 'Someone on the roll looks like this person'
            : `${data.length} people on the roll look like this person`}
        </span>
      </p>

      <ul className="mt-3 space-y-2">
        {data.map((match) => (
          <li key={match.id}>
            <Link
              to="/members/$memberId"
              params={{ memberId: match.id }}
              target="_blank"
              rel="noreferrer"
              className="flex items-start gap-2 rounded-lg border bg-card px-3 py-2.5 text-sm hover:bg-accent/10"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{match.displayName}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[
                    match.cellName ?? 'No cell',
                    STAGES.find((s) => s.value === match.membershipStage)?.label,
                    /*
                     * The number, where the viewer may see it. "Same number"
                     * is still said when they may not, because that is the
                     * strongest signal on offer and withholding the digits is
                     * not a reason to withhold the fact.
                     */
                    match.phoneDisplay ?? (match.samePhone ? 'same number' : null),
                    match.status === 'active' ? null : match.status,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span className="mt-1 block text-xs text-muted-foreground/80">
                  {match.reasons.join(', ')}
                </span>
              </span>
              <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>

      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        Opens in a new tab, so nothing typed here is lost. If none of them is the same person, carry
        on — two people really can share a name.
      </p>
    </output>
  )
}

function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string
  htmlFor: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={htmlFor} className="text-sm font-medium">
        {label}
      </Label>
      {children}
      {hint ? <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

function Picker({
  id,
  value,
  onChange,
  options,
  placeholder,
  disabled,
  /* For a picker that shares one visible label with another control. */
  'aria-label': ariaLabel,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} aria-label={ariaLabel} className="w-full data-[size=default]:h-11">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {placeholder ? <SelectItem value={NONE}>{placeholder}</SelectItem> : null}
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
