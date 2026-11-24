/**
 * Ghana cedis, stored as integer pesewas.
 *
 * Client-safe on purpose: both the cell-meeting screens and the server
 * functions that validate input need these, and a plain export beside the
 * server functions would stop Start stubbing that module and ship the database
 * schema to the browser (CLAUDE.md §1).
 *
 * **Everything is an integer number of pesewas.** Money is never a float
 * anywhere in this app: an offering is summed across a year of meetings and
 * then somebody is asked to account for the total, and `0.1 + 0.2` is the
 * wrong answer to give them. 100 pesewas = GH₵1.
 */

/** `1250` → `"12.50"`. No currency symbol, so a form field can use it. */
export function pesewasToCedisInput(pesewas: number | null | undefined): string {
  if (pesewas === null || pesewas === undefined) return ''
  const whole = Math.trunc(pesewas / 100)
  const part = Math.abs(pesewas % 100)
  return `${whole}.${String(part).padStart(2, '0')}`
}

/** `1250` → `"GH₵ 12.50"`, for display. */
export function formatCedis(pesewas: number | null | undefined): string {
  if (pesewas === null || pesewas === undefined) return '—'
  const cedis = pesewas / 100
  return `GH₵ ${cedis.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

/**
 * `"12.50"` → `1250`. Returns null for blank, and `NaN` for anything that is
 * not a number, so a caller can tell "left empty" from "typed nonsense" —
 * those mean different things for an offering: not recorded, versus a mistake
 * that must not be stored as zero.
 */
export function cedisInputToPesewas(input: string): number | null {
  const trimmed = input.trim()
  if (trimmed === '') return null
  /* Commas are how people type thousands here; strip them before parsing. */
  const cleaned = trimmed.replaceAll(',', '')
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return Number.NaN
  /*
   * Rounded after multiplying, not parsed as a float and truncated: `19.99`
   * is 1998.9999999999998 in binary floating point, and `Math.trunc` of that
   * loses a pesewa on exactly the kind of value a real offering has.
   */
  return Math.round(Number(cleaned) * 100)
}
