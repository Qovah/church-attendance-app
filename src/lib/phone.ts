/** Phone normalisation: Ghana local numbers or explicit international numbers. */
import { parsePhoneNumberFromString } from 'libphonenumber-js/max'

/**
 * Ghana mobile prefixes in active use, as the two digits after the trunk `0`.
 *
 * Verified against the real distribution in the source sheet (1,003 rows):
 *   024 185 · 054 151 · 055 143 · 053 128 · 059 91 · 020 63
 *   050 44 · 025 34 · 027 33 · 026 14 · 057 14
 *
 * MTN 024/025/053/054/055/059 · Telecel/Vodafone 020/050 ·
 * AirtelTigo 026/027/056/057.
 */
const GH_PREFIXES_CORE = new Set([
  '20',
  '24',
  '25',
  '26',
  '27',
  '50',
  '53',
  '54',
  '55',
  '56',
  '57',
  '59',
])

/**
 * Accepted but flagged `suspicious`: rare or retired mobile ranges (023 was
 * Glo Ghana, 028 Expresso), and `03x` landlines.
 *
 * A landline is a perfectly valid Ghana number but **cannot receive SMS**, so
 * those members are unreachable by campaign and need another contact route.
 *
 * Being permissive is deliberate: rejecting a real member's number is worse
 * than accepting a doubtful one. But a wrong number fails *invisibly*, because
 * SimplySend reports delivery per campaign and never per recipient — so
 * doubtful numbers must be visible somewhere rather than silently allowed.
 */
const GH_PREFIXES_EXTENDED = new Set([
  '23',
  '28',
  '29',
  '58',
  // Landlines by area: Accra 030, Takoradi 031, Kumasi 032, Koforidua 034, …
  '30',
  '31',
  '32',
  '33',
  '34',
  '35',
  '36',
  '37',
  '38',
  '39',
])

const NON_NUMERIC_PLACEHOLDERS = /^(n\/?a|none|nil|null|same|same as above|no number|unknown|-+)$/i

export type PhoneParseResult =
  | {
      ok: true
      e164: string
      national: string
      extras: string[]
      suspicious: boolean
      /** Whether this is a Ghana number, regardless of input format. */
      isGhana: boolean
    }
  | { ok: false; reason: PhoneParseFailure; extras: string[] }

export type PhoneParseFailure =
  | 'empty'
  | 'placeholder'
  | 'excel_corrupted'
  | 'too_short'
  | 'too_long'
  | 'unknown_prefix'
  | 'unknown_country'

/**
 * Split a raw cell into candidate numbers. Some cells hold two numbers
 * separated by `/` or `,` — the first is treated as primary and the rest are
 * returned as `extras` so they can be offered as an alternate contact rather
 * than silently discarded.
 */
function splitCandidates(raw: string): string[] {
  return raw
    .split(/[/,;]|\s+or\s+/i)
    .map((s) => s.trim())
    .filter(Boolean)
}

function normaliseOne(input: string): PhoneParseResult {
  const trimmed = input.trim()

  if (!trimmed) return { ok: false, reason: 'empty', extras: [] }
  if (NON_NUMERIC_PLACEHOLDERS.test(trimmed)) {
    return { ok: false, reason: 'placeholder', extras: [] }
  }

  // Excel turned a long numeric string into scientific notation. The original
  // digits are gone — flag rather than guess.
  if (/e\+/i.test(trimmed)) return { ok: false, reason: 'excel_corrupted', extras: [] }

  let digits = trimmed.replace(/\D/g, '')

  const international = trimmed.startsWith('+') || trimmed.startsWith('00')
  const internationalDigits = trimmed.startsWith('00') ? digits.slice(2) : digits
  if (international && !internationalDigits.startsWith('233')) {
    if (internationalDigits.length > 15) return { ok: false, reason: 'too_long', extras: [] }
    // Do not silently turn words, extensions, or a misplaced '+' into a number.
    if (!/^(?:\+|00)[\d\s().-]+$/.test(trimmed)) {
      return { ok: false, reason: 'unknown_country', extras: [] }
    }
    const phone = parsePhoneNumberFromString(`+${internationalDigits}`)
    if (!phone || !phone.isValid()) {
      return { ok: false, reason: 'unknown_country', extras: [] }
    }
    return {
      ok: true,
      e164: phone.number,
      national: phone.formatNational(),
      extras: [],
      suspicious: false,
      isGhana: false,
    }
  }

  // Strip the country code in any of its forms: +233…, 233…, 00233…
  if (digits.startsWith('00233')) digits = digits.slice(5)
  else if (digits.startsWith('233')) digits = digits.slice(3)
  else if (digits.startsWith('0')) digits = digits.slice(1)

  if (digits.length < 9) return { ok: false, reason: 'too_short', extras: [] }
  if (digits.length > 9) return { ok: false, reason: 'too_long', extras: [] }

  const prefix = digits.slice(0, 2)
  const isCore = GH_PREFIXES_CORE.has(prefix)

  if (!isCore && !GH_PREFIXES_EXTENDED.has(prefix)) {
    return { ok: false, reason: 'unknown_prefix', extras: [] }
  }

  return {
    ok: true,
    e164: `+233${digits}`,
    national: `0${digits}`,
    extras: [],
    suspicious: !isCore,
    isGhana: true,
  }
}

/**
 * Normalise a raw phone cell to E.164. Local numbers default to Ghana.
 *
 * Returns the first parseable number as primary; any further numbers in the
 * same cell come back in `extras`.
 */
export function parsePhone(raw: string | null | undefined): PhoneParseResult {
  if (raw == null) return { ok: false, reason: 'empty', extras: [] }

  const whole = String(raw).trim()
  if (!whole) return { ok: false, reason: 'empty', extras: [] }

  // Checked before splitting, because "N/A" would otherwise split on the slash
  // into "N" and "A" and be reported as `too_short` instead of a placeholder.
  if (NON_NUMERIC_PLACEHOLDERS.test(whole)) {
    return { ok: false, reason: 'placeholder', extras: [] }
  }

  const candidates = splitCandidates(whole)
  if (candidates.length === 0) return { ok: false, reason: 'empty', extras: [] }

  const parsed = candidates.map(normaliseOne)
  const firstOkIndex = parsed.findIndex((p) => p.ok)

  const extras = parsed
    .filter((p, i): p is Extract<PhoneParseResult, { ok: true }> => p.ok && i !== firstOkIndex)
    .map((p) => p.e164)

  if (firstOkIndex === -1) {
    const first = parsed[0]
    return {
      ok: false,
      reason: first && !first.ok ? first.reason : 'empty',
      extras: [],
    }
  }

  const primary = parsed[firstOkIndex] as Extract<PhoneParseResult, { ok: true }>
  return { ...primary, extras }
}

/** Convenience: E.164 or null. Use when the failure reason doesn't matter. */
export function toE164(raw: string | null | undefined): string | null {
  const result = parsePhone(raw)
  return result.ok ? result.e164 : null
}

/** `+233244123456` -> `024 412 3456`, for display. */
export function formatPhoneForDisplay(e164: string | null | undefined): string {
  if (!e164) return ''
  const m = /^\+233(\d{9})$/.exec(e164)
  if (!m?.[1]) return e164
  const d = m[1]
  return `0${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}`
}
