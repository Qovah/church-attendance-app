import assert from 'node:assert/strict'
import { filterRosterPresence, rosterPresence } from '../src/lib/attendance-roster'
const rows = [
  { id: 'a', present: false },
  { id: 'b', present: true },
  { id: 'c', present: false },
]
const pending = new Map([
  ['a', true],
  ['b', false],
])
assert.equal(
  filterRosterPresence(rows, false, pending),
  rows,
  'Full roll retains order and identity after marking',
)
assert.deepEqual(
  filterRosterPresence(rows, true, new Map()).map((r) => r.id),
  ['b'],
)
assert.deepEqual(
  filterRosterPresence(rows, true, pending).map((r) => r.id),
  ['a'],
  'Pending mark included and pending unmark excluded',
)
assert.equal(rosterPresence(rows[0]!, pending), true)
assert.equal(rosterPresence(rows[1]!, pending), false)
assert.deepEqual(
  filterRosterPresence(rows.slice(1), true, pending),
  [],
  'Cell/search restriction is preserved',
)
assert.deepEqual(
  filterRosterPresence(rows, true, new Map([['c', true]])).map((r) => r.id),
  ['b', 'c'],
  'No reordering when marking',
)
assert.deepEqual(
  filterRosterPresence(rows, true, new Map()).map((r) => r.id),
  ['b'],
  'Failed tap rollback uses server state',
)
assert.deepEqual(
  rows.map((r) => r.present),
  [false, true, false],
  'Filtering never mutates server state',
)
console.info('9 attendance filter checks passed.')
