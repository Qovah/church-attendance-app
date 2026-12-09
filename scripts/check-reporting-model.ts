import assert from 'node:assert/strict'
import {
  comparisonRange,
  defaultReportFilters,
  reportFilterSchema,
  returnOutcome,
  selectReportExport,
} from '../src/lib/reporting'
const productDefaults = defaultReportFilters(new Date('2026-03-10T12:00:00Z'))
/*
 * Reports open with visitors excluded, which is a product decision about what
 * a report should say rather than a fact about the model.
 */
assert.equal(productDefaults.stage, 'not_visitor', 'Reports default to excluding visitors')
/*
 * Everything below tests the model's mechanics, so it pins the stage filter
 * explicitly instead of inheriting that default. Without this the fixtures
 * silently lose their visitor and the expected counts move whenever somebody
 * changes what a report opens with — a test that fails for a reason unrelated
 * to what it is checking.
 */
const filters = { ...productDefaults, stage: null }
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

// Regression: profiles entered before registration capture must not disappear from the period count.
const legacyRegistrationFacts: Facts = {
  ...facts,
  members: [
    ...Array.from({ length: 85 }, (_, i) => ({
      ...person(`older-${i}`),
      membershipStage: 'first_timer',
      createdAt: '2026-11-07T10:00:00Z',
    })),
    ...Array.from({ length: 7 }, (_, i) => ({
      ...person(`added-${i}`),
      membershipStage: 'first_timer',
      createdAt: '2026-11-08T10:00:00Z',
    })),
  ],
  history: [],
  registrations: [],
  visits: [],
  snapshots: [],
  captures: [],
  services: [],
}
const legacyRegistrationReport = buildChurchReport(
  legacyRegistrationFacts,
  { ...filters, from: '2026-11-08', to: '2026-11-08', stage: 'first_timer' },
  'overview',
  true,
)
assert.equal(legacyRegistrationReport.metrics.find((m) => m.key === 'registered')?.value, 92)
assert.equal(legacyRegistrationReport.metrics.find((m) => m.key === 'registered')?.previous, 85)
assert.equal(legacyRegistrationReport.metrics.find((m) => m.key === 'registrations')?.value, 7)
assert.equal(legacyRegistrationReport.tables.find((t) => t.key === 'registrations')?.rows.length, 7)
assert.ok(legacyRegistrationReport.notes.some((note) => note.includes('profile creation dates')))
const capturedRegistrationReport = buildChurchReport(
  {
    ...legacyRegistrationFacts,
    registrations: [{ memberId: 'added-0', registeredAt: '2026-11-08T10:00:00Z', serviceId: null }],
  },
  { ...filters, from: '2026-11-08', to: '2026-11-08', stage: 'first_timer' },
  'overview',
  true,
)
assert.equal(
  capturedRegistrationReport.metrics.find((m) => m.key === 'registrations')?.value,
  7,
  'Tracked and fallback records do not double count a person',
)
console.info(
  'Legacy registration regression passed: 85 previous + 7 profiles added = 92 total, without duplicate tracked records.',
)

assert.equal(
  legacyRegistrationReport.metrics.find((metric) => metric.key === 'registrations')?.label,
  'Names added on 8 Nov 2026',
)
const legacyServiceFilter = buildChurchReport(
  legacyRegistrationFacts,
  { ...filters, from: '2026-11-08', to: '2026-11-08', serviceTypeId: 't' },
  'overview',
  true,
)
assert.equal(
  legacyServiceFilter.metrics.find((metric) => metric.key === 'registrations')?.value,
  0,
  'Do not invent service attribution for older profiles',
)
assert.ok(legacyServiceFilter.notes.some((note) => note.includes('no service recorded')))

// Reproduce the verified aggregate production discrepancy using synthetic profiles only.
const mixedStageFacts: Facts = {
  ...legacyRegistrationFacts,
  members: [
    ...Array.from({ length: 85 }, (_, i) => ({
      ...person(`existing-first-${i}`),
      membershipStage: 'first_timer',
      createdAt: '2026-11-07T10:00:00Z',
    })),
    ...Array.from({ length: 950 }, (_, i) => ({
      ...person(`existing-member-${i}`),
      membershipStage: 'member',
      createdAt: '2026-11-07T10:00:00Z',
    })),
    ...Array.from({ length: 47 }, (_, i) => ({
      ...person(`sunday-profile-${i}`),
      membershipStage: i < 7 ? 'first_timer' : i < 40 ? 'member' : i < 45 ? 'regular' : 'visitor',
      createdAt: '2026-11-08T10:00:00Z',
    })),
  ],
}
const mixedFilters = { ...filters, from: '2026-11-08', to: '2026-11-08' }
const allStageReport = buildChurchReport(
  mixedStageFacts,
  { ...mixedFilters, stage: null },
  'overview',
  true,
)
const firstStageReport = buildChurchReport(
  mixedStageFacts,
  { ...mixedFilters, stage: 'first_timer' },
  'overview',
  true,
)
assert.equal(allStageReport.metrics.find((metric) => metric.key === 'registrations')?.value, 47)
assert.equal(allStageReport.metrics.find((metric) => metric.key === 'registered')?.value, 1082)
assert.equal(allStageReport.metrics.find((metric) => metric.key === 'registered')?.previous, 1035)
assert.equal(firstStageReport.metrics.find((metric) => metric.key === 'registrations')?.value, 7)
assert.equal(firstStageReport.metrics.find((metric) => metric.key === 'registered')?.value, 92)
assert.equal(firstStageReport.metrics.find((metric) => metric.key === 'registered')?.previous, 85)
console.info(
  'Verified-discrepancy fixture passed: 1,035 + 47 = 1,082 across all stages; 85 + 7 = 92 for First timers.',
)

