import { createServerFn } from '@tanstack/react-start'
import { and, asc, eq, isNull, ne } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { attendance, groups, members, services } from '@/db/schema'
import { analyseAttendanceNames } from '@/lib/attendance-intake'
import { can } from '@/lib/permission-catalog'
import { extractPeople } from './member-ai-import'
import { csvToTable, workbookToTable } from './member-import'
import { ForbiddenError, requirePermission } from './middleware'

const input = z
  .object({
    serviceId: z.string().uuid(),
    text: z.string().trim().max(60_000).default(''),
    files: z
      .array(
        z.object({
          filename: z.string().min(1).max(260),
          mediaType: z.enum([
            'image/png',
            'image/jpeg',
            'image/webp',
            'image/gif',
            'application/pdf',
            'text/csv',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          ]),
          content: z
            .string()
            .min(1)
            .max(6 * 1024 * 1024),
        }),
      )
      .max(8)
      .default([]),
  })
  .refine((data) => data.text.length > 0 || data.files.length > 0, 'Paste a list or attach a file.')
  .refine(
    (data) => data.files.reduce((sum, file) => sum + file.content.length, 0) <= 6 * 1024 * 1024,
    'Attachments together must be under 4.5 MB.',
  )

/** Ephemeral review: uploads and extracted drafts are not stored. The roster never goes to the AI. */
export const ingestAttendanceList = createServerFn({ method: 'POST' })
  .middleware([requirePermission('members.import_ai')])
  .validator((data: unknown) => input.parse(data))
  .handler(async ({ data, context }) => {
    if (!can(context.permissions, 'attendance.create'))
      throw new ForbiddenError('attendance.create')
    const service = await db.query.services.findFirst({ where: eq(services.id, data.serviceId) })
    if (!service || service.rollClosedAt || service.closureRequestedAt)
      throw new Error('Choose an open service before reading attendance.')
    const files = []
    const text = [data.text]
    for (const file of data.files) {
      const bytes = Buffer.from(file.content, 'base64')
      if (!bytes.length) throw new Error(`“${file.filename}” is empty.`)
      if (
        file.mediaType === 'text/csv' ||
        file.mediaType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      ) {
        const table =
          file.mediaType === 'text/csv'
            ? csvToTable(bytes.toString('utf8'))
            : await workbookToTable(bytes)
        if (table.length > 1500)
          throw new Error('Split spreadsheets into batches of at most 1,499 people plus a header.')
        text.push(
          `Spreadsheet ${file.filename}, rows with tab-separated columns:\n${table.map((row) => row.join('\t')).join('\n')}`,
        )
      } else
        files.push({
          filename: file.filename,
          mediaType: file.mediaType,
          data: new Uint8Array(bytes),
        })
    }
    if (text.join('\n').length > 60_000)
      throw new Error('Split this material into smaller batches of at most 60,000 text characters.')
    const extracted = await extractPeople({ text: text.join('\n'), files }, 'attendance')
    if (extracted.people.length > 500)
      throw new Error('Read at most 500 people at once. Split this list into smaller batches.')
    const roster = await db
      .select({
        id: members.id,
        displayName: members.displayName,
        membershipStage: members.membershipStage,
        cellName: groups.name,
        presentId: attendance.id,
      })
      .from(members)
      .leftJoin(groups, eq(groups.id, members.primaryCellId))
      .leftJoin(
        attendance,
        and(eq(attendance.memberId, members.id), eq(attendance.serviceId, data.serviceId)),
      )
      .where(and(isNull(members.mergedIntoId), ne(members.status, 'deceased')))
      .orderBy(asc(members.displayName))
    const candidates = roster.map(({ presentId, ...member }) => ({
      ...member,
      present: presentId !== null,
    }))
    const matches = analyseAttendanceNames(
      extracted.people.map((person) => person.name),
      candidates,
      extracted.people.map((person) => person.needsAttendanceReview === true),
    )
    return {
      rows: extracted.people.map((person, index) => ({ person, match: matches[index] })),
      roster: candidates,
      notes: extracted.notes,
      model: extracted.model,
    }
  })
