/**
 * Ranked member search, shared by every surface that searches people.
 *
 * Client-safe in the sense of CLAUDE.md §1: this module imports nothing from
 * `src/db` or `src/lib/server`, so a component and a server function can both
 * use it. `src/lib/server/segments.ts` imports *this*; never the reverse.
 *
 * The division of labour, which is the whole design (ARCHITECTURE.md §13.11):
 * **Postgres does recall, this file does ranking.** The server search pulls a
 * wide candidate set off a trigram index and then ranks it here, with the same
 * code the in-memory surfaces use. Writing ranking twice — once in SQL, once in
 * JS — is how the four implementations drifted apart in the first place.
 *
 * Why ranking matters at all: the old server search ordered alphabetically and
 * cut at 20, so "ama" returned the first twenty Amas in the alphabet rather
 * than the twenty best matches. On a roster full of Akan day-names the person
 * you wanted was routinely absent, and the screen read as "no such member".
 */

/** The fields of a row that are searchable, however the caller stores them. */
export type SearchFields = {
  /** The member's display name. Weighted highest. */
  name: string
  /** Their cell, so "ama dansoman" disambiguates two Amas. */
  cellName?: string | null
  /** Anything else worth matching loosely — a membership stage label. */
  extra?: string | null
  /**
   * The number as it is *shown to this viewer*, not the raw column.
   *
   * This must be the already-redacted value (null when the viewer lacks
   * `members.read.phone`). Matching on a number the viewer cannot see would
   * make search an oracle: type a full number, see whose row lights up, and
   * learn a phone number you are not entitled to without it ever being
   * rendered. Passing the redacted field means the capability check that
   * happened in the server function keeps holding here.
   */
  phoneDisplay?: string | null
}

/**
 * Match tiers. A query token scores the best tier it achieves, and the row
 * scores the sum across tokens — so matching two tokens well beats matching
 * one perfectly.
 */
const TIER_EXACT = 100
const TIER_PREFIX = 80
const TIER_PHONE = 60
const TIER_INFIX = 50
const TIER_FUZZY = 30

/** Matching the first name token: people type the name they know first. */
const FIRST_TOKEN_BONUS = 15

/** Fields are worth different amounts; a name hit beats a cell hit. */
const WEIGHT_NAME = 1
const WEIGHT_CELL = 0.5
const WEIGHT_EXTRA = 0.3

/**
 * `pg_trgm`'s own default (`pg_trgm.similarity_threshold`), so that this
 * constant and the `%` operator in the recall query mean the same thing.
 */
export const TRIGRAM_THRESHOLD = 0.3

/**
 * Below four characters, fuzzy matching is worse than nothing.
 *
 * "ama" is within one edit of Abba, Amma, Anna and Ama itself, so a fuzzy pass
 * on short tokens floods the result set on exactly the queries that are
 * already the most ambiguous. Short queries get exact/prefix/infix only.
 */
const FUZZY_MIN_LENGTH = 4

/** A phone fragment shorter than this matches far too much to be useful. */
const PHONE_MIN_DIGITS = 3

/**
 * Fold a string to something comparable: no case, no accents, no punctuation.
 *
 * NFD splits an accented character into base + combining mark, which the range
 * below then strips, so "Yaa Asantewaá" and "Yaa Asantewaa" compare equal.
 * Accent folding lives here rather than in SQL because `unaccent()` is STABLE,
 * not IMMUTABLE, and so cannot be used in an index expression without a custom
 * wrapper — see ARCHITECTURE.md §13.11.
 */
export function normalizeText(input: string): string {
  return input
    .normalize('NFD')
    .replaceAll(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]/gu, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

/** Normalised whitespace-separated tokens. */
export function tokenize(input: string): string[] {
  const normalized = normalizeText(input)
  return normalized === '' ? [] : normalized.split(' ')
}

/**
 * Trigrams the way `pg_trgm` makes them: each word padded with two leading
 * spaces and one trailing space, then every 3-character window.
 *
 * `show_trgm('mensah')` is `{"  m"," me",men,ens,nsa,sah,"ah "}` and this
 * reproduces it exactly. The padding is not cosmetic — it is what makes the
 * start of a word count for more than its middle, and matching Postgres here
 * is what lets one threshold constant govern both halves of the search.
 */
export function trigrams(input: string): Set<string> {
  const out = new Set<string>()
  for (const word of tokenize(input)) {
    const padded = `  ${word} `
    for (let i = 0; i + 3 <= padded.length; i += 1) out.add(padded.slice(i, i + 3))
  }
  return out
}

/**
 * Jaccard similarity over trigram sets — `similarity()` from `pg_trgm`,
 * which is `|shared| / |union|`.
 */
export function trigramSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const t of a) if (b.has(t)) shared += 1
  if (shared === 0) return 0
  return shared / (a.size + b.size - shared)
}

/** A row with its searchable text pre-chewed, so keystrokes stay cheap. */
type IndexedRow<T> = {
  row: T
  nameTokens: string[]
  /** Lazily filled, per name token, only if a fuzzy pass actually runs. */
  nameTrigrams: Set<string>[] | null
  cellTokens: string[]
  extraTokens: string[]
  phoneDigits: string
  /** For the tiebreak: shorter, then alphabetical. */
  sortName: string
}

const digitsOnly = (s: string) => s.replaceAll(/\D/g, '')

function indexRow<T>(row: T, fields: SearchFields): IndexedRow<T> {
  return {
    row,
    nameTokens: tokenize(fields.name),
    nameTrigrams: null,
    cellTokens: fields.cellName ? tokenize(fields.cellName) : [],
    extraTokens: fields.extra ? tokenize(fields.extra) : [],
    phoneDigits: digitsOnly(fields.phoneDisplay ?? ''),
    sortName: normalizeText(fields.name),
  }
}

