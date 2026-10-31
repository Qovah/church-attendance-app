/**
 * Automated birthday greetings — the job.
 *
 * Four decisions shape this, all of them from DECISIONS.md §3 or forced by the
 * fact that sending costs money and reaches real phones.
 *
 * **1. Off until somebody turns it on.** `birthdays.autoSendEnabled` defaults
 * to false. This is the kill switch, it lives in `app_settings` so a
 * non-developer can reach it, and it is checked at the top of every run.
 *
 * **2. A daily cap, which reports rather than fails quietly.** A bad date
 * import or a mis-parsed year could make 400 people share a birthday. The cap
 * bounds the blast radius, and anybody over it is returned in the result and
 * written to the audit row — not dropped silently.
 *
 * **3. Once per person per year, enforced by the database.** The greeting row
 * is claimed with an insert before the message is sent, so a cron that fires
 * twice, a retry after a timeout, or two overlapping runs collide on the
 * primary key instead of texting somebody twice. See `birthdayGreetings`.
 *
 * WARNING — this module has plain exports, so it must never be imported by a
 * route or a component; it reaches `@/db` (CLAUDE.md §1). The server functions
 * that wrap it live in `src/lib/server/birthdays.ts`, and the cron endpoint
 * calls `runBirthdayGreetings` directly because it authenticates with a shared
 * secret and has no session to put through capability middleware.
 *
 * **4. A failed send keeps its row.** Deleting it to allow a retry would turn
 * a provider timeout — where the text may well have arrived — into a second
 * text. Failures are visible and re-sent by hand.
 */
