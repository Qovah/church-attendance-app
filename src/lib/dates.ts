/**
 * Date helpers for services.
 *
 * A service belongs to a *day*, not an instant, so its date is stored and
 * handled as a plain `YYYY-MM-DD` string. Parsing one with `new Date(iso)`
 * would read it as UTC midnight and render as the previous day for anyone west
 * of Greenwich, so the parts are split out and fed to the local constructor
 * instead.
 */

const pad = (n: number) => String(n).padStart(2, '0')

/** Today in the viewer's own timezone, as `YYYY-MM-DD`. */
export function todayLocal(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Month names, indexed 1-12 with a blank at 0.
 *
 * `members.birthMonth` is a 1-based integer, so the leading blank lets
 * `MONTH_NAMES[m]` be written without an off-by-one adjustment at every call
 * site.
 */
export const MONTH_NAMES = [
  '',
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
] as const

/**
 * Day names indexed to match JS `getDay()` and `service_types.day_of_week`,
 * so `DAY_NAMES[t.dayOfWeek]` needs no adjustment.
 */
export const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const

/** `07:30` → `7:30 am`. Returns the input unchanged if unparseable. */
export function formatTimeOfDay(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) return hhmm
  const suffix = h < 12 ? 'am' : 'pm'
  const hour12 = h % 12 === 0 ? 12 : h % 12
  return `${hour12}:${pad(m)} ${suffix}`
}

/** Matches `service_cadence` in the database. */
export type ServiceCadence = 'weekly' | 'monthly' | 'occasional'

/**
 * Which occurrence of a weekday within the month. `-1` is "last", which is
 * not the same promise as "fifth" — see the schema note on `week_of_month`.
 */
export const WEEK_OF_MONTH_LABELS: { value: number; label: string }[] = [
  { value: 1, label: 'First' },
  { value: 2, label: 'Second' },
  { value: 3, label: 'Third' },
  { value: 4, label: 'Fourth' },
  { value: -1, label: 'Last' },
]

const ordinalFor = (weekOfMonth: number): string =>
  WEEK_OF_MONTH_LABELS.find((w) => w.value === weekOfMonth)?.label ?? ''

/**
 * A service type's schedule in words: `Every Sunday at 7:30 am`, or
 * `First Sunday of the month at 6:00 pm`.
 *
 * The cadence is load-bearing, not decoration. Saying "Sundays" for a monthly
 * thanksgiving service is simply false, and it is the kind of false that
 * nobody reports as a bug — it just quietly makes the screen untrustworthy.
 *
 * Every part is optional and the empty case is legitimate: a convention or a
 * funeral service is held when it is held. This is presentational only —
 * nothing filters attendance by it, because a Sunday service moved to a
 * Thursday for a funeral still has to be markable without ceremony.
 */
export function describeSchedule(
  dayOfWeek: number | null,
  defaultStartTime: string | null,
  cadence: ServiceCadence = 'weekly',
  weekOfMonth: number | null = null,
): string {
  const day = dayOfWeek === null ? null : DAY_NAMES[dayOfWeek]
  const time = defaultStartTime ? formatTimeOfDay(defaultStartTime) : null
  const at = time ? ` at ${time}` : ''

  if (cadence === 'occasional') {
    return time ? `No fixed schedule, usually${at}` : 'No fixed schedule'
  }

  if (cadence === 'monthly') {
    if (!day) return `Monthly${at}`
    const ordinal = weekOfMonth === null ? null : ordinalFor(weekOfMonth)
    return ordinal ? `${ordinal} ${day} of the month${at}` : `Monthly, on a ${day}${at}`
  }

  if (!day) return time ? `Weekly${at}` : 'Weekly'
  return `Every ${day}${at}`
}

/**
 * The most recent date on or before today matching a type's schedule, as
 * `YYYY-MM-DD`, or null when it has no pattern to go on.
 *
 * Used to default the "mark another date" picker: choosing Midweek Service
 * should offer last Wednesday, not today, because the reason to open that
 * dialog at all is almost always catching up on a gathering that has already
 * happened. A monthly service has to walk back to the right occurrence —
 * offering last Sunday for a first-Sunday service would be wrong three weeks
 * out of four, which is worse than offering nothing.
 *
 * Computed from the viewer's local date, so it agrees with their calendar.
 */
export function mostRecentOccurrence(
  dayOfWeek: number | null,
  cadence: ServiceCadence = 'weekly',
  weekOfMonth: number | null = null,
): string | null {
  if (dayOfWeek === null || cadence === 'occasional') return null

  const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

  const today = new Date()
  today.setHours(0, 0, 0, 0)

  const lastSuchDay = new Date(today)
  lastSuchDay.setDate(today.getDate() - ((today.getDay() - dayOfWeek + 7) % 7))

  if (cadence === 'weekly' || weekOfMonth === null) return iso(lastSuchDay)

  /*
   * Walk back month by month rather than computing an offset. A "fifth
   * Sunday" does not exist in most months and "last" lands on a different
   * date each time, so stepping and testing is both shorter and right; two
   * iterations is the worst case for any real pattern, and the bound stops a
   * nonsense `weekOfMonth` spinning forever.
   */
  for (let back = 0; back < 14; back += 1) {
    const probe = new Date(today.getFullYear(), today.getMonth() - back, 1)
    const candidate = nthWeekdayOfMonth(
      probe.getFullYear(),
      probe.getMonth(),
      dayOfWeek,
      weekOfMonth,
    )
    if (candidate && candidate <= today) return iso(candidate)
  }
  return null
}

/**
 * The `n`th `dayOfWeek` of a month, where `n` is 1-4 or -1 for the last one.
 * Returns null when that occurrence does not exist in that month.
 */
function nthWeekdayOfMonth(year: number, month: number, dayOfWeek: number, n: number): Date | null {
  if (n === -1) {
    const last = new Date(year, month + 1, 0)
    last.setDate(last.getDate() - ((last.getDay() - dayOfWeek + 7) % 7))
    return last
  }
  if (n < 1 || n > 4) return null
  const first = new Date(year, month, 1)
  const offset = (dayOfWeek - first.getDay() + 7) % 7
  const date = new Date(year, month, 1 + offset + (n - 1) * 7)
  return date.getMonth() === month ? date : null
}

/** `2026-10-25` → `Sun, 25 Oct 2026`. Returns the input unchanged if unparseable. */
export function formatServiceDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return iso
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

/**
 * A birthday as a person would say it: "14 March", or "14 March 1994".
 *
 * Returns null when there is no day, including the common half-recorded case
 * of a month on its own — a month is not a birthday, and showing "March" under
 * that label invites somebody to believe a greeting will go out. Use
 * `MONTH_NAMES` directly where a bare month is genuinely what is meant.
 */
export function formatBirthday(m: {
  birthDay: number | null
  birthMonth: number | null
  birthYear: number | null
}): string | null {
  if (m.birthDay === null || m.birthMonth === null) return null
  const base = `${m.birthDay} ${MONTH_NAMES[m.birthMonth]}`
  return m.birthYear === null ? base : `${base} ${m.birthYear}`
}
