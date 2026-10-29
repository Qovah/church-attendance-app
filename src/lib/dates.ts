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
 * `members.birthMonth` is a 1-based integer (the Google Form only ever asked
 * for a month), so the leading blank lets `MONTH_NAMES[m]` be written without
 * an off-by-one adjustment at every call site.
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