/**
 * Best score for one query token against one field's tokens, or 0 for no match.
 *
 * `fuzzy` is off on the first pass; see `search` for why.
 */
function scoreToken(
  token: string,
  fieldTokens: string[],
  fieldTrigrams: Set<string>[] | null,
  weight: number,
  fuzzy: boolean,
): number {
  let best = 0
  for (const [i, candidate] of fieldTokens.entries()) {
    let tier = 0
    if (candidate === token) tier = TIER_EXACT
    else if (candidate.startsWith(token)) tier = TIER_PREFIX
    else if (candidate.includes(token)) tier = TIER_INFIX
    else if (fuzzy && fieldTrigrams && token.length >= FUZZY_MIN_LENGTH) {
      const sim = trigramSimilarity(trigrams(token), fieldTrigrams[i] ?? new Set())
      /* Scaled by similarity so a near-miss still sorts under a better one. */
      if (sim >= TRIGRAM_THRESHOLD) tier = TIER_FUZZY + sim * 10
    }
    if (tier === 0) continue
    /* The first name token is the one people type first. */
    const bonus = weight === WEIGHT_NAME && i === 0 ? FIRST_TOKEN_BONUS : 0
    best = Math.max(best, (tier + bonus) * weight)
  }
  return best
}

/**
 * Score one row against all query tokens, or null if any token matches nothing.
 *
 * Every token must match somewhere — that AND is the fix for the bug that
 * started this. A single substring match cannot find `Ama Kwesi Mensah` from
 * "ama mensah", because the middle name sits between the two words the user
 * typed; the roster is full of those, plus titles (`Ps Daniel Kwesi Konde
 * Zah`) and reversed name order (`Yeboah Solomon`). Matching token-wise makes
 * word order and anything between the words irrelevant.
 */
function scoreRow<T>(entry: IndexedRow<T>, tokens: string[], fuzzy: boolean): number | null {
  if (fuzzy && entry.nameTrigrams === null) {
    entry.nameTrigrams = entry.nameTokens.map((t) => trigrams(t))
  }
  let total = 0
  for (const token of tokens) {
    let best = scoreToken(token, entry.nameTokens, entry.nameTrigrams, WEIGHT_NAME, fuzzy)
    /* Cell and stage are exact/prefix/infix only; fuzzy there is all noise. */
    best = Math.max(best, scoreToken(token, entry.cellTokens, null, WEIGHT_CELL, false))
    best = Math.max(best, scoreToken(token, entry.extraTokens, null, WEIGHT_EXTRA, false))

    const tokenDigits = digitsOnly(token)
    if (
      tokenDigits.length >= PHONE_MIN_DIGITS &&
      entry.phoneDigits !== '' &&
      entry.phoneDigits.includes(tokenDigits)
    ) {
      best = Math.max(best, TIER_PHONE)
    }

    if (best === 0) return null
    total += best
  }
  return total
}

function collect<T>(
  entries: IndexedRow<T>[],
  tokens: string[],
  fuzzy: boolean,
): { row: T; score: number; sortName: string }[] {
  const hits: { row: T; score: number; sortName: string }[] = []
  for (const entry of entries) {
    const score = scoreRow(entry, tokens, fuzzy)
    if (score !== null) hits.push({ row: entry.row, score, sortName: entry.sortName })
  }
  return hits
}

export type Searcher<T> = (query: string, limit?: number) => T[]

/**
 * Build a reusable searcher over a fixed set of rows.
 *
 * The rows are tokenised **once**, here, rather than on every keystroke — the
 * attendance screen holds ~1,000 of them and runs on whatever Android phone a
 * cell leader owns. Hold the result in a `useMemo` keyed on the row data and
 * typing stays responsive.
 *
 * At this roster's size (~1,000) a linear scan per keystroke is genuinely the
 * right answer for the in-memory surfaces: no round-trip, no debounce, no
 * stale-response races, and it keeps working on a bad connection in the middle
 * of a service.
 */
export function createSearcher<T>(rows: T[], toFields: (row: T) => SearchFields): Searcher<T> {
  const entries = rows.map((row) => indexRow(row, toFields(row)))

  return (query: string, limit?: number): T[] => {
    const tokens = tokenize(query)
    if (tokens.length === 0) return limit === undefined ? rows : rows.slice(0, limit)

    /*
     * Exact/prefix/infix first, and a fuzzy pass only if that found *nothing*.
     *
     * Two reasons for "nothing" rather than "not enough". It keeps the cost
     * where it belongs: a correctly spelled query — the overwhelming majority
     * — never computes a trigram, so typing stays cheap on a cheap handset.
     * And it keeps the results honest. If a query matched five people exactly,
     * those five are the answer; padding the list with approximate matches
     * would mean a correct search quietly returning near-misses it had no need
     * to guess at.
     */
    let hits = collect(entries, tokens, false)
    if (hits.length === 0) hits = collect(entries, tokens, true)

    hits.sort(
      (a, b) =>
        b.score - a.score ||
        a.sortName.length - b.sortName.length ||
        a.sortName.localeCompare(b.sortName),
    )

    return (limit === undefined ? hits : hits.slice(0, limit)).map((h) => h.row)
  }
}

/**
 * One-shot ranking for a set of rows that is already small — the candidate
 * list a server-side recall query just returned.
 *
 * Same scorer, so a name ranks identically whether it was found in the browser
 * or in Postgres.
 */
export function rankBySearch<T>(
  rows: T[],
  toFields: (row: T) => SearchFields,
  query: string,
  limit?: number,
): T[] {
  return createSearcher(rows, toFields)(query, limit)
}
