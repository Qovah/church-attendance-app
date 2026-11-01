/**
 * Import the GHLC membership spreadsheet from a terminal.
 *
 *   pnpm import:members -- --file "/path/to/sheet.xlsx" [--dry-run] [--reset]
 *
 * The parsing, scoring and writing live in `src/lib/server/member-import.ts`,
 * which the Import button on the Members screen also uses. Two implementations
 * of "what does column K mean" is how an import done from the app quietly
 * produces a different roster from one done here.
 *
 * What stays here is what only makes sense at a terminal: reading a path off
 * the disk, and `--reset`, which is a development convenience and refuses to
 * run against production.
 */
import 'dotenv/config'
import { readFile } from 'node:fs/promises'
import { db, pool } from '../src/db'
import { importBatches, importRows, members, mergeCandidates } from '../src/db/schema'
import {
  parseMemberSheet,
  requireUnassignedCell,
  writeImport,
} from '../src/lib/server/member-import'

type Args = { file: string; dryRun: boolean; reset: boolean }

function parseArgs(): Args {
  const argv = process.argv.slice(2)
  const fileIndex = argv.indexOf('--file')
  const file = fileIndex >= 0 ? argv[fileIndex + 1] : undefined
  if (!file) {
    throw new Error(
      'Usage: pnpm import:members -- --file "/path/to/sheet.xlsx" [--dry-run] [--reset]',
    )
  }
  return { file, dryRun: argv.includes('--dry-run'), reset: argv.includes('--reset') }
}

async function main() {
  const { file, dryRun, reset } = parseArgs()

  const existing = await db.$count(members)

  if (existing > 0 && reset) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('--reset is refused when NODE_ENV=production.')
    }
    /*
     * Development convenience only: lets the import be re-run after a fix to
     * the parsing rules. Cascades through import_rows and merge_candidates.
     */
    console.warn(`--reset: deleting ${existing} existing members and their import history…`)
    await db.delete(mergeCandidates)
    await db.delete(importRows)
    await db.delete(importBatches)
    await db.delete(members)
  }

  const unassigned = await requireUnassignedCell()

  console.info(`Reading ${file}…`)
  const parsed = await parseMemberSheet(await readFile(file), unassigned)

  console.info(`Parsed ${parsed.staged.length} rows.`)
  for (const { problem, count } of parsed.problems) {
    console.info(`  ${String(count).padStart(5)}  ${problem}`)
  }

  if (dryRun) {
    console.info('\n--dry-run: nothing written.')
    return
  }

  const outcome = await writeImport(parsed, {
    filename: file,
    notes: 'Imported from the command line.',
  })

  console.info(`\nInserted ${outcome.inserted} members.`)
  console.info(`\nDuplicate review queue: ${outcome.duplicates.total} pairs`)
  console.info(`  ${outcome.duplicates.likely} likely the same person`)
  console.info(`  ${outcome.duplicates.probable} probable`)
  console.info(`  ${outcome.duplicates.possible} possible`)
  console.info('\nNothing was merged. Review them in the app before building on the roster.')
}

main()
  .catch((error: unknown) => {
    console.error('\nImport failed:', error)
    process.exitCode = 1
  })
  .finally(() => pool.end())
