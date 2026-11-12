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
