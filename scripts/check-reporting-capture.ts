/** Run only against a disposable *_test database with migration 0025 applied. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'

const url = process.env.REPORT_CAPTURE_TEST_DATABASE_URL
if (!url || !new URL(url).pathname.endsWith('_test')) {
  throw new Error('Set REPORT_CAPTURE_TEST_DATABASE_URL to a disposable database ending in _test.')
}
const client = new Client({ connectionString: url })
await client.connect()
let assertions = 0
const check = (value: unknown, expected: unknown, message: string) => {
  assert.deepEqual(value, expected, message)
  assertions += 1
}
try {
  await client.query('BEGIN')
  const cellId = randomUUID()
  const otherCellId = randomUUID()
  const memberId = randomUUID()
  const absentId = randomUUID()
  const typeId = randomUUID()
  const serviceId = randomUUID()
  await client.query(
    `INSERT INTO groups (id,name,type) VALUES ($1,'Reporting test cell','cell'),($2,'Other test cell','cell')`,
    [cellId, otherCellId],
  )
  await client.query(`INSERT INTO service_types (id,name) VALUES ($1,'Reporting test service')`, [
    typeId,
  ])
  await client.query(
    `INSERT INTO members (id,display_name,primary_cell_id,gender) VALUES ($1,'Present fixture',$3,'female'),($2,'Absent fixture',$3,'male')`,
    [memberId, absentId, cellId],
  )
  check(
    (
      await client.query(
        'SELECT count(*)::int AS n FROM member_reporting_history WHERE member_id=$1',
        [memberId],
      )
    ).rows[0]?.n,
    1,
    'Insert records history',
  )
  check(
    (
      await client.query('SELECT service_id FROM member_registrations WHERE member_id=$1', [
        memberId,
      ])
    ).rows[0]?.service_id,
    null,
    'No registration service is guessed',
  )
  await client.query(
    'INSERT INTO services (id,service_type_id,service_date) VALUES ($1,$2,CURRENT_DATE)',
    [serviceId, typeId],
  )
  await client.query('UPDATE member_registrations SET service_id=$1 WHERE member_id=$2', [
    serviceId,
    memberId,
  ])
  await client.query('INSERT INTO attendance (service_id,member_id) VALUES ($1,$2)', [
    serviceId,
    memberId,
  ])
  check(
    (
      await client.query(
        'SELECT count(*)::int AS n FROM service_reporting_captures WHERE service_id=$1',
        [serviceId],
      )
    ).rows[0]?.n,
    0,
    'Open services are not captured',
  )
  await client.query('UPDATE services SET roll_closed_at=now() WHERE id=$1', [serviceId])
  check(
    (
      await client.query(
        'SELECT history_complete FROM service_reporting_captures WHERE service_id=$1',
        [serviceId],
      )
    ).rows[0]?.history_complete,
    true,
    'Contemporary capture has known history',
  )
  check(
    (
      await client.query(
        'SELECT eligible,present FROM service_roster_snapshots WHERE service_id=$1 AND member_id IN ($2,$3) ORDER BY present DESC',
        [serviceId, memberId, absentId],
      )
    ).rows,
    [
      { eligible: true, present: true },
      { eligible: true, present: false },
    ],
    'Capture covers present and absent eligible members',
  )
  await client.query(
    `UPDATE members SET primary_cell_id=$1,membership_stage='member',gender='male',status='inactive' WHERE id=$2`,
    [otherCellId, memberId],
  )
  const snapshot = (
    await client.query(
      'SELECT cell_id,membership_stage,gender,status FROM service_roster_snapshots WHERE service_id=$1 AND member_id=$2',
      [serviceId, memberId],
    )
  ).rows[0]
  check(
    snapshot,
    { cell_id: cellId, membership_stage: 'first_timer', gender: 'female', status: 'active' },
    'Profile edits do not rewrite closed service',
  )
  check(
    (
      await client.query(
        'SELECT count(*)::int AS n FROM member_reporting_history WHERE member_id=$1',
        [memberId],
      )
    ).rows[0]?.n,
    2,
    'Profile transition is recorded',
  )
  await client.query('DELETE FROM attendance WHERE service_id=$1 AND member_id=$2', [
    serviceId,
    memberId,
  ])
  check(
    (
      await client.query(
        'SELECT present FROM service_roster_snapshots WHERE service_id=$1 AND member_id=$2',
        [serviceId, memberId],
      )
    ).rows[0]?.present,
    false,
    'Authorised unmark updates presence',
  )
  await client.query('INSERT INTO attendance (service_id,member_id) VALUES ($1,$2)', [
    serviceId,
    memberId,
  ])
  check(
    (
      await client.query(
        'SELECT present,cell_id FROM service_roster_snapshots WHERE service_id=$1 AND member_id=$2',
        [serviceId, memberId],
      )
    ).rows[0],
    { present: true, cell_id: cellId },
    'Remark preserves profile snapshot',
  )
  await client.query('UPDATE services SET roll_closed_at=NULL WHERE id=$1', [serviceId])
  await client.query('DELETE FROM attendance WHERE service_id=$1 AND member_id=$2', [
    serviceId,
    memberId,
  ])
  await client.query('UPDATE services SET roll_closed_at=now() WHERE id=$1', [serviceId])
  check(
    (
      await client.query(
        'SELECT present,cell_id FROM service_roster_snapshots WHERE service_id=$1 AND member_id=$2',
        [serviceId, memberId],
      )
    ).rows[0],
    { present: false, cell_id: cellId },
    'Reclose reconciles attendance while preserving history',
  )
  const historicalService = randomUUID()
  await client.query(
    `INSERT INTO services (id,service_type_id,service_date) VALUES ($1,$2,(SELECT COALESCE(min(effective_at)::date,CURRENT_DATE)-30 FROM member_reporting_history))`,
    [historicalService, typeId],
  )
  await client.query('UPDATE services SET roll_closed_at=now() WHERE id=$1', [historicalService])
  check(
    (
      await client.query(
        'SELECT history_complete FROM service_reporting_captures WHERE service_id=$1',
        [historicalService],
      )
    ).rows[0]?.history_complete,
    false,
    'Backdated closure does not pretend history is known',
  )
  const lateId = randomUUID()
  await client.query(`INSERT INTO members (id,display_name) VALUES ($1,'Late amendment fixture')`, [
    lateId,
  ])
  await client.query('INSERT INTO attendance (service_id,member_id) VALUES ($1,$2)', [
    serviceId,
    lateId,
  ])
  check(
    (
      await client.query(
        'SELECT eligible,present,history_known FROM service_roster_snapshots WHERE service_id=$1 AND member_id=$2',
        [serviceId, lateId],
      )
    ).rows[0],
    { eligible: false, present: true, history_known: false },
    'Late additions do not inflate original denominator',
  )
  check(
    (
      await client.query(
        'SELECT history_complete FROM service_reporting_captures WHERE service_id=$1',
        [serviceId],
      )
    ).rows[0]?.history_complete,
    false,
    'Late unknown profile marks coverage limited',
  )
  console.log(`${assertions} reporting capture assertions passed (all fixtures rolled back).`)
} finally {
  await client.query('ROLLBACK')
  await client.end()
}
