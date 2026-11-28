import assert from 'node:assert/strict'
import { analyseAttendanceNames } from '../src/lib/attendance-intake'
const roster = [
  { id: '1', displayName: 'Solomon Yeboah', cellName: 'Tema', present: false },
  { id: '2', displayName: 'Esi Mensah', cellName: 'Accra', present: true },
  { id: '3', displayName: 'John Owusu', cellName: null, present: false },
  { id: '4', displayName: 'John Owusu', cellName: 'Tema', present: false },
].map((row) => ({ ...row, membershipStage: 'first_timer' }))
assert.equal(analyseAttendanceNames(['Yeboah Solomon'], roster)[0]?.kind, 'clear')
assert.equal(analyseAttendanceNames(['Esi Mensah'], roster)[0]?.kind, 'already_present')
assert.equal(analyseAttendanceNames(['John Owusu'], roster)[0]?.kind, 'ambiguous')
assert.equal(analyseAttendanceNames(['Unknown Person'], roster)[0]?.kind, 'unmatched')
assert.ok(
  analyseAttendanceNames(['Solomon Yeboah', 'Yeboah Solomon'], roster).every(
    (r) => r.kind === 'repeated',
  ),
)
assert.ok(
  analyseAttendanceNames(['Unknown Person', 'Unknown Person'], roster).every(
    (r) => r.kind === 'repeated',
  ),
)
assert.notEqual(analyseAttendanceNames(['John'], roster)[0]?.kind, 'clear')
assert.equal(analyseAttendanceNames(['Esi Mensah'], []).length, 1)
assert.equal(analyseAttendanceNames(['Solomon Yeboah'], roster, [true])[0]?.kind, 'ambiguous')
console.log('Attendance intake matching: 9 checks passed')
