/**
 * SimplySend adapter.
 *
 * Docs: https://simplysend.net/api-docs.html
 *
 * Two headers are mandatory on every request:
 *   X-API-Key  the account's secret key (`ss_live_...`) — server-side only
 *   apikey     a published platform identifier from their docs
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
      401: 'Unauthorized — the SimplySend API key is missing, invalid, or deactivated.',
      402: 'Insufficient SMS credits. Top up the SimplySend account and retry.',
      404: 'Not found — unknown campaign ID, or it belongs to another account.',
      500: 'SimplySend server error. Retry; contact their support if it persists.',
    }[status] ?? `Unexpected HTTP ${status} from SimplySend.`

  return providerError ? `${base} (${providerError})` : base
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string }
    return describeStatus(response.status, body.error)
  } catch {
    return describeStatus(response.status)
  }
}

export function createSimplySendProvider(config: SimplySendConfig): SmsProvider {
  const headers = {
    'X-API-Key': config.apiKey,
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
