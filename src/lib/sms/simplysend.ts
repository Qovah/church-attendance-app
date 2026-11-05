/**
 * SimplySend adapter.
 *
 * Docs: https://simplysend.net/api-docs.html
 *
 * Three headers are mandatory on every request:
 *   X-API-Key      the account's secret key (`ss_live_...`) — server-side only
 *   Authorization  `Bearer <anon key>` — checked by the Supabase gateway
 *   apikey         the same anon key; the published platform identifier
 *
 * The API is a set of Supabase Edge Functions, and the gateway in front of
 * them verifies the anon JWT from the **Authorization** header specifically.
 * `apikey` alone does not satisfy it: the gateway answers
 * `401 UNAUTHORIZED_NO_AUTH_HEADER` before SimplySend's own code ever runs.
 * Both are sent because the two checks are different layers — the gateway
 * decides whether the request reaches the function, and X-API-Key decides
 * which account it bills.
 *
 * This was found by calling /api-balance with a real key: the request came
 * back 401 and the adapter reported "the API key is invalid", when in fact the
 * key was valid and the Authorization header was simply absent. Hence the
 * error mapping below now quotes the provider verbatim.
 *
 * The secret key must never reach the browser, which is why all sending goes
 * through server functions gated on the `sms:send` capability.
 */
import type {
  BalanceResult,
  CampaignReport,
  SendSmsRequest,
  SendSmsResult,
  SmsProvider,
} from './types'
import { PROVIDER_MAX_RECIPIENTS } from './types'

type SimplySendConfig = {
  baseUrl: string
  apiKey: string
  anonKey: string
  defaultSender: string
}

/** Their documented error codes, mapped to messages worth showing a human. */
function describeStatus(status: number, providerError?: string): string {
  const base =
    {
      400: 'Bad request — a required field is missing or invalid.',
      /*
       * Deliberately does NOT assert that the key is bad. A 401 here has two
       * quite different causes — a rejected `X-API-Key`, or the Supabase
       * gateway refusing the request before SimplySend sees it — and naming
       * only the first sent one investigation looking at the wrong thing.
       * The provider's own words, appended below, are what distinguish them.
       */
      401: 'Unauthorized — SimplySend rejected our credentials.',
      402: 'Insufficient SMS credits. Top up the SimplySend account and retry.',
      404: 'Not found — unknown campaign ID, or it belongs to another account.',
      500: 'SimplySend server error. Retry; contact their support if it persists.',
    }[status] ?? `Unexpected HTTP ${status} from SimplySend.`

  return providerError ? `${base} (${providerError})` : base
}

/**
 * The provider's own description of the failure, whatever shape it arrives in.
 *
 * Their endpoints are not consistent: SimplySend's handlers answer with
 * `{error}`, while the Supabase gateway in front of them answers with
 * `{code, message}`. Reading only `error` silently dropped every gateway
 * message, which is how a missing Authorization header came to be reported as
 * an invalid API key.
 */
async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {
      error?: string
      message?: string
      code?: string
    }
    const detail = body.error ?? body.message
    const described = detail && body.code ? `${body.code}: ${detail}` : (detail ?? body.code)
    return describeStatus(response.status, described)
  } catch {
    return describeStatus(response.status)
  }
}

export function createSimplySendProvider(config: SimplySendConfig): SmsProvider {
  const headers = {
    'X-API-Key': config.apiKey,
    /* Required by the Supabase gateway; `apikey` alone yields 401. See header. */
    Authorization: `Bearer ${config.anonKey}`,
    apikey: config.anonKey,
    'Content-Type': 'application/json',
  }

  return {
    name: 'simplysend',

    async send(request: SendSmsRequest): Promise<SendSmsResult> {
      if (request.recipients.length === 0) {
        return { ok: false, error: 'No recipients.' }
      }
      if (request.recipients.length > PROVIDER_MAX_RECIPIENTS) {
        return {
          ok: false,
          error: `SimplySend accepts at most ${PROVIDER_MAX_RECIPIENTS} recipients per request; got ${request.recipients.length}. Split into batches.`,
        }
      }

      // Object form carries the name fields SimplySend needs to substitute
      // {firstname}/{lastname}. Bare strings would silently strip them.
      const recipient = request.recipients.map((r) => ({
        phone: r.phoneE164,
        ...(r.firstname ? { firstname: r.firstname } : {}),
        ...(r.lastname ? { lastname: r.lastname } : {}),
      }))

      let response: Response
      try {
        response = await fetch(`${config.baseUrl}/api-send`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            recipient,
            message: request.message,
            sender: request.sender ?? config.defaultSender,
          }),
        })
      } catch (cause) {
        return { ok: false, error: `Could not reach SimplySend: ${String(cause)}` }
      }

      if (!response.ok) {
        return { ok: false, error: await readError(response), status: response.status }
      }

      const body = (await response.json()) as {
        success?: boolean
        campaign_id?: string
        recipients_count?: number
        units_used?: number
        pages_per_message?: number
      }

      if (body.success !== true) {
        return { ok: false, error: 'SimplySend returned success=false.', status: response.status }
      }

      return {
        ok: true,
        providerCampaignId: body.campaign_id ?? null,
        recipientsCount: body.recipients_count ?? request.recipients.length,
        unitsUsed: body.units_used ?? null,
        pagesPerMessage: body.pages_per_message ?? null,
      }
    },

    async balance(): Promise<BalanceResult> {
      let response: Response
      try {
        response = await fetch(`${config.baseUrl}/api-balance`, { headers })
      } catch (cause) {
        return { ok: false, error: `Could not reach SimplySend: ${String(cause)}` }
      }

      if (!response.ok) {
        return { ok: false, error: await readError(response), status: response.status }
      }

      const body = (await response.json()) as { balance?: number; unit?: string }
      return { ok: true, balance: body.balance ?? 0, unit: body.unit ?? 'SMS units' }
    },

    async report(providerCampaignId: string): Promise<CampaignReport> {
      const url = `${config.baseUrl}/api-report?campaign_id=${encodeURIComponent(providerCampaignId)}`

      let response: Response
      try {
        response = await fetch(url, { headers })
      } catch (cause) {
        return { ok: false, error: `Could not reach SimplySend: ${String(cause)}` }
      }

      if (!response.ok) {
        return { ok: false, error: await readError(response), status: response.status }
      }

      const body = (await response.json()) as {
        campaign_id?: string
        status?: string
        sender?: string
        created_at?: string
        summary?: { total?: number; delivered?: number; pending?: number; failed?: number }
      }

      return {
        ok: true,
        providerCampaignId: body.campaign_id ?? providerCampaignId,
        status: body.status ?? 'unknown',
        sender: body.sender ?? null,
        createdAt: body.created_at ?? null,
        summary: {
          total: body.summary?.total ?? 0,
          delivered: body.summary?.delivered ?? 0,
          pending: body.summary?.pending ?? 0,
          failed: body.summary?.failed ?? 0,
        },
      }
    },
  }
}
