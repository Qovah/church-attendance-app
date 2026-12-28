/**
 * Duplicate scoring, shared by the importer and by live registration.
 *
 * Client-safe in the sense of CLAUDE.md §1: this module imports nothing from
 * `src/db` or `src/lib/server`, so a component, a script and a server function
 * can all use it. `src/lib/server/member-import.ts` imports *this*; never the
 * reverse.
 *
 * Two scorers live here and they are deliberately not the same function.
 *
 *  - `scoreMemberPair` is the importer's, unchanged: it compares two records
 *    that both exist, and what it returns is written to `merge_candidates` for
 *    a human to adjudicate later.
 *  - `scoreRegistrationMatch` is the registration form's: it compares a
 *    half-typed name against the roster, in front of somebody who can still
 *    walk away from creating the duplicate. It is more willing to speak up,
 *    because the cost of being wrong is a line of text somebody ignores,
 *    rather than a row in a review queue somebody has to decide.
 *
 * Keeping them separate is the point. Loosening the importer to match the form
 * would re-raise hundreds of settled pairs the next time a sheet is imported.
 */
import { nameKeySimilarity, nameMatchKey, nameSimilarity } from '@/lib/names'

/** The shape duplicate scoring needs. Both new and existing members fit it. */
export type MatchCandidate = {
  id: string
  displayName: string
  phoneE164: string | null
  gender: string | null
  birthMonth: number | null
  residentialAddress: string | null
}

export type MatchScore = { score: number; reasons: string[] }

/**
 * Score a pair, and say why.
 *
 * Positive evidence adds, contradictions subtract hard: a different gender or
 * a different birth month is the strongest signal available that two similar
 * names are two different people, and this roster has many shared names.
 */
export function scoreMemberPair(a: MatchCandidate, b: MatchCandidate): MatchScore {
  let score = 0
  const reasons: string[] = []

  if (a.phoneE164 && a.phoneE164 === b.phoneE164) {
    score += 0.45
    reasons.push('same phone number')
  }

  const keyA = nameMatchKey(a.displayName)
  const keyB = nameMatchKey(b.displayName)
  if (keyA && keyA === keyB) {
    score += 0.4
    reasons.push(
      a.displayName.toLowerCase() === b.displayName.toLowerCase()
        ? 'identical name'
        : 'same name parts in a different order',
    )
  } else {
    const similarity = nameSimilarity(a.displayName, b.displayName)
    if (similarity > 0.86) {
      score += 0.25 + (0.1 * (similarity - 0.86)) / 0.14
      reasons.push(`names ${(similarity * 100).toFixed(0)}% similar`)
    }
  }

  if (a.gender && b.gender) {
    if (a.gender === b.gender) {
      score += 0.05
    } else {
      score -= 0.35
      reasons.push('DIFFERENT gender')
    }
  }

  if (a.birthMonth && b.birthMonth) {
    if (a.birthMonth === b.birthMonth) {
      score += 0.12
      reasons.push('same birth month')
    } else {
      score -= 0.3
      reasons.push('DIFFERENT birth month')
    }
  }

  if (
    a.residentialAddress &&
    b.residentialAddress &&
    a.residentialAddress.trim().toLowerCase() === b.residentialAddress.trim().toLowerCase()
  ) {
    score += 0.08
    reasons.push('same address')
  }

  return { score: Math.max(0, Math.min(1, score)), reasons }
}

/* ------------------------------------------------------------------ */
/* Candidate generation: blocking and the queueing rule                */
/* ------------------------------------------------------------------ */

/**
 * The general bar for putting a pair in the review queue.
 *
 * Unchanged at 0.45, because it is well calibrated for the evidence it was
 * designed around — a shared phone number plus something else. What changed is
 * that it is no longer the ONLY way in; see `evaluateMemberPair`.
 */
export const QUEUE_SCORE_THRESHOLD = 0.45

/**
 * How alike two names must be for the name alone to earn a review.
 *
 * Measured against the live roster rather than guessed, by sweeping the cutoff
 * and reading what each value admits:
 *
 *   0.86 — "Edmund Koranteng" / "Edmond Korateng" (0.88) and "Samuel Alhassan"
 *          / "Sammed Alhassan" (0.87). Both real, both one person.
 *   0.82 — admits nothing further on the live roster, so it is free, and it
 *          reaches a shape 0.86 misses: a transposition costs two edits, so
 *          "Akosua" / "Akousa" scores 0.85 and would otherwise be dropped.
 *   0.78 — noise arrives: "Joshua Lamptey" / "Joseph Lamptey" (0.79),
 *          "Regina Nkansah" / "Regina Mensah" (0.79), "Richmond Larmie" /
 *          "Richard Larmie" (0.80). Siblings and namesakes, which this roster
 *          is full of.
 *
 * 0.82 therefore sits in real space between the worst true pair and the best
 * false one, rather than on top of either.
 */
export const NAME_EVIDENCE_SIMILARITY = 0.82

/** Why a pair is worth a human's attention, if it is. */
export type NameEvidence = 'identical' | 'reordered' | 'similar' | null

