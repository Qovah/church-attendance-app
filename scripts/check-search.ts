/**
 * Exercises the shared ranked matcher against the failures that motivated it.
 *
 *   pnpm check:search
 *
 * Unlike the other check:* suites this needs no dev server and no database.
 * `src/lib/search.ts` is a pure module by design — it is the one piece of
 * search that both the browser and the server function run (ARCHITECTURE.md
 * §13.11) — so it can be asserted directly, and the assertions stay meaningful
 * on a checkout with no data.
 *
 * Every case below is a real way the old substring search failed, phrased as
 * the query somebody actually types. The names are modelled on this roster's
 * shape — middle names, baked-in titles, reversed name order, shared Akan
 * day-names — but are invented; this file never touches a real record.
 */
import { createSearcher, normalizeText, trigramSimilarity, trigrams } from '../src/lib/search'

type Row = { id: string; name: string; cell?: string | null; phone?: string | null }

const ROSTER: Row[] = [
  { id: 'a', name: 'Ama Kwesi Mensah', cell: 'Dansoman', phone: '024 412 3456' },
  { id: 'b', name: 'Ama Serwaa Boateng', cell: 'Kaneshie', phone: '020 111 2222' },
  { id: 'c', name: 'Ama Darko', cell: 'Dansoman', phone: null },
  { id: 'd', name: 'Abena Ama Owusu', cell: 'Teshie', phone: '055 777 8888' },
  { id: 'e', name: 'Ps Daniel Kwesi Konde Zah', cell: 'Kaneshie', phone: '024 999 0000' },
  { id: 'f', name: 'Yeboah Solomon', cell: 'Teshie', phone: null },
  { id: 'g', name: 'Kwabena Asante', cell: 'Dansoman', phone: '027 333 4444' },
  { id: 'h', name: 'Yaa Asantewaá', cell: 'Teshie', phone: null },
]

const search = createSearcher(ROSTER, (r) => ({
  name: r.name,
  cellName: r.cell,
  phoneDisplay: r.phone,
}))

let passed = 0
const failures: string[] = []

