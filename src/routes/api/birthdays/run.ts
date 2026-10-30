/**
 * The daily birthday-greeting trigger.
 *
 * An HTTP endpoint rather than a Workers Cron Trigger handler, because a cron
 * trigger needs a `scheduled` export and Nitro owns the Worker entry — so the
 * scheduler lives outside the app and calls this. Whatever calls it (a
 * Cloudflare cron on a one-line worker, or any scheduler) needs the shared
 * secret and nothing else.
 *
 * Three properties this endpoint has to have, given what it does:
 *
 * **It refuses without the secret.** Unlike the SMS webhook — which answers
 * 200 even when rejecting, because SimplySend never retries — this one 401s
 * and sends nothing. There is no event to lose here, and the cost of letting a
 * stranger in is SMS credits spent on real phones.
 *
 * **It is safe to call twice.** Idempotency is in the database, one row per
 * member per year, claimed before the message goes out. A scheduler that
 * retries on timeout cannot double-text anybody. See `birthdayGreetings`.
 *
 * **It honours the kill switch.** No `force` here: an unattended caller only
 * ever runs what `birthdays.autoSendEnabled` permits. Forcing a run is a thing
 * a person does from the SMS screen, with their own session.
 */
import { createFileRoute } from '@tanstack/react-router'
import { runBirthdayGreetings } from '@/lib/server/birthday-job'

function secretMatches(provided: string, expected: string): boolean {
  if (provided.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < provided.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i)
  }
  return diff === 0
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function handle(request: Request): Promise<Response> {
  const expected = process.env.BIRTHDAY_CRON_SECRET

  /*
   * An unset secret disables the endpoint outright. It does NOT fall through
   * to "no authentication required": this route spends money and texts
   * children's parents, so a missing configuration has to fail closed. The
   * SMS webhook makes the opposite trade for the opposite reason.
   */
  if (!expected) {
    return json({ error: 'This endpoint is not configured.' }, 503)
  }

  const url = new URL(request.url)
  const provided =
    request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ??
    url.searchParams.get('token') ??
    ''

  if (!secretMatches(provided, expected)) {
    return json({ error: 'Unauthorized' }, 401)
  }

  try {
    /*
     * `on` is accepted so a missed day can be made up — a scheduler that was
     * down on Tuesday can be pointed at Tuesday. It cannot cause a double
     * send: the year-keyed claim still applies.
     */
    const on = url.searchParams.get('on')
    const result = await runBirthdayGreetings({
      on: on && /^\d{4}-\d{2}-\d{2}$/.test(on) ? on : undefined,
      actorUserId: null,
    })
    return json(result, 200)
  } catch (cause) {
    console.error('[birthdays:run] failed', cause)
    /*
     * A real 500, so a scheduler's own alerting fires. Retrying is safe, which
     * is the whole point of the claim-before-send design.
     */
    return json({ error: 'The birthday run failed. Check the logs.' }, 500)
  }
}

export const Route = createFileRoute('/api/birthdays/run')({
  server: {
    handlers: {
      POST: ({ request }) => handle(request),
      /* Same work either way: some schedulers can only issue a GET. */
      GET: ({ request }) => handle(request),
    },
  },
})
