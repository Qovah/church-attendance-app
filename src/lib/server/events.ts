import { createServerFn } from '@tanstack/react-start'
import { and, asc, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { churchEvents, eventRegistrations, members, groups, auditLog } from '@/db/schema'
import { can, type PermissionSet } from '@/lib/permission-catalog'
import { requirePermission } from '@/lib/server/middleware'
import { comparisonRange, reportFilterSchema } from '@/lib/reporting'

const dateInput = z.iso.date()
const rangeInput = reportFilterSchema

const eventInput = z.object({
  title: z.string().trim().min(1).max(160),
  eventDate: dateInput,
  status: z.enum(['planned', 'completed', 'cancelled']).default('planned'),
})
const eventIdInput = z.object({ eventId: z.string().uuid() })

async function eventReportData(range: { from: string; to: string }) {
  const rows = await db
    .select({
      id: churchEvents.id,
      title: churchEvents.title,
      eventDate: churchEvents.eventDate,
      status: churchEvents.status,
      registrations: sql<number>`count(${eventRegistrations.memberId})`.mapWith(Number),
      attended:
        sql<number>`count(*) filter (where ${eventRegistrations.status} = 'attended')`.mapWith(
          Number,
        ),
      cancelled:
        sql<number>`count(*) filter (where ${eventRegistrations.status} = 'cancelled')`.mapWith(
          Number,
        ),
    })
    .from(churchEvents)
    .leftJoin(eventRegistrations, eq(eventRegistrations.eventId, churchEvents.id))
    .where(and(gte(churchEvents.eventDate, range.from), lte(churchEvents.eventDate, range.to)))
    .groupBy(churchEvents.id)
    .orderBy(desc(churchEvents.eventDate), asc(churchEvents.title), asc(churchEvents.id))
  return rows
}

export const fetchEventReport = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => rangeInput.parse(data))
  .handler(async ({ data, context }) => ({
    evaluatedAt: new Date().toISOString(),
    rows: await eventReportData(data),
    comparison: comparisonRange(data),
    previousRows: comparisonRange(data)
      ? await eventReportData({ ...data, ...comparisonRange(data) })
      : [],
    canCreate: can(context.permissions, 'services.create'),
    canUpdate: can(context.permissions, 'services.update'),
    canRegister:
      can(context.permissions, 'attendance.create') && can(context.permissions, 'members.read'),
    canExport: can(context.permissions, 'reports.export'),
  }))

async function eventDetails(eventId: string, permissions: PermissionSet) {
  const [event] = await db.select().from(churchEvents).where(eq(churchEvents.id, eventId))
  if (!event) throw new Error('That event is no longer available.')
  const canSeeMembers = can(permissions, 'members.read')
  const registrations = canSeeMembers
    ? await db
        .select({
          memberId: eventRegistrations.memberId,
          displayName: members.displayName,
          status: eventRegistrations.status,
          registeredAt: eventRegistrations.registeredAt,
          attendedAt: eventRegistrations.attendedAt,
          cancelledAt: eventRegistrations.cancelledAt,
        })
        .from(eventRegistrations)
        .innerJoin(members, eq(members.id, eventRegistrations.memberId))
        .where(eq(eventRegistrations.eventId, eventId))
        .orderBy(asc(members.displayName), asc(members.id))
    : []
  return { event, registrations, canSeeMembers }
}

export const fetchEventDetails = createServerFn({ method: 'GET' })
  .middleware([requirePermission('reports.read')])
  .validator((data: unknown) => eventIdInput.parse(data))
  .handler(({ data, context }) => eventDetails(data.eventId, context.permissions))

export const fetchEventMemberChoices = createServerFn({ method: 'GET' })
  .middleware([requirePermission('members.read')])
  .handler(() =>
    db
      .select({
        id: members.id,
        name: members.displayName,
        cellName: groups.name,
        membershipStage: members.membershipStage,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .where(isNull(members.mergedIntoId))
      .orderBy(asc(members.displayName), asc(members.id)),
  )

export const createEvent = createServerFn({ method: 'POST' })
  .middleware([requirePermission('services.create')])
  .validator((data: unknown) => eventInput.parse(data))
  .handler(({ data, context }) =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .insert(churchEvents)
        .values({ ...data, createdBy: context.user.id })
        .returning({ id: churchEvents.id })
      if (!row) throw new Error('The event could not be created.')
      await tx.insert(auditLog).values({
        actorUserId: context.user.id,
        action: 'event.created',
        entityType: 'event',
        entityId: row.id,
        after: data,
      })
      return row
    }),
  )

export const updateEvent = createServerFn({ method: 'POST' })
  .middleware([requirePermission('services.update')])
  .validator((data: unknown) => eventInput.extend({ id: z.string().uuid() }).parse(data))
  .handler(({ data, context }) =>
    db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(churchEvents)
        .where(eq(churchEvents.id, data.id))
        .for('update')
      if (!before) throw new Error('That event is no longer available.')
      await tx
        .update(churchEvents)
        .set({
          title: data.title,
          eventDate: data.eventDate,
          status: data.status,
          updatedAt: new Date(),
        })
        .where(eq(churchEvents.id, data.id))
      await tx.insert(auditLog).values({
        actorUserId: context.user.id,
        action: 'event.updated',
        entityType: 'event',
        entityId: data.id,
        before: { title: before.title, eventDate: before.eventDate, status: before.status },
        after: data,
      })
      return { id: data.id }
    }),
  )

