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
 * Which follow-up question a status implies.
 *
 * One place decides it: the form uses it to show fields, the detail page uses
 * it to decide what is worth displaying, and the server uses it to clear what
 * no longer applies. Asking all five at once would ask a student about their
 * industry and an employee about the skills they would like to work with,
 * which is how a form teaches people to ignore it.
 *
 * "Other" asks what it is, because "Other" on its own records nothing.
 */
export function followUpFor(status: EmploymentStatus | null): {
  education: boolean
  job: boolean
  business: boolean
  skills: boolean
  other: boolean
} {
  return {
    education: status === 'student',
    job: status === 'employed',
    business: status === 'self_employed',
    skills: status === 'unemployed',
    other: status === 'other',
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
