/**
 * The registration-time duplicate matcher, checked against the name shapes
 * this roster actually contains.
 *
 * Pure functions over fixtures, so it needs no database and no dev server —
 * run it with `pnpm check:duplicate-match`.
 *
 * The cases below are not invented. Reversed name order ("Yeboah Solomon" /
 * "Solomon Yeboah"), a middle name present on one record and not the other,
 * shouting capitals, honorifics baked into the name field, and two genuinely
 * different people sharing an Akan day-name are all real shapes in the source
 * data, and each one is a thing this matcher has to get right in a different
 * direction.
 */
import {
  SUGGEST_MATCH_THRESHOLD,
  type MatchCandidate,
  findDuplicatePairs,
  scoreMemberPair,
  scoreRegistrationMatch,
} from '../src/lib/duplicate-match'

let failures = 0
let checks = 0

function member(displayName: string, extra: Partial<MatchCandidate> = {}): MatchCandidate {
  return {
    id: crypto.randomUUID(),
    displayName,
    phoneE164: null,
    gender: null,
    birthMonth: null,
    residentialAddress: null,
    ...extra,
  }
}

function expect(label: string, condition: boolean, detail: string) {
  checks += 1
  if (condition) {
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.error(`  FAIL  ${label} — ${detail}`)
  }
}

/** Does the matcher offer `existing` when `typed` is being registered? */
function matches(
  typed: { displayName: string; phoneE164?: string | null; gender?: string | null },
  existing: MatchCandidate,
) {
  const result = scoreRegistrationMatch(
    {
      displayName: typed.displayName,
      phoneE164: typed.phoneE164 ?? null,
      gender: typed.gender ?? null,
    },
    existing,
  )
  return { ...result, flagged: result.score >= SUGGEST_MATCH_THRESHOLD }
}

// One edit in seven characters falls just below the fuzzy threshold.
// One edit in eight is above it, including an insertion at either end.
for (const [typed, existing, flagged] of [
  ['Abigail', 'Abigall', false],
  ['Abigail', 'Abigaill', true],
  ['Abigaill', 'Abigail', true],
  ['Abigaill', 'Abigaile', true],
] as const) {
  const result = matches({ displayName: typed }, member(existing))
  expect(`fuzzy boundary: ${typed} / ${existing}`, result.flagged === flagged, String(result.score))
}

console.log('\nNames that must be flagged as possible duplicates\n')

{
  /* The headline case from the brief: the same two names, written either way. */
  const r = matches({ displayName: 'Nana Kojo' }, member('Kojo Nana'))
  expect(
    'reversed name order — "Nana Kojo" finds "Kojo Nana"',
    r.flagged && r.reasons.includes('same names, different order'),
    `score ${r.score.toFixed(2)}, reasons [${r.reasons.join(', ')}]`,
  )
}

{
  const r = matches({ displayName: 'Yeboah Solomon' }, member('Solomon Yeboah'))
  expect('reversed name order, real pair from the import', r.flagged, `score ${r.score.toFixed(2)}`)
}

{
  /* Not a direct match: one letter out. */
  const r = matches({ displayName: 'Kwame Mensa' }, member('Kwame Mensah'))
  expect('near-miss spelling — Mensa / Mensah', r.flagged, `score ${r.score.toFixed(2)}`)
}

{
  const r = matches({ displayName: 'Abigail Tosu' }, member('ABIGAIL TOSU'))
  expect('shouting capitals are the same name', r.flagged, `score ${r.score.toFixed(2)}`)
}

{
  /* The case plain edit distance misses badly. */
  const r = matches({ displayName: 'Joseph Goodman' }, member('Joseph Nana Asarboakye Goodman'))
  expect(
    'middle names on one record only',
    r.flagged && r.reasons.includes('one name is part of the other'),
    `score ${r.score.toFixed(2)}, reasons [${r.reasons.join(', ')}]`,
  )
}