export const updateEventRegistration = createServerFn({ method: 'POST' })
  .middleware([requirePermission('attendance.create')])
  .validator((data: unknown) =>
    eventIdInput
      .extend({
        memberId: z.string().uuid(),
        status: z.enum(['registered', 'attended', 'cancelled']),
      })
      .parse(data),
  )
  .handler(({ data, context }) =>
    db.transaction(async (tx) => {
      if (!can(context.permissions, 'members.read'))
        throw new Error('Member access is required to register a person.')
      const [event] = await tx
        .select()
        .from(churchEvents)
        .where(eq(churchEvents.id, data.eventId))
        .for('update')
      if (!event) throw new Error('That event is no longer available.')
      if (event.status === 'cancelled')
        throw new Error('A cancelled event cannot receive registration changes. Reopen it first.')
      const [member] = await tx
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.id, data.memberId), isNull(members.mergedIntoId)))
        .for('update')
      if (!member)
        throw new Error('That member is no longer available. Select their current record.')
      const [before] = await tx
        .select()
        .from(eventRegistrations)
        .where(
          and(
            eq(eventRegistrations.eventId, data.eventId),
            eq(eventRegistrations.memberId, data.memberId),
          ),
        )
      if (before?.status === data.status) return { eventId: data.eventId }
      if (!before && data.status === 'cancelled')
        throw new Error('Register the person before cancelling their registration.')
      const now = new Date()
      const values = {
        status: data.status,
        attendedAt: data.status === 'attended' ? now : null,
        cancelledAt: data.status === 'cancelled' ? now : null,
        updatedAt: now,
      }
      await tx
        .insert(eventRegistrations)
        .values({ eventId: data.eventId, memberId: data.memberId, ...values })
        .onConflictDoUpdate({
          target: [eventRegistrations.eventId, eventRegistrations.memberId],
          set: values,
        })
      await tx.insert(auditLog).values({
        actorUserId: context.user.id,
        action: 'event.registration.updated',
        entityType: 'event',
        entityId: data.eventId,
        before: { memberId: data.memberId, status: before?.status ?? null },
        after: { memberId: data.memberId, status: data.status },
      })
      return { eventId: data.eventId }
    }),
  )

export const downloadEventReport = createServerFn({ method: 'POST' })
  .middleware([requirePermission('reports.export')])
  .validator((data: unknown) =>
    z
      .object({
        filters: reportFilterSchema,
        format: z.enum(['pdf', 'xlsx']),
        eventId: z.string().uuid().nullable().default(null),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    if (!can(context.permissions, 'reports.read'))
      throw new Error('Report access is required to export events.')
    const report = await eventReportData(data.filters)
    const selected = data.eventId ? report.filter((r) => r.id === data.eventId) : report
    if (data.eventId && selected.length === 0)
      throw new Error('Choose an event within this report period.')
    const detail = data.eventId ? await eventDetails(data.eventId, context.permissions) : null
    const columns =
      detail && detail.canSeeMembers
        ? ['Name', 'Status', 'Registered on']
        : ['Event', 'Date', 'Status', 'Registrations', 'Attended', 'Cancelled']
    const rows: (string | number)[][] =
      detail && detail.canSeeMembers
        ? detail.registrations.map((r) => [
            r.displayName,
            r.status,
            r.registeredAt.toISOString().slice(0, 10),
          ])
        : selected.map((r) => [
            r.title,
            r.eventDate,
            r.status,
            r.registrations,
            r.attended,
            r.cancelled,
          ])
    const title = detail ? `Event — ${detail.event.title}` : 'Events and programmes'
    const comparison = comparisonRange(data.filters)
    const previous = comparison ? await eventReportData(comparison) : []
    const notes = [
      `Comparison: ${comparison ? `${comparison.from} to ${comparison.to}; ${previous.length} events, ${previous.reduce((sum, row) => sum + row.registrations, 0)} registrations` : 'None'}.`,
      `Event dates: ${data.filters.from} to ${data.filters.to}. Registrations include subsequently cancelled registrations.`,
      'Attendance figures are provisional until the event is marked completed. Cancelled events are excluded from attendance totals.',
    ]
    let base64: string
    let mimeType: string
    if (data.format === 'pdf') {
      const { renderTablePdf } = await import('@/lib/server/pdf')
      const buffer = await renderTablePdf({
        title,
        subtitle: `${data.filters.from} to ${data.filters.to}`,
        notes,
        columns: columns.map((header, index) => ({ header, width: index === 0 ? '*' : 'auto' })),
        rows,
        generatedBy: context.user.name,
        emptyMessage: 'No records in the selected period.',
      })
      base64 = buffer.toString('base64')
      mimeType = 'application/pdf'
    } else {
      const { default: ExcelJS } = await import('exceljs/dist/exceljs.min.js')
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('Events')
      sheet.addRow([title])
      sheet.addRow([`${data.filters.from} to ${data.filters.to}`])
      notes.forEach((note) => sheet.addRow([note]))
      sheet.addRow(columns)
      rows.forEach((row) => sheet.addRow(row))
      sheet.columns.forEach((column, index) => {
        column.width = index === 0 ? 40 : 22
      })
      const buffer = await workbook.xlsx.writeBuffer()
      base64 = Buffer.from(buffer).toString('base64')
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    }
    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: 'report.exported',
      entityType: 'report_export',
      entityId: data.eventId ?? 'events',
      after: {
        report: 'events',
        from: data.filters.from,
        to: data.filters.to,
        format: data.format,
        rows: rows.length,
        includedNames: detail?.canSeeMembers ?? false,
      },
    })
    return {
      filename: `events-${data.filters.from}-${data.filters.to}.${data.format}`,
      base64,
      mimeType,
    }
  })
