/**
 * Idempotent seed: service types, the Unassigned cell, and default settings.
 *
 * Run with: pnpm db:seed
 */
import 'dotenv/config'
import { db, pool } from '../src/db'
import { appSettings, groups, serviceTypes } from '../src/db/schema'

/**
 * Placeholder names and times — rename them, or change how often they run, on
 * the Services screen once the real schedule is confirmed. All four are seeded
 * `weekly`; a monthly thanksgiving service is set up in the app, not here. `countsTowardAbsenceStreak` is the meaningful part: only the
 * Sunday services feed the follow-up flag, so that someone who simply doesn't
 * attend prayer meetings is never mistaken for someone who has gone quiet.
 */
const SERVICE_TYPES = [
  {
    name: 'First Service',
    dayOfWeek: 0,
    cadence: 'weekly',
    defaultStartTime: '07:30:00',
    countsTowardAbsenceStreak: true,
    sortOrder: 1,
  },
  {
    name: 'Second Service',
    dayOfWeek: 0,
    cadence: 'weekly',
    defaultStartTime: '10:00:00',
    countsTowardAbsenceStreak: true,
    sortOrder: 2,
  },
  {
    name: 'Midweek Service',
    dayOfWeek: 3,
    cadence: 'weekly',
    defaultStartTime: '18:00:00',
    countsTowardAbsenceStreak: false,
    sortOrder: 3,
  },
  {
    name: 'Prayer Meeting',
    dayOfWeek: 5,
    cadence: 'weekly',
    defaultStartTime: '18:00:00',
    countsTowardAbsenceStreak: false,
    sortOrder: 4,
  },
] as const

const SETTINGS = [
  {
    key: 'absence.consecutiveThreshold',
    value: 3,
    description:
      'How many consecutive qualifying services a member must miss before being flagged for pastoral follow-up.',
  },
  {
    key: 'absence.anySundayServiceCounts',
    value: true,
    description:
      'When true, attending either Sunday service breaks the absence streak, so members who switch between services are never falsely flagged.',
  },
  {
    key: 'sms.previewBeforeSend',
    value: true,
    description:
      'Require a confirmation step showing recipient count and unit cost before sending.',
  },
] as const

async function main() {
  console.info('Seeding…')

  for (const st of SERVICE_TYPES) {
    await db
      .insert(serviceTypes)
      .values({ ...st })
      .onConflictDoNothing({ target: serviceTypes.name })
  }
  console.info(`  service types: ${SERVICE_TYPES.length} ensured`)

  await db
    .insert(groups)
    .values({
      name: 'Unassigned',
      type: 'cell',
      isUnassignedBucket: true,
      description:
        'Catch-all for members with no cell yet. Deliberately visible: members here have nobody responsible for marking them present, which would otherwise read as absent every week.',
    })
    .onConflictDoNothing()
  console.info('  Unassigned cell: ensured')

  for (const s of SETTINGS) {
    await db
      .insert(appSettings)
      .values({ key: s.key, value: s.value, description: s.description })
      .onConflictDoNothing({ target: appSettings.key })
  }
  console.info(`  settings: ${SETTINGS.length} ensured`)

  console.info('Seed complete.')
}

main()
  .catch((error: unknown) => {
    console.error('Seed failed:', error)
    process.exitCode = 1
  })
  .finally(() => pool.end())