export type PairVerdict = MatchScore & {
  nameEvidence: NameEvidence
  /** A positive signal that the two are DIFFERENT people. */
  contradicted: boolean
  /** Whether this pair belongs in the review queue. */
  queue: boolean
}

/**
 * Score a pair and decide whether it is worth reviewing.
 *
 * The queueing rule is deliberately two-pronged, because the old single
 * threshold had a blind spot that exactly matches what people reported: a pair
 * whose names are plainly the same name misspelled scores about 0.42 on its
 * own — a near-miss name is worth 0.25–0.35 and nothing else corroborates it —
 * and so fell under the 0.45 bar and was never queued at all. Two such pairs
 * are sitting in the live roster today.
 *
 * So a strong NAME match now earns a review by itself, provided nothing
 * contradicts it. The contradiction guard is what keeps that from flooding the
 * queue: a different gender or a different birth month is the strongest
 * evidence available that two similar names are two different people, and
 * families here share both a surname and a handset.
 */
export function evaluateMemberPair(a: MatchCandidate, b: MatchCandidate): PairVerdict {
  const { score, reasons } = scoreMemberPair(a, b)
  const contradicted = reasons.some((r) => r.startsWith('DIFFERENT'))

  const keyA = nameMatchKey(a.displayName)
  const keyB = nameMatchKey(b.displayName)

  let nameEvidence: NameEvidence = null
  if (keyA && keyA === keyB) {
    nameEvidence =
      a.displayName.trim().toLowerCase() === b.displayName.trim().toLowerCase()
        ? 'identical'
        : 'reordered'
  } else if (nameSimilarity(a.displayName, b.displayName) >= NAME_EVIDENCE_SIMILARITY) {
    nameEvidence = 'similar'
  }

  const queue = score >= QUEUE_SCORE_THRESHOLD || (nameEvidence !== null && !contradicted)

  return { score, reasons, nameEvidence, contradicted, queue }
}

/**
 * The keys under which a member is bucketed for comparison.
 *
 * Nobody can compare a thousand people to a thousand people and stay fast, so
 * pairs are only scored when two records share a key. Four kinds, and each
 * earns its place by catching a shape the others miss:
 *
 *  - `k:` the whole order-insensitive name key — the exact and reordered cases.
 *  - `b:` the first four letters of a token. Coarse, kept from the original
 *    implementation because it catches names that diverge late ("Koranteng" /
 *    "Korantemaa") which the finer keys below do not.
 *  - `s:` a token's letters sorted — transpositions ("Akosua" / "Akousa").
 *  - `d:` a token with one letter removed, for every position. Two tokens one
 *    typo apart (inserted, dropped or changed letter) always share one of
 *    these, which is the case the prefix block misses when the typo lands in
 *    the first four letters ("Edmund" / "Edmond").
 *
 * Callers must de-duplicate a bucket by member id. A token with a doubled
 * letter yields the same deletion twice ("addy" -> "ddy", "ady", "ady", "add"),
 * and a bucket holding one member twice pairs them with themselves — which
 * scores a perfect 1.00 and looks like a certain duplicate.
 */
export function blockKeys(name: string, phoneE164: string | null): string[] {
  const keys = new Set<string>()
  if (phoneE164) keys.add(`p:${phoneE164}`)

  const key = nameMatchKey(name)
  if (!key) return [...keys]
  keys.add(`k:${key}`)

  for (const token of key.split(' ')) {
    if (token.length < 4) continue
    keys.add(`b:${token.slice(0, 4)}`)
    keys.add(`t:${token}`)
    keys.add(`s:${[...token].toSorted().join('')}`)
    for (let i = 0; i < token.length; i++) {
      keys.add(`d:${token.slice(0, i)}${token.slice(i + 1)}`)
    }
  }
  return [...keys]
}

/**
 * The most people allowed in one bucket before it is skipped.
 *
 * A bucket of 200 is 19,900 pairs and is never a useful signal — it means the
 * key is something like the first four letters of a very common name.
 */
const MAX_BUCKET = 60

/**
 * Every pair worth reviewing among `all`, scored.
 *
 * `onlyInvolving`, when given, restricts the output to pairs with at least one
 * member in that set — which is how an import or a single registration checks
 * its new rows against the whole roster without re-raising pairs between two
 * old records that somebody already decided about years ago.
 */
