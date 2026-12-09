/** HTTP integration checks against the isolated preview seeded by demo-reporting.ts. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fromCrossJSON, toJSON } from 'seroval'
import { z } from 'zod'
import { toCsv } from '../src/lib/csv'
import { reportAreas } from '../src/lib/reporting'
const base = process.env.REPORT_TEST_BASE ?? 'http://localhost:3001'
const login = await fetch(`${base}/api/auth/sign-in/email`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify({ email: 'reports@example.invalid', password: 'Reporting-preview-2026' }),
})
assert.equal(login.status, 200)
const cookie = login.headers
  .getSetCookie()
  .map((c) => c.split(';')[0])
  .join('; ')
const today = new Date().toISOString().slice(0, 10)
const filters = {
  from: `${today.slice(0, 7)}-01`,
  to: today,
  compare: true,
  serviceTypeId: null,
  groupId: null,
  stage: null,
  returnWeeks: 4,
}
function url(file: string, name: string) {
  if (process.env.REPORT_TEST_BUILT === '1') {
    const manifest = readFileSync('.output/server/chunks/virtual/entry.mjs', 'utf8')
    const match = new RegExp(
      `"?([a-f0-9]{64})"?:\\{functionName:"${name}_createServerFn_handler"`,
    ).exec(manifest)
    assert.ok(match?.[1], `Built function missing: ${name}`)
    return `${base}/_serverFn/${match[1]}`
  }
  return `${base}/_serverFn/${Buffer.from(JSON.stringify({ file: `/src/lib/server/${file}.ts?tss-serverfn-split`, export: `${name}_createServerFn_handler` })).toString('base64url')}`
}
async function call(file: string, name: string, data: unknown, post = false, authenticated = true) {
  const headers: Record<string, string> = { 'x-tsr-serverFn': 'true', Origin: base }
  if (authenticated) headers.Cookie = cookie
  if (post) headers['Content-Type'] = 'application/json'
  const response = await fetch(
    url(file, name) +
      (post ? '' : `?payload=${encodeURIComponent(JSON.stringify(toJSON({ data })))}`),
    {
      method: post ? 'POST' : 'GET',
      headers,
      body: post ? JSON.stringify(toJSON({ data })) : undefined,
    },
  )
  const text = await response.text()
  if (!authenticated) return text
  assert.ok(response.ok, `${name}: ${text.slice(0, 250)}`)
  assert.ok(!text.includes('$TSR/Error'), `${name}: ${text.slice(0, 500)}`)
  const decoded: unknown = fromCrossJSON(JSON.parse(text), { refs: new Map() })
  return z.object({ result: z.unknown() }).parse(decoded).result
}
let assertions = 1
for (const area of reportAreas) {
  const result = await call('church-reports', 'fetchChurchReport', { ...filters, area })
  const report = z
    .object({
      area: z.string(),
      tables: z.array(
        z.object({
          columns: z.array(z.string()),
          rows: z.array(z.object({ cells: z.array(z.union([z.string(), z.number(), z.null()])) })),
        }),
      ),
      metrics: z.array(z.object({ key: z.string(), value: z.number().nullable() })),
    })
    .parse(result)
  const breakdowns = z
    .object({
      breakdowns: z.array(
        z.object({
          tableKey: z.string().optional(),
          rows: z.array(z.object({ label: z.string(), value: z.number() })),
        }),
      ),
    })
    .parse(result).breakdowns
  const registrationMetric = report.metrics.find((metric) => metric.key === 'registrations')
  if (registrationMetric) {
    const split = breakdowns.find((breakdown) => breakdown.tableKey === 'registrations')
    assert.ok(split)
    assert.equal(
      split.rows.reduce((sum, row) => sum + row.value, 0),
      registrationMetric.value,
    )
    assertions++
  }
  assert.equal(report.area, area)
  assertions++
  for (const table of report.tables)
    for (const row of table.rows) assert.equal(row.cells.length, table.columns.length)
  assertions++
  if (area === 'overview') {
    assert.equal(report.metrics.find((m) => m.key === 'registered')?.value, 24)
    assert.equal(report.metrics.find((m) => m.key === 'participants')?.value, 24)
    assertions += 2
  }
}
for (const format of ['pdf', 'xlsx']) {
  const result = await call(
    'church-reports',
    'exportChurchReport',
    { ...filters, area: 'overview', format },
    true,
  )
  const file = z.object({ base64: z.string(), byteLength: z.number() }).parse(result)
  const bytes = Buffer.from(file.base64, 'base64')
  assert.equal(bytes.length, file.byteLength)
  assert.equal(
    bytes.subarray(0, format === 'pdf' ? 4 : 2).toString(),
    format === 'pdf' ? '%PDF' : 'PK',
  )
  assertions += 2
}
const scopedReport = z
  .object({
    tables: z.array(
      z.object({
        key: z.string(),
        columns: z.array(z.string()),
        rows: z.array(z.object({ cells: z.array(z.union([z.string(), z.number(), z.null()])) })),
      }),
    ),
  })
  .parse(await call('church-reports', 'fetchChurchReport', { ...filters, area: 'overview' }))
const registrations = scopedReport.tables.find((table) => table.key === 'registrations')
assert.ok(registrations)
for (const format of ['csv', 'pdf', 'xlsx']) {
  const result = z
    .object({ filename: z.string(), base64: z.string() })
    .parse(
      await call(
        'church-reports',
        'exportChurchReport',
        { ...filters, area: 'overview', format, tableKey: 'registrations' },
        true,
      ),
    )
  assert.ok(result.filename.includes('-registrations-'))
  const bytes = Buffer.from(result.base64, 'base64')
  if (format === 'csv')
    assert.equal(
      bytes.toString('utf8'),
      toCsv([
        registrations.columns,
        ...registrations.rows.map((row) =>
          row.cells.map((cell) => (cell === null ? null : String(cell))),
        ),
      ]),
    )
  else
    assert.equal(
      bytes.subarray(0, format === 'pdf' ? 4 : 2).toString(),
      format === 'pdf' ? '%PDF' : 'PK',
    )
  assertions += 2
}
await assert.rejects(
  call(
    'church-reports',
    'exportChurchReport',
    { ...filters, area: 'overview', format: 'csv', tableKey: 'unavailable' },
    true,
  ),
)
assertions++
const serviceChoices = z
  .object({
    options: z.object({ services: z.array(z.object({ id: z.string(), date: z.string() })) }),
  })
  .parse(await call('church-reports', 'fetchChurchReport', { ...filters, area: 'overview' }))
  .options.services
const chosenService = serviceChoices[0]
assert.ok(chosenService)
const serviceScope = {
  ...filters,
  area: 'overview',
  mode: 'service',
  serviceId: chosenService.id,
  from: '2000-01-01',
  to: '2000-01-01',
}
const serviceReport = z
  .object({
    filters: z.object({ from: z.string(), to: z.string() }),
    comparison: z.null(),
    tables: z.array(z.object({ key: z.string(), rows: z.array(z.unknown()) })),
  })
  .parse(await call('church-reports', 'fetchChurchReport', serviceScope))
assert.equal(serviceReport.filters.from, chosenService.date)
assert.equal(serviceReport.filters.to, chosenService.date)
assert.equal(serviceReport.tables.find((table) => table.key === 'services')?.rows.length, 1)
const serviceCsv = z
  .object({ filename: z.string() })
  .parse(
    await call(
      'church-reports',
      'exportChurchReport',
      { ...serviceScope, format: 'csv', tableKey: 'registrations' },
      true,
    ),
  )
assert.ok(
  serviceCsv.filename.includes(chosenService.date),
  'Service exports use the actual service date',
)
await assert.rejects(
  call('church-reports', 'fetchChurchReport', {
    ...serviceScope,
    serviceId: '00000000-0000-4000-8000-000000000000',
  }),
)
assertions += 5
/*
 * The figures a pastor checks by subtraction.
 *
 * These exist because the reports shipped numbers that could not be reconciled
 * by hand: attendance counted once per person across a day, absence counted
 * per service against a roll snapshot, so "present + absent = the list" was
 * false whenever a Sunday held more than one service. The guarantee below is
 * the whole point of that work, so it is asserted over HTTP rather than
 * trusted.
 */
