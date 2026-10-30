/**
 * The kinds of gathering the church holds — CRUD.
 *
 * `service_types` was always a table rather than an enum, but until now it
 * could only be populated by `pnpm db:seed`, which left the attendance screen
 * telling people "an administrator needs to add them first" with no screen on
 * which to do it. This module is that screen's server half.
 *
 * Two things here are riskier than they look, and both come from the same root:
 * a service type is not a label, it is a *denominator*.
 *
 *  1. `countsTowardAbsenceStreak` decides who the church chases. Absence is
 *     derived, never stored (ARCHITECTURE.md §4.1), so flipping this does not
 *     change today's figures going forward — it silently rewrites the whole
 *     follow-up list, backwards, the instant it is saved. Switch it on for
 *     Prayer Meeting and every member who has simply never attended prayer
 *     meetings becomes a pastoral emergency. It therefore gets its own server
 *     function and its own confirmation rather than riding along in a rename
 *     dialog, and the function reports how much history it is about to
 *     reinterpret so the warning can be specific instead of vague.
 *
 *  2. Deleting a type would orphan every gathering ever held under it. The FK
 *     is `ON DELETE RESTRICT`, so Postgres would refuse anyway; this refuses
 *     first, in a sentence a church secretary can act on, and points at
 *     archiving instead.
 *
 * Renaming, by contrast, is safe and retroactive on purpose: services point at
 * the type by id, so correcting "Frist Service" fixes every report that ever
 * mentioned it.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, count, eq, isNotNull, isNull, max, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { auditLog, serviceTypes, services } from '@/db/schema'
import type { ServiceCadence } from '@/lib/dates'
import { requireCapability } from './middleware'

export type ServiceTypeRow = {
  id: string
  name: string
  /** 0 = Sunday, matching JS `getDay()`. Null means "no fixed day". */
  dayOfWeek: number | null
  /** `HH:MM` for an `<input type="time">`, or null. */
  defaultStartTime: string | null
  cadence: ServiceCadence
  /** 1-4, or -1 for "last". Only meaningful when `cadence` is `monthly`. */
  weekOfMonth: number | null
  countsTowardAbsenceStreak: boolean
  isActive: boolean
  sortOrder: number
  /** Gatherings ever held under this type. Non-zero blocks deletion. */
  serviceCount: number
  /** Closed gatherings — the ones that already feed absence. */
  closedCount: number
  /** Still open, i.e. somebody may be part-way through marking one. */
  openCount: number
  /** `YYYY-MM-DD` of the most recent gathering, or null if never held. */
  lastHeld: string | null
}

export const fetchServiceTypes = createServerFn({ method: 'GET' })
  .middleware([requireCapability('service:manage')])
  .handler(async (): Promise<{ types: ServiceTypeRow[] }> => {
    /*
     * A left join and GROUP BY rather than correlated subqueries, which is not
     * a style preference — the subquery version is silently wrong.
     *
     * Drizzle only qualifies column names with their table when the query has
     * a join. Without one, `sql\`... where ${services.serviceTypeId} =
     * ${serviceTypes.id}\`` renders as `where "service_type_id" = "id"`, and
     * inside the subquery both of those resolve to the *inner* `services`
     * row. The comparison becomes `services.service_type_id = services.id`,
     * which is never true, so every count comes back 0 with no error. The
     * identical pattern in groups.ts is correct only because that query
     * happens to have a `leftJoin` forcing qualification.
     *
     * `count(services.id)` rather than `count(*)` because a left join gives a
     * type with no gatherings one all-null row, which `count(*)` would report
     * as 1. Counting a non-null column gives the 0 that type deserves.
     *
     * `closedCount` is the number that matters for the absence warning: an
     * open roll contributes nothing to a streak yet, because absence needs
     * `roll_closed_at` to distinguish "did not come" from "nobody marked".
     */
    const rows = await db
      .select({
        id: serviceTypes.id,
        name: serviceTypes.name,
        dayOfWeek: serviceTypes.dayOfWeek,
        defaultStartTime: serviceTypes.defaultStartTime,
        cadence: serviceTypes.cadence,
        weekOfMonth: serviceTypes.weekOfMonth,
        countsTowardAbsenceStreak: serviceTypes.countsTowardAbsenceStreak,
        isActive: serviceTypes.isActive,
        sortOrder: serviceTypes.sortOrder,
        serviceCount: sql<number>`count(${services.id})`.mapWith(Number),
        closedCount: sql<number>`count(${services.rollClosedAt})`.mapWith(Number),
        openCount: sql<number>`
          count(${services.id}) - count(${services.rollClosedAt})
        `.mapWith(Number),
        lastHeld: sql<string | null>`max(${services.serviceDate})`,
      })
      .from(serviceTypes)
      .leftJoin(services, eq(services.serviceTypeId, serviceTypes.id))
      .groupBy(serviceTypes.id)
      .orderBy(asc(serviceTypes.sortOrder), asc(serviceTypes.name))

    return {
      types: rows.map((r) => ({
        ...r,
        // Postgres `time` comes back as `HH:MM:SS`; the input wants `HH:MM`.
        defaultStartTime: r.defaultStartTime ? r.defaultStartTime.slice(0, 5) : null,
      })),
    }
  })