{
  const r = matches({ displayName: 'Daniel Kwesi Konde Zah' }, member('Ps Daniel Kwesi Konde Zah'))
  expect('honorific in the name field is ignored', r.flagged, `score ${r.score.toFixed(2)}`)
}

{
  /* Phone alone is enough — a shared handset is worth asking about. */
  const r = matches(
    { displayName: 'Comfort Adjei', phoneE164: '+233244123456' },
    member('Grace Owusu', { phoneE164: '+233244123456' }),
  )
  expect(
    'same phone number, different names',
    r.flagged && r.reasons.includes('same phone number'),
    `score ${r.score.toFixed(2)}, reasons [${r.reasons.join(', ')}]`,
  )
}

{
  const r = matches(
    { displayName: 'Kojo Nana', phoneE164: '+233244123456' },
    member('Nana Kojo', { phoneE164: '+233244123456' }),
  )
  expect(
    'name and number together score highest',
    r.flagged && r.score > 0.8,
    `score ${r.score.toFixed(2)}`,
  )
}

console.log('\nNames that must NOT be flagged\n')

{
  /*
   * The noise case. On a roster full of Akan day-names, flagging every shared
   * first name would fire the warning on nearly every registration, and a
   * warning that always fires is one nobody reads.
   */
  const r = matches({ displayName: 'Kojo Mensah' }, member('Kojo Asante'))
  expect(
    'a shared first name alone is not a match',
    !r.flagged,
    `score ${r.score.toFixed(2)}, reasons [${r.reasons.join(', ')}]`,
  )
}

{
  const r = matches({ displayName: 'Aaron' }, member('Aaron Asante'))
  expect(
    'a single typed token is not a match for a full name',
    !r.flagged,
    `score ${r.score.toFixed(2)}`,
  )
}

{
  const r = matches({ displayName: 'Ama Serwaa' }, member('Kwabena Boateng'))
  expect('two unrelated names', !r.flagged, `score ${r.score.toFixed(2)}`)
}

{
  /* Different people who share a surname only. */
  const r = matches({ displayName: 'Grace Boateng' }, member('Michael Boateng'))
  expect('a shared surname alone is not a match', !r.flagged, `score ${r.score.toFixed(2)}`)
}

console.log('\nOrdering and reporting\n')

{
  const exact = matches({ displayName: 'Nana Kojo' }, member('Kojo Nana'))
  const subset = matches({ displayName: 'Nana Kojo' }, member('Nana Kojo Mensah'))
  expect(
    'a reordered exact name outranks a contained one',
    exact.score > subset.score,
    `exact ${exact.score.toFixed(2)} vs subset ${subset.score.toFixed(2)}`,
  )
}

{
  /*
   * A contradiction is reported but does not veto. At registration the
   * registrar is looking at both records and is better placed to judge than a
   * score is — and the half-filled form is the usual reason a field differs.
   */
  const r = matches(
    { displayName: 'Nana Kojo', gender: 'male' },
    member('Kojo Nana', { gender: 'female' }),
  )
  expect(
    'a differing gender is reported, not vetoed',
    r.flagged && r.reasons.includes('different gender'),
    `score ${r.score.toFixed(2)}, reasons [${r.reasons.join(', ')}]`,
  )
}

/* ------------------------------------------------------------------ */
/* The review queue: blocking and the queueing rule                    */
/* ------------------------------------------------------------------ */

console.log('\nWhich pairs reach the duplicate review queue\n')

/** Does the candidate generator put this pair in front of a human? */
function queued(a: MatchCandidate, b: MatchCandidate): boolean {
  return findDuplicatePairs([a, b]).length === 1
}

{
  /*
   * The headline regression. Both of these are real pairs on the live roster
   * and neither was ever queued: a misspelt name scores ~0.42, under the old
   * flat 0.45 bar, so it was computed and thrown away.
   */
  const a = member('Edmund Koranteng', { birthMonth: 4 })
  const b = member('Edmond Korateng', { birthMonth: 4 })
  const { score } = scoreMemberPair(a, b)
  expect(
    'a misspelt name is queued even though it scores under 0.45',
    queued(a, b) && score < 0.45,
    `score ${score.toFixed(2)}, queued=${queued(a, b)}`,
  )
}