const reconciliation = z
  .object({
    metrics: z.array(z.object({ key: z.string(), value: z.number().nullable() })),
    tables: z.array(
      z.object({
        key: z.string(),
        columns: z.array(z.string()),
        rows: z.array(
          z.object({
            id: z.string(),
            cells: z.array(z.union([z.string(), z.number(), z.null()])),
          }),
        ),
      }),
    ),
    notes: z.array(z.string()),
  })
  .parse(await call('church-reports', 'fetchChurchReport', serviceScope))
const value = (key: string) => reconciliation.metrics.find((m) => m.key === key)?.value
const rowsOf = (key: string) => reconciliation.tables.find((table) => table.key === key)?.rows ?? []
const idsOf = (key: string) => new Set(rowsOf(key).map((row) => row.id))
const onTheList = idsOf('population')
const attended = idsOf('participants')
const absent = idsOf('absentees')
/*
 * The absentee list is exactly the list minus whoever attended.
 *
 * Stated over ids rather than over the headline counts because the two can
 * legitimately differ by the people marked present who are NOT on the list for
 * this selection — someone whose profile was created after the service date,
 * which this fixture contains and a backfilled Sunday produces in real life.
 * The report says so in a note instead of hiding it; what must never drift is
 * the set arithmetic below.
 */
