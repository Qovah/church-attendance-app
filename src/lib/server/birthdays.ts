/**
 * Birthday automation, as server functions.
 *
 * Every export here is a `createServerFn` or an `export type`, which is what
 * lets a route import it: Start replaces the module with a client stub
 * (CLAUDE.md §1). The job itself, its settings keys and its plain helpers live
 * in `src/lib/server/birthday-job.ts`, which must never be route-imported.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { birthdayGreetings, groups, members } from '@/db/schema'
import { smsProviderStatus } from '@/lib/sms'
import { recordAudit } from '@/lib/server/audit'
import {
  BIRTHDAY_CAP_DEFAULT,
  BIRTHDAY_CAP_KEY,
  BIRTHDAY_HOUR_DEFAULT,
  BIRTHDAY_HOUR_KEY,
  BIRTHDAY_ENABLED_KEY,
  BIRTHDAY_TEMPLATE_DEFAULT,
  BIRTHDAY_TEMPLATE_KEY,
  type BirthdayRunResult,
  birthdayMatches,
  ghanaToday,
  onRoll,
  runBirthdayGreetings,
} from '@/lib/server/birthday-job'
import { requirePermission } from '@/lib/server/middleware'
import { readSetting, writeSetting } from '@/lib/server/settings'

export type { BirthdayRunResult }

const runInput = z
  .object({
    on: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .default(null),
  })
  .default({ on: null })

/**
 * Send today's greetings now, by hand.
 *
 * Gated on `sms:send`, like every other path that spends SMS credits. Runs
 * with `force`, because pressing a button is a decision in a way that an
 * unattended cron is not.
 */
export const sendBirthdayGreetingsNow = createServerFn({ method: 'POST' })
  .middleware([requirePermission('sms.send')])
  .validator((data: unknown) => runInput.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<BirthdayRunResult> => {
    return runBirthdayGreetings({
      on: data.on ?? undefined,
      force: true,
      actorUserId: context.user.id,
    })
  })

export type BirthdayAutomationStatus = {
  enabled: boolean
  dailyCap: number
  /** Hour of the Accra day, 0-23. */
  sendHour: number
  template: string
  smsConfigured: boolean
  smsReason: string | null
  /** Whose birthday it is today, and whether they have already been greeted. */
  today: { id: string; displayName: string; cellName: string | null; greeted: boolean }[]
  /** Active members with an exact date — i.e. who this can ever reach. */
  withDate: number
  recent: {
    memberId: string
    displayName: string | null
    birthdayOn: string
    status: string
    error: string | null
  }[]
}

/** Everything the automation screen needs, in one round trip. */
export const fetchBirthdayAutomation = createServerFn({ method: 'GET' })
  .middleware([requirePermission('settings.read')])
  .handler(async (): Promise<BirthdayAutomationStatus> => {
    const on = ghanaToday()
    const year = Number(on.slice(0, 4))
    const status = smsProviderStatus()

    const [enabled, dailyCap, sendHour, template, todayRows, greetedRows, recent, [withDate]] =
      await Promise.all([
        readSetting<boolean>(BIRTHDAY_ENABLED_KEY, false),
        readSetting<number>(BIRTHDAY_CAP_KEY, BIRTHDAY_CAP_DEFAULT),
        readSetting<number>(BIRTHDAY_HOUR_KEY, BIRTHDAY_HOUR_DEFAULT),
        readSetting<string>(BIRTHDAY_TEMPLATE_KEY, BIRTHDAY_TEMPLATE_DEFAULT),
        db
          .select({
            id: members.id,
            displayName: members.displayName,
            cellName: groups.name,
          })
          .from(members)
          .leftJoin(groups, eq(groups.id, members.primaryCellId))
          .where(and(onRoll, isNotNull(members.birthDate), birthdayMatches(on))),
        db
          .select({ memberId: birthdayGreetings.memberId })
          .from(birthdayGreetings)
          .where(eq(birthdayGreetings.year, year)),
        db
          .select({
            memberId: birthdayGreetings.memberId,
            displayName: members.displayName,
            birthdayOn: birthdayGreetings.birthdayOn,
            status: birthdayGreetings.status,
            error: birthdayGreetings.error,
          })
          .from(birthdayGreetings)
          .leftJoin(members, eq(members.id, birthdayGreetings.memberId))
          .orderBy(desc(birthdayGreetings.sentAt))
          .limit(20),
        db
          .select({ value: sql<number>`count(*)::int` })
          .from(members)
          .where(and(onRoll, isNotNull(members.birthDate))),
      ])

    const greeted = new Set(greetedRows.map((g) => g.memberId))

    return {
      enabled,
      dailyCap,
      sendHour,
      template,
      smsConfigured: status.configured,
      smsReason: status.reason ?? null,
      today: todayRows.map((r) => ({ ...r, greeted: greeted.has(r.id) })),
      withDate: withDate?.value ?? 0,
      recent,
    }
  })

const settingsInput = z.object({
  enabled: z.boolean(),
  dailyCap: z.number().int().min(1).max(500),
  /** Accra hour, 0-23. The scheduler runs hourly and this picks which one. */
  sendHour: z.number().int().min(0).max(23),
  template: z.string().trim().min(10).max(480),
})

/**
 * Change the automation settings.
 *
 * `sms:send`, not `user:manage`: this decides whether ~900 people get
 * unattended text messages, which is a sending decision. Audited, including
 * the template — a greeting that went out with the wrong wording is something
 * somebody will want to date.
 */
export const setBirthdayAutomation = createServerFn({ method: 'POST' })
  .middleware([requirePermission('settings.update')])
  .validator((data: unknown) => settingsInput.parse(data))
  .handler(async ({ data, context }) => {
    const before = {
      enabled: await readSetting<boolean>(BIRTHDAY_ENABLED_KEY, false),
      dailyCap: await readSetting<number>(BIRTHDAY_CAP_KEY, BIRTHDAY_CAP_DEFAULT),
      sendHour: await readSetting<number>(BIRTHDAY_HOUR_KEY, BIRTHDAY_HOUR_DEFAULT),
      template: await readSetting<string>(BIRTHDAY_TEMPLATE_KEY, BIRTHDAY_TEMPLATE_DEFAULT),
    }

    await writeSetting(
      BIRTHDAY_ENABLED_KEY,
      data.enabled,
      context.user.id,
      'Whether the daily job sends birthday messages without being asked.',
    )
    await writeSetting(BIRTHDAY_CAP_KEY, data.dailyCap, context.user.id, 'Max greetings per day.')
    await writeSetting(
      BIRTHDAY_HOUR_KEY,
      data.sendHour,
      context.user.id,
      'Hour of the Accra day that birthday messages go out (0-23).',
    )
    await writeSetting(
      BIRTHDAY_TEMPLATE_KEY,
      data.template,
      context.user.id,
      'The birthday message. {firstname} is substituted.',
    )

    await recordAudit({
      actorUserId: context.user.id,
      action: 'settings.updated',
      entityType: 'setting',
      entityId: 'birthdays',
      before,
      after: data,
    })

    return { ok: true as const }
  })
