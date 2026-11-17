/**
 * Measure how many real duplicate pairs the candidate generator misses.
 *
 * Throwaway analysis, not a check suite: it reads the live roster, runs the
 * old blocking/threshold and the new one over the same ~1,000 names, and
 * prints what each finds. No writes.
 *
 *   pnpm exec tsx scripts/analysis/dedupe-recall.ts
 */
import 'dotenv/config'
import { isNull } from 'drizzle-orm'
import { db, pool } from '../../src/db'
import { members } from '../../src/db/schema'
import { type MatchCandidate, scoreMemberPair } from '../../src/lib/duplicate-match'
import { nameMatchKey, nameSimilarity } from '../../src/lib/names'

/* ---------- the OLD generator, copied verbatim from member-import.ts ------- */

function oldPairs(all: MatchCandidate[]) {
  const byPhone = new Map<string, MatchCandidate[]>()
  const byKey = new Map<string, MatchCandidate[]>()
  const byBlock = new Map<string, MatchCandidate[]>()
  const push = (m: Map<string, MatchCandidate[]>, k: string, r: MatchCandidate) => {
    const l = m.get(k)
    if (l) l.push(r)
    else m.set(k, [r])
  }
  for (const row of all) {
    if (row.phoneE164) push(byPhone, row.phoneE164, row)
    const key = nameMatchKey(row.displayName)
    if (key) push(byKey, key, row)
    for (const token of key.split(' ')) {
      if (token.length >= 4) push(byBlock, token.slice(0, 4), row)
    }
  }
  const pairs = new Map<string, [MatchCandidate, MatchCandidate]>()
  const combine = (m: Map<string, MatchCandidate[]>, maxBucket = 60) => {
    for (const list of m.values()) {
      if (list.length < 2 || list.length > maxBucket) continue
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i] as MatchCandidate
          const b = list[j] as MatchCandidate
          const [x, y] = a.id < b.id ? [a, b] : [b, a]
          pairs.set(`${x.id}:${y.id}`, [x, y])
        }
    }
  }
  combine(byPhone)
  combine(byKey)
  combine(byBlock)
  return pairs
}

/* ---------- candidate blocking under test --------------------------------- */

/** Every 1-character deletion of a token: catches any single typo. */
function deletions(token: string): string[] {
  const out: string[] = []
  for (let i = 0; i < token.length; i++) out.push(token.slice(0, i) + token.slice(i + 1))
  return out
}

function newPairs(all: MatchCandidate[]) {
  const buckets = new Map<string, MatchCandidate[]>()
  const push = (k: string, r: MatchCandidate) => {
    const l = buckets.get(k)
    /*
     * De-duplicated by id. A token's deletion set repeats when it has doubled
     * letters ("addy" -> "ddy", "ady", "ady", "add"), which would otherwise put
     * the same row in the bucket twice and pair it with ITSELF at score 1.00.
     */
    if (l) {
      if (!l.some((x) => x.id === r.id)) l.push(r)
    } else buckets.set(k, [r])
  }
  for (const row of all) {
    if (row.phoneE164) push(`p:${row.phoneE164}`, row)
    const key = nameMatchKey(row.displayName)
    if (!key) continue
    push(`k:${key}`, row)
    for (const token of key.split(' ')) {
      if (token.length < 4) continue
      /* The old coarse prefix block is KEPT, not replaced: it catches pairs
         that differ late in a long token and the finer keys below miss. */
      push(`b:${token.slice(0, 4)}`, row)
      push(`t:${token}`, row)
      /* Anagram key: catches transpositions (Akosua / Akousa). */
      push(`s:${[...token].toSorted().join('')}`, row)
      /* Deletion neighbourhood: catches one inserted/dropped/changed letter. */
      for (const d of deletions(token)) push(`d:${d}`, row)
    }
  }
  const pairs = new Map<string, [MatchCandidate, MatchCandidate]>()
  for (const list of buckets.values()) {
    if (list.length < 2 || list.length > 60) continue
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i] as MatchCandidate
        const b = list[j] as MatchCandidate
        const [x, y] = a.id < b.id ? [a, b] : [b, a]
        pairs.set(`${x.id}:${y.id}`, [x, y])
      }
  }
  return pairs
}

