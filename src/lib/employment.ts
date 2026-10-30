/**
 * Employment and education vocabulary.
 *
 * Client-safe (CLAUDE.md §1): the member form needs these lists to draw its
 * pickers and the detail page needs the labels to render a value, while the
 * enums themselves live in `src/db/schema/enums.ts`, which must never reach
 * the browser. Same split as `src/lib/dates.ts` and `src/lib/audit.ts`.
 *
 * The wording follows the old registration form rather than improving on it,
 * because a few hundred people answered those exact words and a relabelled
 * option is a different question.
 */

export const EMPLOYMENT_STATUSES = [
  'student',
  'employed',
  'self_employed',
  'unemployed',
  'other',
] as const
export type EmploymentStatus = (typeof EMPLOYMENT_STATUSES)[number]

export const EMPLOYMENT_STATUS_LABELS: Record<EmploymentStatus, string> = {
  student: 'Student',
  employed: 'Employed',
  self_employed: 'Self-employed',
  unemployed: 'Unemployed',
  other: 'Other',
}

export const EDUCATION_LEVELS = [
  'primary',
  'jhs',
  'shs',
  'diploma',
  'hnd',
  'professional',
  'degree',
  'masters',
  'phd',
] as const
export type EducationLevel = (typeof EDUCATION_LEVELS)[number]

export const EDUCATION_LEVEL_LABELS: Record<EducationLevel, string> = {
  primary: 'Primary',
  jhs: 'JHS',
  shs: 'SHS',
  diploma: 'Diploma',
  hnd: 'HND',
  professional: 'Professional course',
  degree: 'Degree (University)',
  masters: 'Masters',
  phd: 'PhD',
}

/**
 * Which follow-up the form asks, given a status.
 *
 * The branching is the form's, reproduced here so one place decides it: the
 * input form uses it to show fields, and the detail page uses it to decide
 * what is worth displaying. `other` deliberately has no follow-up — the form
 * asked nothing either.
 */
export function followUpFor(status: EmploymentStatus | null): {
  education: boolean
  job: boolean
  business: boolean
  skills: boolean
} {
  return {
    education: status === 'student',
    job: status === 'employed',
    business: status === 'self_employed',
    skills: status === 'unemployed',
  }
}

export function employmentLabel(value: string | null): string | null {
  if (!value) return null
  return EMPLOYMENT_STATUS_LABELS[value as EmploymentStatus] ?? value
}

export function educationLabel(value: string | null): string | null {
  if (!value) return null
  return EDUCATION_LEVEL_LABELS[value as EducationLevel] ?? value
}