const nameSchema = z
  .string()
  .trim()
  .min(2, 'Give this kind of service a name.')
  .max(60, 'That name is too long to fit on the attendance button.')

/**
 * `<input type="time">` yields `HH:MM`; Postgres `time` wants seconds. An
 * empty string is how a cleared time input reports itself, and means "no
 * fixed time" rather than midnight.
 */
const timeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 07:30.')
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null))

const dayOfWeekSchema = z.number().int().min(0).max(6).nullable().optional()

const cadenceSchema = z.enum(['weekly', 'monthly', 'occasional']).default('weekly')

/** 1-4, or -1 for "last". 5 is deliberately not accepted — see the schema. */
const weekOfMonthSchema = z
  .number()
  .int()
  .refine((n) => n === -1 || (n >= 1 && n <= 4), 'Pick first, second, third, fourth or last.')
  .nullable()
  .optional()

/**
 * `weekOfMonth` only means anything for a monthly cadence, so it is dropped
 * rather than stored alongside a weekly or occasional one. Keeping it would
 * leave a value that no screen reads and that silently reappears if the
 * cadence is ever switched back, describing a schedule nobody chose.
 */
function normaliseCadence(input: {
  cadence: ServiceCadence
  weekOfMonth?: number | null
  dayOfWeek?: number | null
}): { cadence: ServiceCadence; weekOfMonth: number | null; dayOfWeek: number | null } {
  const dayOfWeek = input.cadence === 'occasional' ? null : (input.dayOfWeek ?? null)
  return {
    cadence: input.cadence,
    dayOfWeek,
    weekOfMonth:
      input.cadence === 'monthly' && dayOfWeek !== null ? (input.weekOfMonth ?? null) : null,
  }
}

const createInput = z.object({
  name: nameSchema,
  dayOfWeek: dayOfWeekSchema,
  defaultStartTime: timeSchema,
  cadence: cadenceSchema,
  weekOfMonth: weekOfMonthSchema,
  countsTowardAbsenceStreak: z.boolean().default(false),
})

/**
 * Add a kind of gathering.
 *
 * `countsTowardAbsenceStreak` defaults to **false** here, the opposite of the
 * column default. A new type has no history, so switching it on later is a
 * deliberate act with a visible warning; having it on from birth means the
 * first few weeks quietly flag everybody who hasn't yet been to a gathering
 * nobody knew existed. Opt in, don't opt out.
 */
export const createServiceType = createServerFn({ method: 'POST' })
  .middleware([requireCapability('service:manage')])
  .validator((data: unknown) => createInput.parse(data))
  .handler(async ({ data, context }) => {
    const clash = await db.query.serviceTypes.findFirst({
      where: eq(serviceTypes.name, data.name),
    })
    if (clash) {
      throw new Error(
        `There is already a kind of service called "${data.name}".` +
          (clash.isActive ? '' : ' It is archived — restore it instead of adding a second one.'),
      )
    }

    // Append to the end of the attendance list rather than fighting over 0.
    const [{ value: highest } = { value: null }] = await db
      .select({ value: max(serviceTypes.sortOrder) })
      .from(serviceTypes)

    const [created] = await db
      .insert(serviceTypes)
      .values({
        name: data.name,
        ...normaliseCadence(data),
        defaultStartTime: data.defaultStartTime ? `${data.defaultStartTime}:00` : null,
        countsTowardAbsenceStreak: data.countsTowardAbsenceStreak,
        sortOrder: (highest ?? 0) + 1,
      })
      .returning({ id: serviceTypes.id })

    if (!created) throw new Error('Could not add that kind of service.')

    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: 'service_type.created',
      entityType: 'service_type',
      entityId: created.id,
      after: {
        name: data.name,
        ...normaliseCadence(data),
        defaultStartTime: data.defaultStartTime ?? null,
        countsTowardAbsenceStreak: data.countsTowardAbsenceStreak,
      },
    })

    return { id: created.id, name: data.name }
  })

const updateInput = z.object({
  id: z.string().uuid(),
  name: nameSchema,
  dayOfWeek: dayOfWeekSchema,
  defaultStartTime: timeSchema,
  cadence: cadenceSchema,
  weekOfMonth: weekOfMonthSchema,
})

