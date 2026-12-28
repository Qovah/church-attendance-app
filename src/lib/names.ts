/**
 * Name parsing and match-normalisation.
 *
 * Needed because the source data has a single `Full Name` column but
 * SimplySend's templates substitute `{firstname}` / `{lastname}`.
 *
 * This is best-effort and deliberately conservative. Ghanaian naming order is
 * not reliably given-then-family, and the real data contains the same person
 * entered both ways ("Yeboah Solomon" and "Solomon Yeboah"), plus honorifics
 * baked into the name field ("Ps Daniel Kwesi Konde Zah", "Mr. Michael
 * Williams"). So:
 *
 *   - `displayName` is never modified; it stays exactly as collected.
 *   - the parsed split is a suggestion, flagged `ambiguous` when we can't be
 *     confident, and is meant to be reviewed by a human who knows the person.
 */

const TITLES = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'mister',
  'dr',
  'doc',
  'prof',
  'ps',
  'pst',
  'pastor',
  'rev',
  'reverend',
  'bishop',
  'apostle',
  'prophet',
  'prophetess',
  'evang',
  'evangelist',
  'elder',
  'deacon',
  'deaconess',
  'bro',
  'brother',
  'sis',
  'sister',
  'mad',
  'madam',
  'hon',
  'eld',
])

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv'])

export type ParsedName = {
  /** Verbatim input, trimmed only. */
  displayName: string
  givenName: string | null
  familyName: string | null
  /** Honorifics found and removed, in the order they appeared. */
  titles: string[]
  /**
   * True when the split is a guess worth human review — a single token, or
   * more than three name parts where the family name is genuinely unclear.
   */
  ambiguous: boolean
}

/**
 * A run of initials, with or without dots: "E.A.T", "K.K.", "JB".
 * Kept uppercase rather than title-cased, so "E.A.T Sackey" does not become
 * the unfortunate "Eat Sackey".
 */
const INITIALS = /^(?:[A-Za-z]\.){2,}[A-Za-z]?\.?$|^[A-Za-z]\.[A-Za-z]?\.?$/

function isInitials(token: string): boolean {
  return INITIALS.test(token)
}

/** Normalise an initials run to a consistent dotted uppercase form. */
function formatInitials(token: string): string {
  const letters = token.replace(/[^A-Za-z]/g, '').toLocaleUpperCase()
  return [...letters].map((l) => `${l}.`).join('')
}

function tidy(token: string): string {
  // Dots are meaningful inside initials, so only strip them elsewhere.
  if (isInitials(token)) return token.trim()
  return token.replace(/[.,]/g, '').trim()
}

/** Title Case, preserving internal hyphens and apostrophes (Mac-Yalley, N'Guessan). */
export function toTitleCase(value: string): string {
  if (isInitials(value)) return formatInitials(value)
  return value
    .toLocaleLowerCase()
    .replace(/(^|[\s\-'’])([a-z])/g, (_m, sep: string, ch: string) => sep + ch.toLocaleUpperCase())
}

export function parseFullName(raw: string | null | undefined): ParsedName {
  const displayName = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!displayName) {
    return { displayName: '', givenName: null, familyName: null, titles: [], ambiguous: true }
  }

  const titles: string[] = []
  let tokens = displayName.split(' ').map(tidy).filter(Boolean)

  // Strip leading honorifics, which may stack ("Ps Daniel", "Rev Dr Kwame").
  while (tokens.length > 1) {
    const first = tokens[0]
    if (first && TITLES.has(first.toLocaleLowerCase())) {
      titles.push(first)
      tokens = tokens.slice(1)
    } else break
  }

  // Set aside generational suffixes so they don't become the family name.
  let suffix: string | null = null
  const last = tokens.at(-1)
  if (tokens.length > 1 && last && SUFFIXES.has(last.toLocaleLowerCase())) {
    suffix = last
    tokens = tokens.slice(0, -1)
  }

  if (tokens.length === 0) {
    return { displayName, givenName: null, familyName: null, titles, ambiguous: true }
  }

  if (tokens.length === 1) {
    // A mononym, or a record where only one name was ever collected.
    return {
      displayName,
      givenName: toTitleCase(tokens[0] as string),
      familyName: null,
      titles,
      ambiguous: true,
    }
  }

  const givenName = toTitleCase(tokens[0] as string)
  const familyRaw = suffix ? `${tokens.at(-1)} ${suffix}` : (tokens.at(-1) as string)

  return {
    displayName,
    givenName,
    familyName: toTitleCase(familyRaw),
    titles,
    // Three or more name parts: which one is the surname is a real judgement call.
    ambiguous: tokens.length > 2,
  }
}

/**
 * A canonical, order-insensitive key for duplicate detection.
 *
 * Sorting the tokens is the whole point: it makes "Yeboah Solomon" and
 * "Solomon Yeboah" collide, which exact string matching never would. Those
 * reversed pairs are a real and common shape in this dataset.
 */
export function nameMatchKey(raw: string | null | undefined): string {
  const parsed = parseFullName(raw)
  const tokens = parsed.displayName
    .toLocaleLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/['-]/g, ''))
    .filter((t) => t.length > 1 && !TITLES.has(t) && !SUFFIXES.has(t))

  return [...new Set(tokens)].toSorted().join(' ')
}

/** Levenshtein similarity on the sorted key, 0..1. */
export function nameSimilarity(a: string, b: string): number {
  return nameKeySimilarity(nameMatchKey(a), nameMatchKey(b))
}

/** Compare precomputed keys. Scores at or below the cutoff may return zero. */
export function nameKeySimilarity(x: string, y: string, cutoff = 0): number {
  if (!x || !y) return 0
  if (x === y) return 1

  const longer = x.length >= y.length ? x : y
  const shorter = x.length >= y.length ? y : x
  // Even a perfect match of the shorter key needs this many insertions.
  if (1 - (longer.length - shorter.length) / longer.length <= cutoff) return 0

  // Levenshtein distance, single-row DP.
  const row = Array.from({ length: shorter.length + 1 }, (_, i) => i)
  for (let i = 1; i <= longer.length; i++) {
    let diagonal = i - 1
    let minimum = i
    row[0] = i
    for (let j = 1; j <= shorter.length; j++) {
      const cost = longer[i - 1] === shorter[j - 1] ? 0 : 1
      const above = row[j] as number
      const distance = Math.min((row[j - 1] as number) + 1, above + 1, diagonal + cost)
      row[j] = distance
      diagonal = above
      minimum = Math.min(minimum, distance)
    }
    // No later row can have a smaller minimum edit distance.
    if (1 - minimum / longer.length <= cutoff) return 0
  }

  const distance = row[shorter.length] as number
  return 1 - distance / longer.length
}