export function findDuplicatePairs(
  all: MatchCandidate[],
  onlyInvolving?: ReadonlySet<string>,
): { a: MatchCandidate; b: MatchCandidate; verdict: PairVerdict }[] {
  const buckets = new Map<string, MatchCandidate[]>()
  for (const row of all) {
    for (const key of blockKeys(row.displayName, row.phoneE164)) {
      const list = buckets.get(key)
      if (!list) buckets.set(key, [row])
      /* De-duplicated by id — see the warning on `blockKeys`. */
      else if (!list.some((x) => x.id === row.id)) list.push(row)
    }
  }

  const seen = new Set<string>()
  const out: { a: MatchCandidate; b: MatchCandidate; verdict: PairVerdict }[] = []

  for (const list of buckets.values()) {
    if (list.length < 2 || list.length > MAX_BUCKET) continue
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const first = list[i] as MatchCandidate
        const second = list[j] as MatchCandidate
        /* Belt and braces: never compare a record with itself. */
        if (first.id === second.id) continue
        if (onlyInvolving && !onlyInvolving.has(first.id) && !onlyInvolving.has(second.id)) {
          continue
        }
        const [a, b] = first.id < second.id ? [first, second] : [second, first]
        const pairKey = `${a.id}:${b.id}`
        if (seen.has(pairKey)) continue
        seen.add(pairKey)

        const verdict = evaluateMemberPair(a, b)
        if (verdict.queue) out.push({ a, b, verdict })
      }
    }
  }

  return out.toSorted((x, y) => y.verdict.score - x.verdict.score)
}

/* ------------------------------------------------------------------ */
/* Live registration matching                                          */
/* ------------------------------------------------------------------ */

type Registration = Pick<MatchCandidate, 'displayName' | 'phoneE164' | 'gender'>

/** Prepare each roster entry and each incoming row once per batch. */
export function prepareRegistration({ displayName, phoneE164, gender }: Registration) {
  const key = nameMatchKey(displayName)
  return { displayName, phoneE164, gender, key, tokens: key ? key.split(' ') : [] }
}

/**
 * Is one name's token set wholly inside the other's?
 *
 * This is the case the importer's Levenshtein misses badly and the one the
 * registration desk hits daily: the same person written down with and without
 * a middle name. "Joseph Goodman" against "Joseph Nana Asarboakye Goodman"
 * scores 0.56 on edit distance — nowhere near the 0.86 cutoff — while being an
 * obvious thing to ask about before creating a second record.
 *
 * Both sides must have at least two tokens. Without that, every "Kojo" on the
 * roster would be a match for every "Kojo <anything>", which on a roster full
 * of Akan day-names means the warning fires constantly and stops being read.
 */
function isSubsetName(ta: string[], tb: string[]): boolean {
  if (ta.length < 2 || tb.length < 2) return false
  const [shorter, longer] = ta.length <= tb.length ? [ta, tb] : [tb, ta]
  if (shorter.length === longer.length) return false
  return shorter.every((t) => longer.includes(t))
}

/**
 * The score at or above which a possible match is worth putting on screen.
 *
 * Calibrated against what the branches below can produce on their own, since
 * at registration time the typed record usually has nothing but a name:
 * a shared phone number alone (0.45), the same name parts in any order (0.4),
 * a near-miss spelling (0.25+) and a contained name (0.3) each clear it by
 * themselves. Two weak signals together are still worth a glance; a single
 * shared first name is not, and does not reach it.
 */
export const SUGGEST_MATCH_THRESHOLD = 0.25

/**
 * Compare what is being typed into the registration form against one existing
 * member.
 *
 * `typed` carries whatever the form has so far, which is routinely just a
 * name. Unlike the importer's scorer this one does not subtract for a
 * contradiction, because at this point the contradicting fields are usually
 * simply not filled in yet, and "no gender recorded" is not evidence of
 * anything. It still *reports* a contradiction in `reasons`, so a registrar
 * reading the suggestion can dismiss it on sight.
 */
export function scoreRegistrationMatch(typed: Registration, existing: MatchCandidate): MatchScore {
  return scorePreparedRegistrationMatch(prepareRegistration(typed), prepareRegistration(existing))
}

export function scorePreparedRegistrationMatch(
  typed: ReturnType<typeof prepareRegistration>,
  existing: ReturnType<typeof prepareRegistration>,
): MatchScore {
  let score = 0
  const reasons: string[] = []

  if (typed.phoneE164 && typed.phoneE164 === existing.phoneE164) {
    score += 0.45
    reasons.push('same phone number')
  }

  if (typed.key && typed.key === existing.key) {
    score += 0.4
    reasons.push(
      typed.displayName.trim().toLowerCase() === existing.displayName.trim().toLowerCase()
        ? 'same name'
        : 'same names, different order',
    )
  } else if (isSubsetName(typed.tokens, existing.tokens)) {
    /*
     * Deliberately below an exact key match: a contained name is a weaker
     * signal than the same tokens reordered, and it should sort below it.
     */
    score += 0.3
    reasons.push('one name is part of the other')
  } else {
    const cutoff = 0.86
    const similarity = nameKeySimilarity(typed.key, existing.key, cutoff)
    if (similarity > cutoff) {
      score += 0.25 + (0.1 * (similarity - 0.86)) / 0.14
      reasons.push(`names ${(similarity * 100).toFixed(0)}% alike`)
    }
  }

  /*
   * A matching gender is weak corroboration and never a match on its own;
   * a differing one is said out loud but does not veto, because the registrar
   * is looking right at both records and is better placed to judge than this.
   */
  if (typed.gender && existing.gender) {
    if (typed.gender === existing.gender) score += 0.05
    else reasons.push('different gender')
  }

  return { score: Math.max(0, Math.min(1, score)), reasons }
}
