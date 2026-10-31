/**
 * The one member form, shared by "add" and "edit".
 *
 * Deliberately NOT asking for a date of birth: the source spreadsheet only
 * ever captured a birth month and an age bracket, so a date field would make
 * new records silently incomparable with the 910 imported ones. Month is what
 * the birthday report can actually use for everybody.
 */
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  EDUCATION_LEVELS,
  EDUCATION_LEVEL_LABELS,
  EMPLOYMENT_STATUSES,
  EMPLOYMENT_STATUS_LABELS,
  type EducationLevel,
  type EmploymentStatus,
  followUpFor,
} from '@/lib/employment'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

/** Today, ISO. Caps the date picker: nobody on this roll is born tomorrow. */
const TODAY = new Date().toISOString().slice(0, 10)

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
  displayName: string
  gender: 'male' | 'female' | null
  maritalStatus: 'single' | 'married' | 'divorced' | 'separated' | 'widowed' | null
  membershipStage: 'first_timer' | 'visitor' | 'regular' | 'member'
  status: 'active' | 'inactive' | 'relocated' | 'deceased'
  birthMonth: number | null
  /** ISO YYYY-MM-DD, or null. Supersedes birthMonth when both are known. */
  birthDate: string | null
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
  birthDate: null,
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
  canSeeContacts,
  canSeeAddress,
  submitLabel,
  pending,
  onSubmit,
  onCancel,
}: {
  initial: MemberFormValues
  cells: { id: string; name: string }[]
  ministries: { id: string; name: string }[]
  canSeeContacts: boolean
  canSeeAddress: boolean
  submitLabel: string
  pending: boolean
  onSubmit: (values: MemberFormValues) => void
  onCancel: () => void
}) {
  const [values, setValues] = useState(initial)

  const set = <K extends keyof MemberFormValues>(key: K, value: MemberFormValues[K]) =>
    setValues((v) => ({ ...v, [key]: value }))

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit(values)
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
         * Two fields for one fact, because the data really is two different
         * facts. Everyone imported has a month and nobody has a day, so the
         * month picker cannot be retired — but a date is what a birthday
         * message needs. Entering a date fills the month in and locks the
         * picker, so the two can never disagree.
         */}
        <Field
          label="Date of birth"
          htmlFor="birthDate"
          hint="The exact day, if you know it. This is what birthday messages use."
        >
          <Input
            id="birthDate"
            type="date"
            value={values.birthDate ?? ''}
            max={TODAY}
            onChange={(e) => {
              const next = e.target.value || null
              set('birthDate', next)
              /* Keep the month in step rather than leaving a stale one behind. */
              if (next) {
                const month = Number(next.slice(5, 7))
                if (month >= 1 && month <= 12) set('birthMonth', month)
              }
            }}
            className="h-11"
          />
        </Field>

        <Field
          label="Birth month"
          htmlFor="birthMonth"
          hint={
            values.birthDate
              ? 'Taken from the date of birth.'
              : 'Use this only when the exact day is unknown. A birthday message needs the day.'
          }
        >
          <Picker
            id="birthMonth"
            value={values.birthMonth ? String(values.birthMonth) : NONE}
            onChange={(v) => set('birthMonth', v === NONE ? null : Number(v))}
            placeholder="Not recorded"
            disabled={values.birthDate !== null}
            options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))}
          />
        </Field>

        <Field label="Cell" htmlFor="cell" hint="Whoever leads this cell looks after them.">
          <Picker
            id="cell"
            value={values.cellId ?? NONE}
            onChange={(v) => set('cellId', v === NONE ? null : v)}
            placeholder="Unassigned"
            options={cells.map((c) => ({ value: c.id, label: c.name }))}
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
              hint="Leave blank if they have none — better blank than wrong."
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
}: {
  id: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  placeholder?: string
  disabled?: boolean
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} className="h-11 w-full">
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
