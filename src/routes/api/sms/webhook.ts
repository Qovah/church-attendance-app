/**
 * SimplySend delivery-report webhook.
 *
 * This endpoint breaks two rules the rest of the app follows, both because the
 * provider forces it:
 *
 * **It always answers 200, even when we failed.** SimplySend never retries a
 * webhook. A 500 here does not buy a second attempt — it destroys the event.
 * So the handler swallows its own errors, answers 200, and leaves the damage
 * recoverable: `reconcileCampaigns` polls `/api-report` for anything still
 * unresolved after an hour. The webhook is the fast path; polling is the
 * safety net, and the safety net is what we actually rely on.
 *
 * **It does no real work.** The body is written to `webhook_events` and the
 * response returns immediately. Processing inline would mean a slow query or a
 * deadlock turns into a lost delivery report, and there is no way to ask for
 * it again.
 *
 * Authentication is a shared secret in the query string, because SimplySend
 * does not sign its callbacks — there is no HMAC header to verify. Without the
 * secret this is an unauthenticated public write, so a missing token is
 * recorded rather than trusted: see `verified` below.
 */
import { createFileRoute } from '@tanstack/react-router'
import { db } from '@/db'
import { webhookEvents } from '@/db/schema'

/** A delivery report is a few hundred bytes. Anything larger is not one. */
const MAX_BODY_BYTES = 64 * 1024

/**
 * Constant-time comparison.
 *
 * The timing leak on a webhook token is largely theoretical, but the fix is
 * four lines and the alternative is explaining why it was skipped.
 */
function secretMatches(provided: string, expected: string): boolean {
  if (provided.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < provided.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i)
  }
  return diff === 0
}

async function handle(request: Request): Promise<Response> {
  const ok = () =>
    new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })

  try {
    const expected = process.env.SIMPLYSEND_WEBHOOK_SECRET
    const provided = new URL(request.url).searchParams.get('token') ?? ''

    /*
     * A configured secret is enforced, and enforced with a 401 rather than a
     * 200: a request that fails it is not from SimplySend, so there is no
     * event to lose and no reason to let a stranger write rows.
     */
    if (expected && !secretMatches(provided, expected)) {
      return new Response('Unauthorized', { status: 401 })
    }

    const raw = await request.text()
    if (raw.length > MAX_BODY_BYTES) {
      // Still 200 — if this really is SimplySend, arguing gains nothing.
      await db.insert(webhookEvents).values({
        provider: 'simplysend',
        event: 'oversized',
        payload: { bytes: raw.length },
        error: `Body exceeded ${MAX_BODY_BYTES} bytes and was discarded.`,
      })
      return ok()
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = { unparseable: raw.slice(0, 2000) }
    }

    const body = (parsed ?? {}) as Record<string, unknown>
    const providerCampaignId =
      typeof body.campaign_id === 'string'
        ? body.campaign_id
        : typeof body.campaignId === 'string'
          ? body.campaignId
          : null

    await db.insert(webhookEvents).values({
      provider: 'simplysend',
      event:
        typeof body.event === 'string'
          ? body.event
          : typeof body.status === 'string'
            ? body.status
            : null,
      providerCampaignId,
      payload: {
        ...body,
        /*
         * Recorded per event, not assumed. An event accepted while no secret
         * was configured is a weaker claim than one that presented a valid
         * token, and the difference matters when reading these rows back after
         * something has gone wrong.
         */
        _verified: Boolean(expected),
      },
    })

    return ok()
  } catch (cause) {
    /*
     * The one place in this codebase where an error is deliberately not
     * surfaced. Logged for us, 200 for them, because the alternative is a
     * permanently lost event.
     */
    console.error('[sms:webhook] failed to record event', cause)
    return ok()
  }
}

export const Route = createFileRoute('/api/sms/webhook')({
  server: {
    handlers: {
      POST: ({ request }) => handle(request),
      /* Some providers probe with a GET before accepting a webhook URL. */
      GET: () =>
        new Response(JSON.stringify({ ready: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    },
  },
})
