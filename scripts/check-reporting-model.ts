import assert from 'node:assert/strict'
import {
  comparisonRange,
  defaultReportFilters,
  reportFilterSchema,
  returnOutcome,
  selectReportExport,
} from '../src/lib/reporting'
const filters = defaultReportFilters(new Date('2026-03-10T12:00:00Z'))
assert.deepEqual(comparisonRange(filters), { from: '2026-02-19', to: '2026-02-28' })
assert.equal(comparisonRange({ ...filters, compare: false }), null)
assert.deepEqual(
  comparisonRange({ ...filters, compareFrom: '2025-03-01', compareTo: '2025-03-10' }),
  { from: '2025-03-01', to: '2025-03-10' },
)
assert.equal(reportFilterSchema.safeParse({ ...filters, from: '2026-03-20' }).success, false)
assert.equal(reportFilterSchema.safeParse({ ...filters, compareFrom: '2025-01-01' }).success, false)
assert.equal(returnOutcome('2026-01-01', ['2026-01-01'], 4, '2026-01-20'), 'pending')
assert.equal(returnOutcome('2026-01-01', ['2026-01-29'], 4, '2026-02-01'), 'returned')
assert.equal(returnOutcome('2026-01-01', ['2026-02-01'], 4, '2026-02-01'), 'not_returned')
assert.equal(returnOutcome('2026-01-01', ['2026-01-20'], 4, '2026-01-10'), 'pending')
console.info('Reporting date and newcomer contracts passed (9 assertions).')