const stageSplit = allStageReport.breakdowns.find(
  (breakdown) => breakdown.tableKey === 'registrations',
)
assert.ok(stageSplit)
assert.deepEqual(stageSplit.rows, [
  { label: 'First timers', value: 7 },
  { label: 'Visitors', value: 2 },
  { label: 'Regulars', value: 5 },
  { label: 'Members', value: 33 },
])
assert.equal(
  stageSplit.rows.reduce((sum, row) => sum + row.value, 0),
  47,
)
assert.equal(
  firstStageReport.breakdowns
    .find((breakdown) => breakdown.tableKey === 'registrations')
    ?.rows.reduce((sum, row) => sum + row.value, 0),
  7,
)
assert.deepEqual(selectReportExport(allStageReport, 'registrations').breakdowns, [stageSplit])
assert.equal(selectReportExport(allStageReport, 'participants').breakdowns.length, 0)
assert.ok(
  allStageReport.tables
    .find((table) => table.key === 'registrations')
    ?.columns.includes('Membership stage'),
)
console.info(
  'Added-name stage breakdown passed: same filtered cohort, totals reconcile, scoped exports retain only the matching breakdown.',
)

const scopedFacts: Facts = {
  ...facts,
  members: [person('scope-a'), person('scope-b')],
  history: [],
  snapshots: [],
  captures: [],
  services: [service('scope-service-a', '2026-03-08'), service('scope-service-b', '2026-03-08')],
  visits: [
    { serviceId: 'scope-service-a', memberId: 'scope-a', date: '2026-03-08', typeId: 't' },
    { serviceId: 'scope-service-b', memberId: 'scope-b', date: '2026-03-08', typeId: 't' },
  ],
  registrations: [
    { memberId: 'scope-a', serviceId: 'scope-service-a', registeredAt: '2026-03-09T10:00:00Z' },
    { memberId: 'scope-b', serviceId: 'scope-service-b', registeredAt: '2026-03-08T10:00:00Z' },
  ],
}
const serviceFilters = {
  ...filters,
  mode: 'service' as const,
  serviceId: 'scope-service-a',
  from: '2026-03-08',
  to: '2026-03-08',
}
const scoped = buildChurchReport(scopedFacts, serviceFilters, 'overview', true)
assert.equal(scoped.metrics.find((m) => m.key === 'participants')?.value, 1)
assert.equal(
  scoped.metrics.find((m) => m.key === 'registrations')?.value,
  1,
  'Service registrations include explicit links entered after the service date',
)
assert.deepEqual(
  scoped.tables.find((table) => table.key === 'registrations')?.rows.map((row) => row.id),
  ['scope-a'],
)
assert.equal(scoped.tables.find((table) => table.key === 'services')?.rows.length, 1)
assert.equal(scoped.comparison, null)
const day = buildChurchReport(
  scopedFacts,
  { ...filters, mode: 'day', from: '2026-03-08', to: '2026-03-08' },
  'overview',
  true,
)
assert.equal(day.metrics.find((m) => m.key === 'participants')?.value, 2)
assert.equal(
  day.metrics.find((m) => m.key === 'registrations')?.value,
  1,
  'Day registrations use the registration date, across services',
)
assert.equal(day.comparison, null)
assert.equal(reportFilterSchema.safeParse({ ...filters, mode: 'day' }).success, false)
assert.equal(reportFilterSchema.safeParse({ ...filters, mode: 'service' }).success, false)
const missingLinks = buildChurchReport(
  { ...scopedFacts, registrations: [] },
  serviceFilters,
  'overview',
  true,
)
assert.equal(
  missingLinks.metrics.find((m) => m.key === 'registrations')?.value,
  null,
  'An old service without registration links must not claim a confirmed zero',
)
const recentEmpty = buildChurchReport(
  { ...scopedFacts, registrations: [], registrationTrackingStartedAt: '2026-01-01' },
  serviceFilters,
  'overview',
  true,
)
assert.equal(recentEmpty.metrics.find((m) => m.key === 'registrations')?.value, 0)
console.info(
  'Day/service/range contracts passed: one-service isolation, date versus explicit linkage, comparisons off, and unknown historical service data.',
)

const liveDay = buildChurchReport(
  {
    ...scopedFacts,
    services: scopedFacts.services.map((service) => ({ ...service, closed: false })),
  },
  { ...filters, mode: 'day', from: '2026-03-08', to: '2026-03-08' },
  'overview',
  true,
)
assert.equal(
  liveDay.metrics.find((metric) => metric.key === 'participants')?.value,
  2,
  'Day totals include marked attendance in open services',
)
assert.equal(
  liveDay.tables.find((table) => table.key === 'services')?.rows[0]?.cells.at(-1),
  null,
  'An open service does not imply absence',
)

const { filtersFromSearch } = await import('../src/components/reports/report-search')
const defaultView = filtersFromSearch({})
assert.equal(defaultView.mode, 'day')
assert.equal(defaultView.from, defaultView.to)
assert.equal(defaultView.compare, false)
assert.equal(
  filtersFromSearch({ mode: 'range', from: '2026-03-01', to: '2026-03-08', compare: true }).compare,
  false,
)