/**
 * Rename or re-schedule.
 *
 * Note what is absent: `countsTowardAbsenceStreak` is handled by
 * `setAbsenceCounting` instead. A rename is cosmetic and a day change is a
 * hint for the date picker, but that flag moves people on and off the
 * follow-up list — it should never be something you change by accident while
 * fixing a typo.
 */
export const updateServiceType = createServerFn({ method: 'POST' })
  .middleware([requireCapability('service:manage')])
  .validator((data: unknown) => updateInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.serviceTypes.findFirst({
      where: eq(serviceTypes.id, data.id),
    })
    if (!existing) throw new Error('That kind of service no longer exists.')

    const clash = await db.query.serviceTypes.findFirst({
      where: and(eq(serviceTypes.name, data.name), ne(serviceTypes.id, data.id)),
    })
    if (clash) throw new Error(`There is already a kind of service called "${data.name}".`)

    await db
      .update(serviceTypes)
      .set({
        name: data.name,
        ...normaliseCadence(data),
        defaultStartTime: data.defaultStartTime ? `${data.defaultStartTime}:00` : null,
      })
      .where(eq(serviceTypes.id, data.id))

    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: 'service_type.updated',
      entityType: 'service_type',
      entityId: data.id,
      before: {
        name: existing.name,
        dayOfWeek: existing.dayOfWeek,
        cadence: existing.cadence,
        weekOfMonth: existing.weekOfMonth,
        defaultStartTime: existing.defaultStartTime,
      },
      after: {
        name: data.name,
        ...normaliseCadence(data),
        defaultStartTime: data.defaultStartTime ?? null,
      },
    })

    return { ok: true as const }
  })

const absenceInput = z.object({
  id: z.string().uuid(),
  countsTowardAbsenceStreak: z.boolean(),
})

/**
 * Decide whether missing this gathering counts toward the follow-up streak.
 *
 * Its own function, because it is the only setting on this screen that edits
 * the *past*. Everything the watchlist reports is computed on read from
 * `counts_toward_absence_streak` joined against every closed service ever
 * held, so this takes effect retroactively and immediately — there is no
 * recalculation job to wait for and no way to scope it to "from today on"
 * without storing absence, which §4.1 deliberately does not do.
 */
export const setAbsenceCounting = createServerFn({ method: 'POST' })
  .middleware([requireCapability('service:manage')])
  .validator((data: unknown) => absenceInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.serviceTypes.findFirst({
      where: eq(serviceTypes.id, data.id),
    })
    if (!existing) throw new Error('That kind of service no longer exists.')

    const [affected] = await db
      .select({ value: count() })
      .from(services)
      .where(and(eq(services.serviceTypeId, data.id), isNotNull(services.rollClosedAt)))

    await db
      .update(serviceTypes)
      .set({ countsTowardAbsenceStreak: data.countsTowardAbsenceStreak })
      .where(eq(serviceTypes.id, data.id))

    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: data.countsTowardAbsenceStreak
        ? 'service_type.absence_counting_enabled'
        : 'service_type.absence_counting_disabled',
      entityType: 'service_type',
      entityId: data.id,
      before: { countsTowardAbsenceStreak: existing.countsTowardAbsenceStreak },
      after: {
        countsTowardAbsenceStreak: data.countsTowardAbsenceStreak,
        /* Recorded because this is the number that makes the change
         * explicable six months later, when somebody asks why the watchlist
         * changed shape overnight. */
        closedServicesReinterpreted: Number(affected?.value ?? 0),
      },
    })

    return { ok: true as const, closedCount: Number(affected?.value ?? 0) }
  })

const setActiveInput = z.object({ id: z.string().uuid(), isActive: z.boolean() })

/**
 * Archive or restore.
 *
 * The safe alternative to deleting, and almost always what someone means when
 * the schedule changes: the type stops being offered on the attendance screen,
 * every gathering ever held under it stays exactly as it was, and the reports
 * still name it. Archiving does *not* stop it counting toward absence — a
 * service the church genuinely held and closed is still a service members were
 * expected at, so rewriting that history is a separate, explicit decision.
 */