const { buildChurchReport } = await import('../src/lib/reporting/model')
const { reportAreas } = await import('../src/lib/reporting')
type Facts = Parameters<typeof buildChurchReport>[0]
const person = (id: string): Facts['members'][number] => ({
  id,
  displayName: id,
  membershipStage: 'member',
  status: 'active',
  primaryCellId: 'g2',
  gender: 'female',
  birthYear: 1990,
  joinedAt: '2025-01-01',
  createdAt: '2025-01-01T00:00:00Z',
  mergedIntoId: null,
  hasPhone: false,
  hasBirthday: false,
})
const service = (id: string, date: string): Facts['services'][number] => ({
  id,
  date,
  typeId: 't',
  typeName: 'Sunday',
  title: null,
  closed: true,
  submitted: false,
  headcount: 4,
  rosterSize: 3,
})
const snap = (id: string, memberId: string, present: boolean): Facts['snapshots'][number] => ({
  serviceId: id,
  memberId,
  present,
  eligible: true,
  membershipStage: 'visitor',
  status: 'active',
  cellId: 'g1',
  cellName: 'Original group',
  gender: 'female',
  birthYear: 1990,
  historyKnown: true,
})
const facts: Facts = {
  members: [person('a'), { ...person('b'), mergedIntoId: 'a' }, person('c')],
  history: [],
  services: [
    service('s1', '2026-03-01'),
    service('s2', '2026-03-08'),
    { ...service('s3', '2026-03-09'), closed: false },
  ],
  visits: [
    { serviceId: 's1', memberId: 'a', date: '2026-03-01', typeId: 't' },
    { serviceId: 's1', memberId: 'b', date: '2026-03-01', typeId: 't' },
    { serviceId: 's2', memberId: 'a', date: '2026-03-08', typeId: 't' },
    { serviceId: 's2', memberId: 'c', date: '2026-03-08', typeId: 't' },
  ],
  snapshots: [
    snap('s1', 'a', true),
    snap('s1', 'b', true),
    snap('s1', 'c', false),
    snap('s2', 'a', true),
    snap('s2', 'b', false),
    snap('s2', 'c', true),
  ],
  captures: [
    { serviceId: 's1', historyComplete: true },
    { serviceId: 's2', historyComplete: true },
  ],
  registrations: [{ memberId: 'c', serviceId: 's2', registeredAt: '2026-03-08T12:00:00Z' }],
  tasks: [],
  canReadTasks: false,
  evaluatedAt: '2026-03-10T12:00:00Z',
  options: {
    groups: [
      { id: 'g1', name: 'Original group' },
      { id: 'g2', name: 'New group' },
    ],
    serviceTypes: [{ id: 't', name: 'Sunday' }],
  },
}
const chosen = { ...filters, groupId: 'g1', stage: 'visitor' as const }
const report = buildChurchReport(facts, chosen, 'services', false)
assert.equal(
  report.metrics.find((m) => m.key === 'visits')?.value,
  3,
  'Merged people count once per service',
)
assert.equal(
  report.metrics.find((m) => m.key === 'participants')?.value,
  2,
  'Unique people distinct from visits',
)
assert.equal(
  report.tables.find((t) => t.key === 'attendances')?.rows.length,
  3,
  'Drilldown matches visit total',
)
assert.equal(
  report.tables
    .find((t) => t.key === 'services')
    ?.rows.find((r) => r.id === 's1')
    ?.cells.at(-1),
  1,
  'Absence uses captured eligible people',
)
assert.equal(report.trend.length, 2, 'Unclosed service excluded from trend')
assert.equal(report.trend[0]?.reference, null, 'Door count not split by profile filter')
const visitors = buildChurchReport(facts, { ...filters }, 'visitors', false)
assert.equal(visitors.metrics.find((m) => m.key === 'returned')?.value, 1)
assert.equal(visitors.metrics.find((m) => m.key === 'pending')?.value, 1)
assert.equal(
  visitors.metrics.find((m) => m.key === 'returnRate')?.value,
  100,
  'Pending windows excluded from denominator',
)
for (const area of reportAreas) {
  const result = buildChurchReport(facts, filters, area, false)
  for (const t of result.tables)
    for (const r of t.rows) assert.equal(r.cells.length, t.columns.length)
}
assert.equal(
  buildChurchReport(facts, filters, 'care', false).tables.length,
  0,
  'No task data without permission',
)
const legacy = buildChurchReport(
  { ...facts, snapshots: [], captures: [] },
  filters,
  'services',
  false,
)
assert.equal(
  legacy.tables.find((t) => t.key === 'services')?.rows[0]?.cells.at(-1),
  null,
  'Legacy absence unknown',
)
assert.ok(legacy.notes.some((n) => n.includes('Historical coverage is limited')))
console.info(
  'Report model checks passed: merge deduplication, historical filters, absence, drilldowns, return windows, permissions, and legacy coverage.',
)
const careHistory = buildChurchReport(
  {
    ...facts,
    canReadTasks: true,
    tasks: [
      {
        id: 'task',
        memberId: 'a',
        title: 'Historical follow-up',
        assignee: 'Staff',
        dueAt: '2026-03-02T00:00:00Z',
        createdAt: '2026-02-01T00:00:00Z',
        completedAt: null,
        statusChanges: [
          { at: '2026-03-04T00:00:00Z', status: 'completed' },
          { at: '2026-03-12T00:00:00Z', status: 'open' },
        ],
      },
    ],
  },
  filters,
  'care',
  false,
)
assert.equal(
  careHistory.metrics.find((m) => m.key === 'tasks')?.value,
  0,
  'A later reopening does not rewrite the earlier closed task state',
)
assert.equal(
  careHistory.metrics.find((m) => m.key === 'completed')?.value,
  1,
  'Audited completion counts in its actual period',
)

const sectionReport = buildChurchReport(facts, filters, 'overview', true)
const section = sectionReport.tables.find((table) => table.key === 'registrations')
assert.ok(section)
const selected = selectReportExport(sectionReport, 'registrations')
assert.deepEqual(selected.tables, [section])
assert.ok(selected.metrics.every((metric) => metric.tableKey === 'registrations'))
assert.equal(selected.title, section.title)
assert.deepEqual(selected.filters, filters)
assert.deepEqual(sectionReport.tables.length > 1, true)
assert.throws(() => selectReportExport(sectionReport, 'private-or-unknown'), /not available/)
assert.equal(selectReportExport(sectionReport), sectionReport)
console.info(
  'Section export selection passed: only selected rows and metrics, retained filters, rejected unavailable sections.',
)