import { and, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { db } from '@/db'
import { birthdayGreetings, members } from '@/db/schema'
import { getSmsProvider, renderTemplate, smsProviderStatus } from '@/lib/sms'
import { recordAudit } from '@/lib/server/audit'
import { readSetting } from '@/lib/server/settings'

export const BIRTHDAY_ENABLED_KEY = 'birthdays.autoSendEnabled'
export const BIRTHDAY_CAP_KEY = 'birthdays.dailyCap'
export const BIRTHDAY_TEMPLATE_KEY = 'birthdays.messageTemplate'
export const BIRTHDAY_HOUR_KEY = 'birthdays.sendHour'

/**
 * The hour, in Accra time, that greetings go out. Admin-editable.
 *
 * 8am by default: early enough to read as deliberate, late enough not to wake
 * anybody. It is a setting rather than a cron expression because the person
 * who wants it moved is the church secretary, not whoever can edit a
 * `wrangler.jsonc`.
 */
export const BIRTHDAY_HOUR_DEFAULT = 8

/**
 * Low on purpose. This church has ~910 members, so a normal day is one or two
 * birthdays and anything near 25 means something is wrong with the data rather
 * than remarkable about the day.
 */
export const BIRTHDAY_CAP_DEFAULT = 25

export const BIRTHDAY_TEMPLATE_DEFAULT =
  'Happy birthday, {firstname}! The whole GHLC family is celebrating with you today. — Glory Hope Life Centre'

export type BirthdayRunResult = {
  /** ISO date the run was for, in Ghana's calendar day. */
  on: string
  /** Null when the run did real work; otherwise why it did nothing. */
  skipped: string | null
  /** Nothing left the building. True in dry run, and for a disabled run. */
  dryRun: boolean
  sent: number
  failed: number
  /** On the day but unreachable — no phone number on record. */
  noPhone: number
  /** Already greeted this year, so passed over. The retry-safety path. */
  alreadyGreeted: number
  /** Over the daily cap: on the day, eligible, and deliberately not sent. */
  overCap: number
  errors: string[]
}

/** The hour of the Ghana day, 0-23. See `ghanaToday` on why UTC is correct. */
export function ghanaHour(now: Date = new Date()): number {
  return now.getUTCHours()
}

/**
 * Ghana's calendar day.
 *
 * Africa/Accra is UTC+0 all year with no DST, so the UTC date *is* the local
 * date — but it is spelled out rather than left implicit, because "it happens
 * to match today" is exactly the kind of assumption that breaks a date job
 * when somebody later runs it from another timezone or a test freezes a clock.
 */
export function ghanaToday(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

/**
 * Who has a birthday on `isoDate`, by month and day, ignoring the year.
 *
 * Includes the 29 February case: in a non-leap year those birthdays are
 * greeted on the 28th. Without this they would be silently skipped three years
 * in four, which is the sort of bug nobody reports and everybody notices.
 */
export function birthdayMatches(isoDate: string) {
  const year = Number(isoDate.slice(0, 4))
  const month = Number(isoDate.slice(5, 7))
  const day = Number(isoDate.slice(8, 10))

  const sameDay = and(eq(members.birthMonth, month), eq(members.birthDay, day))
  if (month === 2 && day === 28 && !isLeapYear(year)) {
    return or(sameDay, and(eq(members.birthMonth, 2), eq(members.birthDay, 29)))
  }
  return sameDay
}

/**
 * Whether we know a birthday at all. Both halves are required — the server
 * never stores one without the other, and a month alone cannot be greeted.
 */
export const hasBirthday = and(isNotNull(members.birthMonth), isNotNull(members.birthDay))

/** Active, not merged, not deceased — the same roster every other count uses. */
export const onRoll = and(
  isNull(members.mergedIntoId),
  ne(members.status, 'deceased'),
  eq(members.status, 'active'),
)

type RunOptions = {
  on?: string | undefined
  force?: boolean | undefined
  actorUserId: string | null
}

/**
 * The run itself, callable from a server function or the cron endpoint.
 *
 * Not a `createServerFn`: the cron endpoint is an HTTP route with its own
 * shared-secret authentication and no session, so it cannot go through the
 * capability middleware. Both callers funnel here so there is exactly one
 * implementation of who gets greeted.
 *
 * `force` runs despite the kill switch. It exists for the manual "send today's
 * greetings now" button, which an administrator presses deliberately — the
 * switch governs the unattended job, not a human decision.
 */
export async function runBirthdayGreetings(options: RunOptions): Promise<BirthdayRunResult> {
  const on = options.on ?? ghanaToday()
  const year = Number(on.slice(0, 4))

  const result: BirthdayRunResult = {
    on,
    skipped: null,
    dryRun: smsProviderStatus().dryRun,
    sent: 0,
    failed: 0,
    noPhone: 0,
    alreadyGreeted: 0,
    overCap: 0,
    errors: [],
  }

  const enabled = await readSetting<boolean>(BIRTHDAY_ENABLED_KEY, false)
  if (!enabled && !options.force) {
    result.skipped = 'Automatic birthday messages are switched off.'
    return result
  }

  /*
   * The scheduler fires every hour; this is what makes it send at the hour the
   * church chose. Checked here rather than in the cron expression so the time
   * is an admin setting instead of a deploy.
   *
   * Firing more often than needed is safe by design: the (member_id, year)
   * claim means a second run in the same day greets nobody twice. This check
   * exists to avoid sending at 3am, not to protect against duplicates.
   */
  if (!options.force) {
    const hour = await readSetting<number>(BIRTHDAY_HOUR_KEY, BIRTHDAY_HOUR_DEFAULT)
    const now = ghanaHour()
    if (now !== hour) {
      result.skipped = `Not the hour yet — set to send at ${String(hour).padStart(2, '0')}:00, and it is now ${String(now).padStart(2, '0')}:00 in Accra.`
      return result
    }
  }

  /*
   * Refused rather than dry-run-logged. The SMS dry-run provider writes the
   * message body to the log, which is harmless for a birthday greeting — but
   * reporting "sent 12" for messages nobody received is not, and this job's
   * whole output is a count somebody will trust.
   */
  if (result.dryRun) {
    result.skipped = `SMS is not configured (${smsProviderStatus().reason ?? 'dry run'}), so nothing was sent.`
    return result
  }

  const [cap, template, candidates] = await Promise.all([
    readSetting<number>(BIRTHDAY_CAP_KEY, BIRTHDAY_CAP_DEFAULT),
    readSetting<string>(BIRTHDAY_TEMPLATE_KEY, BIRTHDAY_TEMPLATE_DEFAULT),
    db
      .select({
        id: members.id,
        displayName: members.displayName,
        givenName: members.givenName,
        familyName: members.familyName,
        phoneE164: members.phoneE164,
      })
      .from(members)
      .where(and(onRoll, hasBirthday, birthdayMatches(on))),
  ])

  /* Already greeted this year — the idempotency read, before any sending. */
  const greeted = new Set(
    (
      await db
        .select({ memberId: birthdayGreetings.memberId })
        .from(birthdayGreetings)
        .where(eq(birthdayGreetings.year, year))
    ).map((g) => g.memberId),
  )

  const pending: typeof candidates = []
  for (const member of candidates) {
    if (greeted.has(member.id)) {
      result.alreadyGreeted += 1
      continue
    }
    if (!member.phoneE164) {
      result.noPhone += 1
      /*
       * Recorded as skipped, so tomorrow's run does not count them again and
       * so "why did my cousin not get one" has an answer on the row.
       */
      await db
        .insert(birthdayGreetings)
        .values({ memberId: member.id, year, birthdayOn: on, status: 'skipped' })
        .onConflictDoNothing()
      continue
    }
    pending.push(member)
  }

  if (pending.length > cap) {
    result.overCap = pending.length - cap
    pending.length = cap
  }

  const provider = getSmsProvider()

  for (const member of pending) {
    /* Narrowed above: `pending` only holds members with a phone number. */
    const phoneE164 = member.phoneE164
    if (!phoneE164) continue

    const message = renderTemplate(template, {
      phoneE164,
      firstname: member.givenName ?? member.displayName.split(/\s+/)[0] ?? '',
      lastname: member.familyName ?? undefined,
    })

    /*
     * Claim before sending. If this insert finds an existing row, another run
     * already has this person for this year and we must not send — that is the
     * entire protection against double-texting, and it is why the claim comes
     * first even though it means a crash mid-send leaves a row claiming more
     * than happened. A greeting nobody received is recoverable by hand; two
     * greetings are not recoverable at all.
     */
    const [claimed] = await db
      .insert(birthdayGreetings)
      .values({
        memberId: member.id,
        year,
        birthdayOn: on,
        phoneE164,
        renderedMessage: message,
        status: 'sent',
      })
      .onConflictDoNothing()
      .returning({ memberId: birthdayGreetings.memberId })

    if (!claimed) {
      result.alreadyGreeted += 1
      continue
    }

    const sent = await provider.send({
      recipients: [
        {
          phoneE164,
          firstname: member.givenName ?? undefined,
          lastname: member.familyName ?? undefined,
        },
      ],
      message,
    })

    if (sent.ok) {
      result.sent += 1
    } else {
      result.failed += 1
      result.errors.push(`${member.displayName}: ${sent.error}`)
      await db
        .update(birthdayGreetings)
        .set({ status: 'failed', error: sent.error })
        .where(and(eq(birthdayGreetings.memberId, member.id), eq(birthdayGreetings.year, year)))
    }
  }

  /*
   * One audit row per run, not per greeting. A run that did nothing is still
   * audited: "the job ran and found nobody" and "the job never ran" are
   * different problems, and only the audit log can tell them apart.
   */
  await recordAudit({
    actorUserId: options.actorUserId,
    action: 'birthday.greetings_sent',
    entityType: 'birthday_run',
    entityId: on,
    after: {
      sent: result.sent,
      failed: result.failed,
      noPhone: result.noPhone,
      alreadyGreeted: result.alreadyGreeted,
      overCap: result.overCap,
      forced: options.force === true,
    },
  })

  return result
}