{
  const a = member('Samuel Alhassan', { birthMonth: 9 })
  const b = member('Sammed Alhassan', { birthMonth: 9 })
  expect('a second real misspelt pair is queued', queued(a, b), 'not queued')
}

{
  /* The typo lands in the first four letters, which the prefix block misses. */
  const a = member('Edmund Koranteng')
  const b = member('Edmond Koranteng')
  expect('blocking survives a typo inside the first four letters', queued(a, b), 'not queued')
}

{
  /* Transposition — caught by the sorted-letters key. */
  const a = member('Akosua Mensah')
  const b = member('Akousa Mensah')
  expect('a transposed name is queued', queued(a, b), 'not queued')
}

{
  const a = member('Yeboah Solomon')
  const b = member('Solomon Yeboah')
  expect('a reversed name is queued', queued(a, b), 'not queued')
}

console.log('\nWhat must NOT reach the queue\n')

{
  /*
   * A shared handset inside a family. This is the exact noise the old 0.45 bar
   * was protecting against, and the contradiction guard has to keep doing it
   * now that a name alone can qualify.
   */
  const a = member('Precious Marcus Junior', {
    phoneE164: '+233244000111',
    gender: 'male',
    birthMonth: 3,
  })
  const b = member('Belinda Nartey', {
    phoneE164: '+233244000111',
    gender: 'female',
    birthMonth: 3,
  })
  expect('a family sharing one phone is not queued', !queued(a, b), 'wrongly queued')
}

{
  /* Siblings. 0.79 similar, and lowering the cutoff to admit them would
     swamp the queue — measured against the live roster. */
  const a = member('Joshua Lamptey')
  const b = member('Joseph Lamptey')
  expect('two siblings with similar names are not queued', !queued(a, b), 'wrongly queued')
}

{
  const a = member('Regina Nkansah')
  const b = member('Regina Mensah')
  expect('a shared first name and different surname is not queued', !queued(a, b), 'wrongly queued')
}

{
  /* Same name, but the records disagree on something hard. */
  const a = member('Grace Mensah', { gender: 'female' })
  const b = member('Grace Mensah', { gender: 'male' })
  expect(
    'an identical name with a contradicting gender is not queued on the name alone',
    !queued(a, b),
    'wrongly queued',
  )
}

{
  /*
   * The self-pairing trap. A token with a doubled letter produces the same
   * deletion key twice ("addy" -> "ady", "ady"); without de-duplicating the
   * bucket by id a record pairs with ITSELF and scores a perfect 1.00, which
   * reads as a certain duplicate and is pure fiction.
   */
  const solo = member('Violet Agnes Addy', {
    phoneE164: '+233247641477',
    gender: 'female',
    birthMonth: 2,
    residentialAddress: 'Weija',
  })
  expect(
    'one record is never paired with itself',
    findDuplicatePairs([solo]).length === 0,
    `produced ${findDuplicatePairs([solo]).length} pairs from a single member`,
  )
}

{
  /* Scoping: a pair of two old records is not re-raised when one new member
     is checked in, which is what keeps registration from reopening decisions. */
  const older1 = member('Kwame Mensah')
  const older2 = member('Kwame Mensa')
  const fresh = member('Adwoa Boateng')
  const scoped = findDuplicatePairs([older1, older2, fresh], new Set([fresh.id]))
  expect(
    'checking one member does not re-raise unrelated old pairs',
    scoped.length === 0,
    `re-raised ${scoped.length} pairs`,
  )
}

console.log(
  `\n${failures === 0 ? 'PASS' : 'FAIL'} — ${checks - failures}/${checks} checks passed\n`,
)
if (failures > 0) process.exit(1)
