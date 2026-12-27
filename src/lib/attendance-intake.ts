import {
  prepareRegistration,
  scorePreparedRegistrationMatch,
  SUGGEST_MATCH_THRESHOLD,
} from '@/lib/duplicate-match'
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

function prepare(displayName: string) {
  return prepareRegistration({ displayName, phoneE164: null, gender: null })
}

/** Scores rank suggestions; they are not calibrated probabilities of identity. */
export function analyseAttendanceNames(
  names: string[],
  roster: AttendanceCandidate[],
  sourceNeedsReview: readonly boolean[] = [],
): AttendanceNameMatch[] {
  const members = roster.map((candidate) => ({
    candidate,
    prepared: prepare(candidate.displayName),
  }))
  const inputs = names.map(prepare)
  const rows = inputs.map((typed, index): AttendanceNameMatch => {
    const candidates: AttendanceNameMatch['candidates'] = []
    for (const { candidate, prepared } of members) {
      const match = scorePreparedRegistrationMatch(typed, prepared)
      if (match.score >= SUGGEST_MATCH_THRESHOLD) candidates.push({ ...candidate, ...match })
    }
    candidates.sort((a, b) => b.score - a.score || a.displayName.localeCompare(b.displayName))
    const best = candidates[0]
    // Only a unique full-name match is preselected. Fuzzy and partial names need a decision.
    const kind = !best
      ? 'unmatched'
      : candidates.length === 1 &&
          nameMatchKey(best.displayName) === typed.key &&
          !sourceNeedsReview[index]
        ? best.present
          ? 'already_present'
          : 'clear'
        : 'ambiguous'
    return { kind, candidates: candidates.slice(0, 8) }
  })
  const keys = inputs.map((typed) => typed.key)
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