assert.equal(absent.size, value('absent'), 'the absentee list matches its count')
assert.equal(rowsOf('participants').length, value('participants'), 'the list matches its count')
assert.equal(onTheList.size, value('registered'), 'the people list matches its count')
assert.ok(
  [...absent].every((id) => onTheList.has(id) && !attended.has(id)),
  'every absentee is on the list and did not attend',
)
assert.equal(
  [...onTheList].filter((id) => attended.has(id)).length + absent.size,
  value('registered'),
  'present + absent must equal the names on the list',
)
assert.ok(
  [...onTheList].every((id) => attended.has(id) || absent.has(id)),
  'everyone on the list is either present or absent',
)
/* One service: the per-person service tally would read 1 for everyone. */
assert.deepEqual(
  reconciliation.tables.find((table) => table.key === 'participants')?.columns,
  ['Name'],
  'a single-service report carries no services-attended column',
)
/* Alphabetical, so a reader can find a name in a printed list. */
for (const key of ['participants', 'absentees', 'population']) {
  const names = rowsOf(key).map((row) => String(row.cells[0]))
  assert.deepEqual(
    names,
    names.toSorted((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    `${key} is in alphabetical order`,
  )
}
assertions += 7
/*
 * "All stages except visitors" — a stage filter that names what to leave out.
 * Asserted against the unfiltered report so a filter that silently matched
 * nothing, or everything, cannot pass.
 */
const everyStage = z
  .object({
    tables: z.array(
      z.object({
        key: z.string(),
        columns: z.array(z.string()),
        rows: z.array(z.object({ cells: z.array(z.union([z.string(), z.number(), z.null()])) })),
      }),
    ),
  })
  .parse(await call('church-reports', 'fetchChurchReport', { ...serviceScope, stage: null }))
const withoutVisitors = z
  .object({
    tables: z.array(
      z.object({
        key: z.string(),
        columns: z.array(z.string()),
        rows: z.array(z.object({ cells: z.array(z.union([z.string(), z.number(), z.null()])) })),
      }),
    ),
  })
  .parse(
    await call('church-reports', 'fetchChurchReport', { ...serviceScope, stage: 'not_visitor' }),
  )
const stageColumn = (report: typeof everyStage, key: string) => {
  const found = report.tables.find((table) => table.key === key)
  const index = found?.columns.indexOf('Membership stage') ?? -1
  return index < 0 ? [] : (found?.rows.map((row) => String(row.cells[index])) ?? [])
}
assert.ok(
  stageColumn(everyStage, 'population').includes('visitor'),
  'the fixture must contain visitors for this check to mean anything',
)
assert.ok(
  !stageColumn(withoutVisitors, 'population').includes('visitor'),
  'the except-visitors filter leaves no visitor on the list',
)
assert.ok(
  stageColumn(withoutVisitors, 'population').length > 0 &&
    stageColumn(withoutVisitors, 'population').length <
      stageColumn(everyStage, 'population').length,
  'the except-visitors filter removes some people, not all and not none',
)
assertions += 3
/* Several services in scope: the tally returns, and says what it is out of. */
const multi = z
  .object({
    tables: z.array(z.object({ key: z.string(), columns: z.array(z.string()) })),
    metrics: z.array(z.object({ key: z.string(), value: z.number().nullable() })),
  })
  .parse(await call('church-reports', 'fetchChurchReport', { ...filters, area: 'overview' }))
const multiColumns = multi.tables.find((table) => table.key === 'participants')?.columns ?? []
const servicesInScope = multi.tables.find((table) => table.key === 'services')
assert.ok(servicesInScope, 'the period report lists its services')
if ((multi.metrics.find((m) => m.key === 'participants')?.value ?? 0) > 0)
  assert.ok(
    multiColumns.length === 1 || /^Services attended \(of \d+\)$/.test(multiColumns[1] ?? ''),
    `unexpected attendance columns: ${multiColumns.join(', ')}`,
  )
assertions += 2
/* An export names the gathering it covers, so two on one Sunday cannot collide. */
const namedExport = z
  .object({ filename: z.string() })
  .parse(
    await call(
      'church-reports',
      'exportChurchReport',
      { ...serviceScope, format: 'csv', tableKey: 'participants' },
      true,
    ),
  )
assert.ok(
  namedExport.filename.includes('preview-sunday-service'),
  `export filename must name the service: ${namedExport.filename}`,
)
assert.ok(namedExport.filename.includes(chosenService.date))
assertions += 2
const denied = await call(
  'church-reports',
  'fetchChurchReport',
  { ...filters, area: 'overview' },
  false,
  false,
)
assert.ok(typeof denied === 'string' && /signed in|UNAUTHENTICATED/.test(denied))
assertions++
const events = await call('events', 'fetchEventReport', filters)
assert.ok(z.object({ rows: z.array(z.unknown()) }).parse(events).rows.length > 0)
assertions++
for (const format of ['pdf', 'xlsx']) {
  const result = await call('events', 'downloadEventReport', { filters, format }, true)
  const file = z.object({ base64: z.string() }).parse(result)
  assert.equal(
    Buffer.from(file.base64, 'base64')
      .subarray(0, format === 'pdf' ? 4 : 2)
      .toString(),
    format === 'pdf' ? '%PDF' : 'PK',
  )
  assertions++
}
console.info(`Church report HTTP checks passed (${assertions} assertions plus all table shapes).`)
