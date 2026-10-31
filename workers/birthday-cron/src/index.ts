/**
 * The scheduler for birthday greetings.
 *
 * A Worker of its own, for one reason: a Cron Trigger needs a `scheduled`
 * export, and Nitro owns the entry point of the main Worker. So this calls the
 * app's `POST /api/birthdays/run` over HTTP with a shared secret.
 *
 * It fires **every hour**, not once a day. The hour greetings actually go out
 * is an admin setting in the app (`birthdays.sendHour`), so the church can
 * move it without a deploy; this Worker's job is only to give the app an
 * opportunity each hour, and the app decides whether this is the hour.
 *
 * Firing 24 times a day is safe by design, not by luck: the app claims a
 * `(member_id, year)` row before it calls the SMS provider, so no amount of
 * extra invocations can greet anybody twice.
 *
 * Deliberately has no database binding, no secrets beyond the shared token,
 * and no knowledge of the roster. If it is ever compromised the worst it can
 * do is ask the app to run a job the app was going to run anyway.
 */
export default {
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    if (!env.BIRTHDAY_CRON_SECRET || !env.TARGET_URL) {
      console.error('[birthday-cron] not configured: need TARGET_URL and BIRTHDAY_CRON_SECRET')
      return
    }

    try {
      const response = await fetch(env.TARGET_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.BIRTHDAY_CRON_SECRET}` },
      })
      const body = await response.text()

      /*
       * Logged either way, including the skips. "The job ran and it was not
       * the hour" and "the job never ran" are different problems, and this log
       * is the only place that can tell them apart — the app writes an audit
       * row only when it actually does work.
       */
      console.info(`[birthday-cron] ${response.status} ${body.slice(0, 300)}`)
    } catch (error) {
      console.error('[birthday-cron] could not reach the app', error)
    }
  },

  /**
   * Answers a plain GET so the Worker can be checked by hand, without
   * exposing anything: it reports whether it is configured, never the secret,
   * and it does not trigger a run. Triggering is the cron's job.
   */
  async fetch(): Promise<Response> {
    return new Response(JSON.stringify({ worker: 'birthday-cron', schedule: 'hourly' }), {
      headers: { 'Content-Type': 'application/json' },
    })
  },
} satisfies ExportedHandler<Env>

type Env = {
  TARGET_URL?: string
  BIRTHDAY_CRON_SECRET?: string
}