async function main() {
  const rows = await db
    .select({
      id: members.id,
      displayName: members.displayName,
      phoneE164: members.phoneE164,
      gender: members.gender,
      birthMonth: members.birthMonth,
      residentialAddress: members.residentialAddress,
    })
    .from(members)
    .where(isNull(members.mergedIntoId))

  console.log(`\nRoster: ${rows.length} members\n`)

  const old = oldPairs(rows)
  const fresh = newPairs(rows)
  console.log(`Pairs considered — old blocking: ${old.size}, new blocking: ${fresh.size}`)

  const scored = (pairs: Map<string, [MatchCandidate, MatchCandidate]>, threshold: number) => {
    const out: { a: MatchCandidate; b: MatchCandidate; score: number; reasons: string[] }[] = []
    for (const [a, b] of pairs.values()) {
      const { score, reasons } = scoreMemberPair(a, b)
      if (score >= threshold) out.push({ a, b, score, reasons })
    }
    return out.toSorted((x, y) => y.score - x.score)
  }

  const oldKept = scored(old, 0.45)
  console.log(`\nOLD: blocking + threshold 0.45  -> ${oldKept.length} candidates queued`)

  for (const t of [0.45, 0.38, 0.3, 0.25]) {
    console.log(`NEW blocking + threshold ${t.toFixed(2)} -> ${scored(fresh, t).length} candidates`)
  }

  /*
   * The proposed rule: keep 0.45 as the general bar, but let a near-miss NAME
   * qualify on its own — unless a hard contradiction says otherwise. The
   * contradictions are what stop shared-handset families flooding the queue.
   */
  const contradicted = (reasons: string[]) => reasons.some((r) => r.startsWith('DIFFERENT'))
  const nameEvidence = (reasons: string[]) =>
    reasons.some((r) => r.includes('% similar') || r.startsWith('same name parts'))

  const ruleKept: typeof oldKept = []
  for (const [a, b] of fresh.values()) {
    const { score, reasons } = scoreMemberPair(a, b)
    const queue = score >= 0.45 || (nameEvidence(reasons) && !contradicted(reasons))
    if (queue) ruleKept.push({ a, b, score, reasons })
  }
  console.log(
    `\nPROPOSED rule (0.45 OR near-miss name with no contradiction) -> ${ruleKept.length} candidates`,
  )
  for (const g of ruleKept.toSorted((x, y) => y.score - x.score)) {
    console.log(
      `  ${g.score.toFixed(2)}  ${g.a.displayName}  <->  ${g.b.displayName}   [${g.reasons.join(', ')}]`,
    )
  }

  /* How far the similarity cutoff can drop before noise arrives. */
  console.log('\n--- sweeping the name-similarity cutoff (no contradiction) ---')
  for (const cutoff of [0.86, 0.82, 0.78, 0.74]) {
    const hits: string[] = []
    for (const [a, b] of fresh.values()) {
      const { reasons } = scoreMemberPair(a, b)
      if (reasons.some((r) => r.startsWith('DIFFERENT'))) continue
      const sim = nameSimilarity(a.displayName, b.displayName)
      if (sim >= cutoff) hits.push(`${sim.toFixed(2)} ${a.displayName} <-> ${b.displayName}`)
    }
    console.log(`\ncutoff ${cutoff}: ${hits.length} pairs`)
    for (const h of hits.toSorted().slice(0, 14)) console.log(`    ${h}`)
  }

  /* What the new blocking finds that the old one never even looked at. */
  const newKept = scored(fresh, 0.3)
  const oldKeys = new Set(
    [...old.entries()].filter(([, [a, b]]) => scoreMemberPair(a, b).score >= 0.45).map(([k]) => k),
  )
  const gained = newKept.filter(({ a, b }) => {
    const k = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`
    return !oldKeys.has(k)
  })

  console.log(`\n--- ${gained.length} pairs the old generator missed (new @0.30) ---\n`)
  for (const g of gained.slice(0, 40)) {
    console.log(
      `  ${g.score.toFixed(2)}  ${g.a.displayName}  <->  ${g.b.displayName}   [${g.reasons.join(', ')}]`,
    )
  }
  if (gained.length > 40) console.log(`  … and ${gained.length - 40} more`)
  console.log()
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => pool.end())