export const setServiceTypeActive = createServerFn({ method: 'POST' })
  .middleware([requireCapability('service:manage')])
  .validator((data: unknown) => setActiveInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.serviceTypes.findFirst({
      where: eq(serviceTypes.id, data.id),
    })
    if (!existing) throw new Error('That kind of service no longer exists.')

    if (!data.isActive) {
      /*
       * An unclosed roll is somebody's half-finished work. Archiving the type
       * removes the route to it from the attendance screen, so the roll would
       * sit open forever and — because absence needs a close — never count.
       */
      const [openRolls] = await db
        .select({ value: count() })
        .from(services)
        .where(and(eq(services.serviceTypeId, data.id), isNull(services.rollClosedAt)))

      const openCount = Number(openRolls?.value ?? 0)
      if (openCount > 0) {
        throw new Error(
          `${existing.name} still has ${openCount} ${openCount === 1 ? 'roll' : 'rolls'} open. ` +
            'Close them first, otherwise nobody will be counted for those dates.',
        )
      }

      const [remaining] = await db
        .select({ value: count() })
        .from(serviceTypes)
        .where(and(eq(serviceTypes.isActive, true), ne(serviceTypes.id, data.id)))

      if (Number(remaining?.value ?? 0) === 0) {
        throw new Error(
          `${existing.name} is the only kind of service left. ` +
            'Archiving it would leave nothing to mark attendance against — add another one first.',
        )
      }
    }

    await db
      .update(serviceTypes)
      .set({ isActive: data.isActive })
      .where(eq(serviceTypes.id, data.id))

    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: data.isActive ? 'service_type.restored' : 'service_type.archived',
      entityType: 'service_type',
      entityId: data.id,
      before: { isActive: existing.isActive },
      after: { isActive: data.isActive },
    })

    return { ok: true as const }
  })

const deleteInput = z.object({ id: z.string().uuid() })

/**
 * Permanent delete, allowed only for a type nothing was ever held under.
 *
 * This exists for the type created by a typo, not for a schedule change. Once
 * a single gathering has been held the type is part of the attendance record
 * and archiving is the only honest option — deleting it would take real
 * historical figures with it.
 */
export const deleteServiceType = createServerFn({ method: 'POST' })
  .middleware([requireCapability('service:manage')])
  .validator((data: unknown) => deleteInput.parse(data))
  .handler(async ({ data, context }) => {
    const existing = await db.query.serviceTypes.findFirst({
      where: eq(serviceTypes.id, data.id),
    })
    if (!existing) throw new Error('That kind of service no longer exists.')

    const [held] = await db
      .select({ value: count() })
      .from(services)
      .where(eq(services.serviceTypeId, data.id))

    const heldCount = Number(held?.value ?? 0)
    if (heldCount > 0) {
      throw new Error(
        `${existing.name} has ${heldCount} ${heldCount === 1 ? 'gathering' : 'gatherings'} on record. ` +
          'Deleting it would delete that attendance history too, so archive it instead — ' +
          'it will stop being offered on the attendance screen but the figures stay.',
      )
    }

    await db.delete(serviceTypes).where(eq(serviceTypes.id, data.id))

    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: 'service_type.deleted',
      entityType: 'service_type',
      entityId: data.id,
      before: {
        name: existing.name,
        dayOfWeek: existing.dayOfWeek,
        cadence: existing.cadence,
        countsTowardAbsenceStreak: existing.countsTowardAbsenceStreak,
      },
    })

    return { ok: true as const, name: existing.name }
  })

const reorderInput = z.object({
  id: z.string().uuid(),
  direction: z.enum(['up', 'down']),
})

/**
 * Nudge a type up or down the attendance screen's list.
 *
 * Buttons rather than an editable "sort order" number, and a full renumber
 * rather than a swap. The seeded rows are 1-4 but the check harnesses insert
 * types at 90-99 and anything created before this screen existed sits at the
 * column default of 0, so duplicate and sparse orders are both normal. Writing
 * the whole list back as 1..n on every nudge means the order a user sees is
 * always the order that is stored, whatever state it started in.
 */
export const reorderServiceType = createServerFn({ method: 'POST' })
  .middleware([requireCapability('service:manage')])
  .validator((data: unknown) => reorderInput.parse(data))
  .handler(async ({ data, context }) => {
    const current = await db
      .select({ id: serviceTypes.id, name: serviceTypes.name })
      .from(serviceTypes)
      .orderBy(asc(serviceTypes.sortOrder), asc(serviceTypes.name))

    const index = current.findIndex((t) => t.id === data.id)
    if (index === -1) throw new Error('That kind of service no longer exists.')

    const target = data.direction === 'up' ? index - 1 : index + 1
    if (target < 0 || target >= current.length) return { ok: true as const, moved: false }

    const reordered = [...current]
    const [moving] = reordered.splice(index, 1)
    if (!moving) throw new Error('That kind of service no longer exists.')
    reordered.splice(target, 0, moving)

    await db.transaction(async (tx) => {
      for (const [i, row] of reordered.entries()) {
        await tx
          .update(serviceTypes)
          .set({ sortOrder: i + 1 })
          .where(eq(serviceTypes.id, row.id))
      }
    })

    await db.insert(auditLog).values({
      actorUserId: context.user.id,
      action: 'service_type.reordered',
      entityType: 'service_type',
      entityId: data.id,
      before: { order: current.map((t) => t.name) },
      after: { order: reordered.map((t) => t.name) },
    })

    return { ok: true as const, moved: true }
  })

export const serviceTypesQueryOptions = {
  queryKey: ['service-types'] as const,
  queryFn: () => fetchServiceTypes(),
}