function check(label: string, ok: boolean, detail = '') {
  if (ok) {
    passed += 1
    console.info(`  ok   ${label}`)
  } else {
    failures.push(label)
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

/** The ids a query returns, in rank order. */
const ids = (query: string, limit?: number) => search(query, limit).map((r) => r.id)

/** Asserts the top-ranked result, which is the claim the UI actually makes. */
function top(label: string, query: string, expected: string) {
  const got = ids(query)
  check(label, got[0] === expected, `"${query}" → [${got.join(', ')}], wanted ${expected} first`)
}

function includes(label: string, query: string, expected: string) {
  const got = ids(query)
  check(label, got.includes(expected), `"${query}" → [${got.join(', ')}], wanted ${expected}`)
}

function excludes(label: string, query: string, unwanted: string) {
  const got = ids(query)
  check(
    label,
    !got.includes(unwanted),
    `"${query}" → [${got.join(', ')}], did not want ${unwanted}`,
  )
}

console.info('\nToken matching — the bug that started this:')
/* A single substring could never match across a middle name. */
top('"ama mensah" finds Ama Kwesi Mensah', 'ama mensah', 'a')
top('"mensah ama" finds her too — word order is irrelevant', 'mensah ama', 'a')
top('"ps dan" finds the baked-in title', 'ps dan', 'e')
/* §4.2: the source data has both "Yeboah Solomon" and "Solomon Yeboah". */
top('"solomon yeboah" finds the reversed name', 'solomon yeboah', 'f')
check(
  '"ama mensah" does not also return the other Amas',
  ids('ama mensah').length === 1,
  `got [${ids('ama mensah').join(', ')}]`,
)

console.info('\nEvery token must match — the AND, not an OR:')
excludes('"ama boateng" excludes Ama Darko', 'ama boateng', 'c')
check('"ama zzzz" matches nobody', ids('ama zzzz').length === 0)

console.info('\nRanking — the silent truncation bug:')
/*
 * The old query ordered alphabetically and cut at 20, so a capped result set
 * was the alphabetically-first N rather than the best N. With four Amas and a
 * limit of 2, the two that are *most* "ama" must survive the cut.
 */
const amaTop2 = ids('ama', 2)
check(
  '"ama" limited to 2 returns the best two, not the alphabetical two',
  amaTop2.includes('c'),
  `got [${amaTop2.join(', ')}]`,
)
check(
  'an exact first-name match outranks the same name buried mid-name',
  ids('ama').indexOf('c') < ids('ama').indexOf('d'),
  `"ama" → [${ids('ama').join(', ')}]`,
)

console.info('\nCell and phone:')
top('"ama dansoman" disambiguates by cell', 'ama dansoman', 'c')
includes('"ama 0244" finds the right Ama by number', 'ama 0244', 'a')
includes('a spaced number matches when typed unspaced', '0244123456', 'a')
check(
  'a two-digit fragment is too short to match a number',
  ids('ama 02').length === 0,
  `got [${ids('ama 02').join(', ')}]`,
)

console.info('\nFuzzy matching — typos and spelling variants:')
includes('"mensa" still finds Mensah', 'mensa', 'a')
includes('"kwabina" finds Kwabena', 'kwabina', 'g')
includes('"asantewaa" finds the accented spelling', 'asantewaa', 'h')
check(
  'accent folding is symmetric',
  normalizeText('Yaa Asantewaá') === normalizeText('Yaa Asantewaa'),
)
/*
 * Fuzzy matching runs only when the strict pass found nothing, so a query that
 * did match is never padded with approximate extras.
 */
check(
  'a correct query is not padded with approximate matches',
  ids('dansoman').every((id) => ['a', 'c', 'g'].includes(id)),
  `got [${ids('dansoman').join(', ')}]`,
)

console.info('\nTrigram similarity matches pg_trgm:')
/*
 * pg_trgm pads each word with two leading spaces and one trailing space, so
 * show_trgm('mensah') is {"  m"," me",men,ens,nsa,sah,"ah "} — seven trigrams.
 * If this drifts, one threshold constant stops meaning the same thing in SQL
 * and in JS, and the two halves of search disagree about what "close" means.
 */
check(
  'trigrams are padded the pg_trgm way',
  trigrams('mensah').size === 7,
  `got ${trigrams('mensah').size}`,
)
check('identical strings score 1', trigramSimilarity(trigrams('ama'), trigrams('ama')) === 1)
/*
 * The exact value, not merely "over the threshold". Verified against the
 * database this ships with:
 *
 *   SELECT similarity('mensah','mensa');  -- 0.625
 *
 * 5 shared trigrams over a union of 8. Pinning the number is the whole point
 * of reimplementing pg_trgm's padding rather than picking any old distance
 * metric: if these two drift apart, TRIGRAM_THRESHOLD quietly means one thing
 * in the recall query and another in the ranker, and search gets inconsistent
 * in a way no type error would catch.
 */
check(
  'Mensah/Mensa scores exactly what Postgres scores it',
  trigramSimilarity(trigrams('mensah'), trigrams('mensa')) === 0.625,
  String(trigramSimilarity(trigrams('mensah'), trigrams('mensa'))),
)
check('unrelated names do not', trigramSimilarity(trigrams('mensah'), trigrams('boateng')) < 0.3)

console.info('\nEmpty and degenerate queries:')
check('an empty query returns everyone', ids('').length === ROSTER.length)
check('punctuation alone returns everyone, not nobody', ids('!!!').length === ROSTER.length)
check('an empty query respects the limit', ids('', 3).length === 3)

console.info(`\n${passed} passed, ${failures.length} failed.`)
if (failures.length > 0) {
  console.error(`Failed: ${failures.join(', ')}`)
  process.exitCode = 1
} else {
  console.info('Search ranks and matches the way every surface expects.')
}
