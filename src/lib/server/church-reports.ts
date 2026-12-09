import { selectReportExport } from '@/lib/reporting'
import { toCsv } from '@/lib/csv'
import { createServerFn } from '@tanstack/react-start'
import { and, asc, eq, gte, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import {
  attendance,
  auditLog,
  followUpTasks,
  groups,
  memberRegistrations,
  memberReportingHistory,
  members,
  serviceReportingCaptures,
  serviceRosterSnapshots,
  services,
  serviceTypes,
  user,
} from '@/db/schema'
import { can } from '@/lib/permission-catalog'
import {
  comparisonRange,
  reportAreas,
  reportFilterSchema,
  reportStageLabels,
  shiftDay,
} from '@/lib/reporting'
import { buildChurchReport, type ReportingFacts } from '@/lib/reporting/model'
import { recordAudit } from './audit'
import { requirePermission } from './middleware'

const input = reportFilterSchema.safeExtend({ area: z.enum(reportAreas) })
const exportInput = input.safeExtend({
  format: z.enum(['pdf', 'xlsx', 'csv']),
  tableKey: z.string().min(1).max(100).optional(),
})
const MAX_ROWS = 250_000

async function reportData(
  data: z.infer<typeof input>,
  context: { permissions: Parameters<typeof can>[0]; user: { id: string } },
) {
  if (data.mode === 'service' && !['overview', 'services'].includes(data.area))
    throw new Error('Choose Overview or Services and attendance for a service report.')
  if (data.mode === 'service' && data.serviceId) {
    const selected = await db.query.services.findFirst({
      where: eq(services.id, data.serviceId),
      columns: { serviceDate: true },
    })
    if (!selected) throw new Error('This service no longer exists.')
    data = {
      ...data,
      from: selected.serviceDate,
      to: selected.serviceDate,
      serviceTypeId: null,
      compare: false,
    }
  }
  const evaluatedAt = new Date().toISOString()
  const comparison = comparisonRange(data)
  const earliest = comparison && comparison.from < data.from ? comparison.from : data.from
  const latest = comparison && comparison.to > data.to ? comparison.to : data.to
  const canReadTasks = can(context.permissions, 'tasks.read')
  const facts = await db.transaction(
    async (tx) => {
      const memberRows = await tx
        .select({
          id: members.id,
          displayName: members.displayName,
          membershipStage: members.membershipStage,
          status: members.status,
          primaryCellId: members.primaryCellId,
          gender: members.gender,
          birthYear: members.birthYear,
          joinedAt: members.joinedAt,
          createdAt: members.createdAt,
          mergedIntoId: members.mergedIntoId,
          hasPhone: sql<boolean>`${members.phoneE164} is not null`,
          hasBirthday: sql<boolean>`${members.birthMonth} is not null and ${members.birthDay} is not null`,
        })
        .from(members)
        .limit(MAX_ROWS + 1)
      const history = await tx
        .select()
        .from(memberReportingHistory)
        .orderBy(asc(memberReportingHistory.effectiveAt))
        .limit(MAX_ROWS + 1)
      const serviceRows = await tx
        .select({
          id: services.id,
          date: services.serviceDate,
          typeId: services.serviceTypeId,
          typeName: serviceTypes.name,
          title: services.title,
          closed: sql<boolean>`${services.rollClosedAt} is not null`,
          submitted: sql<boolean>`${services.closureRequestedAt} is not null`,
          headcount: services.doorHeadcount,
          rosterSize: services.rosterSizeAtClose,
        })
        .from(services)
        .innerJoin(serviceTypes, eq(serviceTypes.id, services.serviceTypeId))
        .orderBy(asc(services.serviceDate))
        .limit(MAX_ROWS + 1)
      const visits = await tx
        .select({
          serviceId: attendance.serviceId,
          memberId: attendance.memberId,
          date: services.serviceDate,
          typeId: services.serviceTypeId,
        })
        .from(attendance)
        .innerJoin(services, eq(services.id, attendance.serviceId))
        .where(
          and(
            data.mode === 'service' || data.mode === 'day'
              ? undefined
              : sql`${services.rollClosedAt} is not null`,
            lte(services.serviceDate, evaluatedAt.slice(0, 10)),
            or(
              and(
                gte(services.serviceDate, data.from),
                lte(services.serviceDate, shiftDay(data.to, data.returnWeeks * 7)),
              ),
              comparison
                ? and(
                    gte(services.serviceDate, comparison.from),
                    lte(services.serviceDate, shiftDay(comparison.to, data.returnWeeks * 7)),
                  )
                : undefined,
            ),
          ),
        )
        .limit(MAX_ROWS + 1)
      const firstVisits = await tx
        .select({
          memberId: attendance.memberId,
          date: sql<string>`min(${services.serviceDate})::text`,
        })
        .from(attendance)
        .innerJoin(services, eq(services.id, attendance.serviceId))
        .where(
          and(
            sql`${services.rollClosedAt} is not null`,
            lte(services.serviceDate, evaluatedAt.slice(0, 10)),
          ),
        )
        .groupBy(attendance.memberId)
        .limit(MAX_ROWS + 1)
      const snapshots = await tx
        .select({
          serviceId: serviceRosterSnapshots.serviceId,
          memberId: serviceRosterSnapshots.memberId,
          eligible: serviceRosterSnapshots.eligible,
          present: serviceRosterSnapshots.present,
          membershipStage: serviceRosterSnapshots.membershipStage,
          status: serviceRosterSnapshots.status,
          cellId: serviceRosterSnapshots.cellId,
          cellName: serviceRosterSnapshots.cellName,
          gender: serviceRosterSnapshots.gender,
          birthYear: serviceRosterSnapshots.birthYear,
          historyKnown: serviceRosterSnapshots.historyKnown,
        })
        .from(serviceRosterSnapshots)
        .innerJoin(services, eq(services.id, serviceRosterSnapshots.serviceId))
        .where(and(gte(services.serviceDate, earliest), lte(services.serviceDate, latest)))
        .limit(MAX_ROWS + 1)
      const captures = await tx
        .select({
          serviceId: serviceReportingCaptures.serviceId,
          historyComplete: serviceReportingCaptures.historyComplete,
        })
        .from(serviceReportingCaptures)
        .limit(MAX_ROWS + 1)
      const registrations = await tx
        .select()
        .from(memberRegistrations)
        .limit(MAX_ROWS + 1)
      const groupRows = await tx
        .select({ id: groups.id, name: groups.name, isUnassignedBucket: groups.isUnassignedBucket })
        .from(groups)
        .where(eq(groups.type, 'cell'))
        .orderBy(asc(groups.name))
      const types = await tx
        .select({ id: serviceTypes.id, name: serviceTypes.name })
        .from(serviceTypes)
        .orderBy(asc(serviceTypes.sortOrder))
      const tasks = await (canReadTasks
        ? tx
            .select({
              id: followUpTasks.id,
              memberId: followUpTasks.memberId,
              title: followUpTasks.title,
              assignee: user.name,
              dueAt: followUpTasks.dueAt,
              createdAt: followUpTasks.createdAt,
              completedAt: followUpTasks.completedAt,
            })
            .from(followUpTasks)
            .leftJoin(user, eq(user.id, followUpTasks.assigneeUserId))
            .where(
              can(context.permissions, 'settings.update')
                ? undefined
                : or(
                    eq(followUpTasks.assigneeUserId, context.user.id),
                    eq(followUpTasks.createdBy, context.user.id),
                  ),
            )
            .limit(MAX_ROWS + 1)
        : [])
      const taskChanges = canReadTasks
        ? await tx
            .select({ id: auditLog.entityId, at: auditLog.at, after: auditLog.after })
            .from(auditLog)
            .innerJoin(followUpTasks, eq(auditLog.entityId, sql`${followUpTasks.id}::text`))
            .where(
              and(
                eq(auditLog.entityType, 'task'),
                eq(auditLog.action, 'task.updated'),
                can(context.permissions, 'settings.update')
                  ? undefined
                  : or(
                      eq(followUpTasks.assigneeUserId, context.user.id),
                      eq(followUpTasks.createdBy, context.user.id),
                    ),
              ),
            )
            .orderBy(asc(auditLog.at))
            .limit(MAX_ROWS + 1)
        : []
      for (const rows of [
        memberRows,
        firstVisits,
        history,
        serviceRows,
        visits,
        snapshots,
        captures,
        registrations,
        tasks,
        taskChanges,
      ])
        if (rows.length > MAX_ROWS)
          throw new Error(
            'This report exceeds the interactive reporting limit. Ask an administrator to prepare an archive report.',
          )
      return {
        members: memberRows.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
        history: history.map((h) => ({ ...h, effectiveAt: h.effectiveAt.toISOString() })),
        services: serviceRows,
        visits: [
          ...visits,
          ...firstVisits.map((v) => ({ ...v, serviceId: '__first_recorded__', typeId: '__all__' })),
        ],
        snapshots,
        captures,
        registrations: registrations.map((r) => ({
          ...r,
          registeredAt: r.registeredAt.toISOString(),
        })),
        tasks: tasks.map((t) => ({
          ...t,
          statusChanges: taskChanges
            .filter((change) => change.id === t.id)
            .flatMap((change) => {
              const parsed = z
                .object({ status: z.enum(['open', 'completed']) })
                .safeParse(change.after)
              return parsed.success
                ? [{ at: change.at.toISOString(), status: parsed.data.status }]
                : []
            }),
          assignee: t.assignee ?? 'Unassigned',
          dueAt: t.dueAt?.toISOString() ?? null,
          createdAt: t.createdAt.toISOString(),
          completedAt: t.completedAt?.toISOString() ?? null,
        })),
        registrationTrackingStartedAt: history
          .filter((row) => row.baseline)
          .map((row) => row.effectiveAt.toISOString())
          .sort()[0],
        options: {
          groups: groupRows,
          serviceTypes: types,
          services: serviceRows.map((service) => ({
            id: service.id,
            date: service.date,
            name: service.title ?? service.typeName,
            closed: service.closed,
            submitted: service.submitted,
          })),
        },
        evaluatedAt,
        canReadTasks,
      } satisfies ReportingFacts
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
  return buildChurchReport(facts, data, data.area, can(context.permissions, 'reports.export'))
}

export const fetchChurchReport = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => input.parse(data))
  .handler(({ data, context }) => reportData(data, context))

export const exportChurchReport = createServerFn({ method: 'POST' })
  .middleware([requirePermission('reports.read'), requirePermission('reports.export')])
  .validator((data: unknown) => exportInput.parse(data))
  .handler(async ({ data, context }) => {
    const report = selectReportExport(await reportData(data, context), data.tableKey)
    const selectedTable = data.tableKey ? report.tables[0] : undefined
    /*
     * Name the file after what is in it, starting with the gathering.
     *
     * Two reports generated for the same Sunday — Morning Glory and Hope
     * Secrets — used to differ only by the date in the name, so they collided
     * in the downloads folder and arrived as "report" and "report (1)". A
     * report that cannot be identified without opening it gets sent to the
     * wrong person eventually. The service name now leads, which is also what
     * sorts them usefully in a folder.
     */
    const selectedService = report.options.services?.find(
      (service) => service.id === report.filters.serviceId,
    )
    const serviceLabel =
      report.filters.mode === 'service' && selectedService
        ? selectedService.name
        : (report.options.serviceTypes.find((type) => type.id === data.serviceTypeId)?.name ?? null)
    const dateLabel =
      report.filters.from === report.filters.to
        ? report.filters.from
        : `${report.filters.from}-to-${report.filters.to}`
    const slug = (value: string) =>
      value
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, '-')
        .replaceAll(/^-|-$/g, '')
    const filename = `${[
      serviceLabel ? slug(serviceLabel) : `church-${data.area}`,
      data.tableKey ? slug(data.tableKey) : null,
      dateLabel,
    ]
      .filter(Boolean)
      .join('-')}.${data.format}`
    let buffer: Buffer
    const filterNotes = [
      `Period: ${report.filters.from} to ${report.filters.to}`,
      `Comparison: ${report.comparison ? `${report.comparison.from} to ${report.comparison.to}` : 'None'}`,
      `Service type: ${report.options.serviceTypes.find((t) => t.id === data.serviceTypeId)?.name ?? 'All'}`,
      `Group: ${report.options.groups.find((g) => g.id === data.groupId)?.name ?? 'All'}; stage: ${data.stage ? (reportStageLabels[data.stage] ?? data.stage) : 'All'}; return window: ${data.returnWeeks} weeks`,
      ...(report.filters.mode === 'service'
        ? [
            `Service: ${report.options.services?.find((service) => service.id === report.filters.serviceId)?.name ?? 'Selected service'}`,
          ]
        : []),
    ]
    if (data.format === 'pdf') {
      const { renderTablePdf } = await import('./pdf')
      buffer = await renderTablePdf({
        title: report.title,
        /* The gathering, then the date — the two things that identify it. */
        subtitle: [
          serviceLabel,
          report.filters.from === report.filters.to
            ? report.filters.from
            : `${report.filters.from} to ${report.filters.to}`,
        ]
          .filter(Boolean)
          .join(' · '),
        notes: [
          ...filterNotes,
          ...report.breakdowns
            .filter((breakdown) => breakdown.tableKey === 'registrations')
            .flatMap((breakdown) => [
              breakdown.title,
              ...breakdown.rows.map((row) => `${row.label}: ${row.value}`),
            ]),
          ...report.metrics.map(
            (m) =>
              `${m.label}: ${m.value ?? 'Not available'}${m.previous === null ? '' : ` (comparison ${m.previous})`}`,
          ),
        ],
        columns: selectedTable
          ? selectedTable.columns.map((header) => ({ header, width: '*' as const }))
          : [
              { header: 'Report section', width: 'auto' },
              { header: 'Record', width: '*' },
            ],
        rows: selectedTable
          ? selectedTable.rows.map((row) => row.cells.map((cell) => cell ?? 'Not recorded'))
          : report.tables.flatMap((t) =>
              t.rows.map((r) => [
                t.title,
                r.cells.map((c, i) => `${t.columns[i]}: ${c ?? 'Not recorded'}`).join(' · '),
              ]),
            ),
        generatedBy: context.user.name,
        emptyMessage: 'No records match these filters.',
      })
    } else if (data.format === 'csv') {
      const rows = selectedTable
        ? [
            selectedTable.columns,
            ...selectedTable.rows.map((row) =>
              row.cells.map((cell) => (cell === null ? null : String(cell))),
            ),
          ]
        : [
            ['Report section', 'Record'],
            ...report.tables.flatMap((table) =>
              table.rows.map((row) => [
                table.title,
                row.cells
                  .map((cell, index) => `${table.columns[index]}: ${cell ?? 'Not recorded'}`)
                  .join(' · '),
              ]),
            ),
          ]
      buffer = Buffer.from(toCsv(rows), 'utf8')
    } else {
      const { default: ExcelJS } = await import('exceljs/dist/exceljs.min.js')
      const workbook = new ExcelJS.Workbook()
      workbook.creator = context.user.name
      const summary = workbook.addWorksheet('Summary')
      summary.addRow([report.title])
      for (const note of filterNotes) summary.addRow([note])
      summary.addRow(['Metric', 'Selected period', 'Comparison period'])
      for (const metric of report.metrics)
        summary.addRow([metric.label, metric.value, metric.previous])
      for (const breakdown of report.breakdowns.filter(
        (breakdown) => breakdown.tableKey === 'registrations',
      )) {
        summary.addRow([])
        summary.addRow([breakdown.title])
        for (const row of breakdown.rows) summary.addRow([row.label, row.value])
      }
      summary.getColumn(1).width = 90
      for (const table of report.tables) {
        const sheet = workbook.addWorksheet(table.title.slice(0, 31))
        sheet.addRow(table.columns)
        for (const row of table.rows) sheet.addRow(row.cells)
        sheet.getRow(1).font = { bold: true }
        sheet.views = [{ state: 'frozen', ySplit: 1 }]
        sheet.columns.forEach((column) => {
          column.width = 28
        })
      }
      buffer = Buffer.from(await workbook.xlsx.writeBuffer())
    }
    await recordAudit({
      actorUserId: context.user.id,
      action: 'report.exported',
      entityType: 'report_export',
      entityId: data.area,
      after: {
        report: report.title,
        format: data.format,
        filters: report.filters,
        rows: report.tables.reduce((sum, t) => sum + t.rows.length, 0),
        includedPhoneNumbers: false,
      },
    })
    return { filename, base64: buffer.toString('base64'), byteLength: buffer.byteLength }
  })
