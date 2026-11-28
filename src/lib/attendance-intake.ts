import { scoreRegistrationMatch, SUGGEST_MATCH_THRESHOLD } from '@/lib/duplicate-match'
import { nameMatchKey } from '@/lib/names'

export type AttendanceCandidate = {
  id: string
  displayName: string
  membershipStage: string
  cellName: string | null
  present: boolean
}
export type AttendanceNameMatch = {
  kind: 'clear' | 'ambiguous' | 'unmatched' | 'already_present' | 'repeated'
  candidates: (AttendanceCandidate & { reasons: string[]; score: number })[]
}

/** Scores rank suggestions; they are not calibrated probabilities of identity. */
export function analyseAttendanceNames(
  names: string[],
  roster: AttendanceCandidate[],
  sourceNeedsReview: readonly boolean[] = [],
): AttendanceNameMatch[] {
  const rows = names.map((displayName, index): AttendanceNameMatch => {
    const candidates = roster
      .map((candidate) => {
        const match = scoreRegistrationMatch(
          { displayName, phoneE164: null, gender: null },
          {
            ...candidate,
            phoneE164: null,
            gender: null,
            birthMonth: null,
            residentialAddress: null,
          },
        )
        return { ...candidate, ...match }
      })
      .filter((candidate) => candidate.score >= SUGGEST_MATCH_THRESHOLD)
      .toSorted((a, b) => b.score - a.score || a.displayName.localeCompare(b.displayName))
    const best = candidates[0]
    const exact = candidates.filter(
      (candidate) => nameMatchKey(candidate.displayName) === nameMatchKey(displayName),
    )
    // Only a unique full-name match is preselected. Fuzzy and partial names need a decision.
    const kind = !best
      ? 'unmatched'
      : exact.length === 1 && candidates.length === 1 && !sourceNeedsReview[index]
        ? best.present
          ? 'already_present'
          : 'clear'
        : 'ambiguous'
    return { kind, candidates: candidates.slice(0, 8) }
  })
  const keys = names.map(nameMatchKey)
  return rows.map((row, index) => {
    const best = row.candidates[0]
    const repeated = rows.some(
      (other, otherIndex) =>
        otherIndex !== index &&
        ((keys[index] !== '' && keys[index] === keys[otherIndex]) ||
          (best && other.candidates[0]?.id === best.id)),
    )
    return repeated ? { ...row, kind: 'repeated' } : row
  })
}
