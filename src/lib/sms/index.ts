import { createSimplySendProvider } from './simplysend'
import type {
  BalanceResult,
  CampaignReport,
  SendSmsRequest,
  SendSmsResult,
  SmsProvider,
} from './types'

export * from './types'

/**
 * Logs instead of sending. Used in local development so that iterating on the
 * login flow doesn't spend real SMS credits, and so OTP codes are readable
 * from the server console.
 */
function createDryRunProvider(reason: string): SmsProvider {
  return {
    name: `dry-run (${reason})`,

    async send(request: SendSmsRequest): Promise<SendSmsResult> {
      console.info(
        `\n[sms:dry-run] ${request.recipients.length} recipient(s), sender=${request.sender ?? '(default)'}\n` +
          `[sms:dry-run] message: ${request.message}\n` +
          request.recipients
            .map((r) => `[sms:dry-run]   -> ${r.phoneE164} ${r.firstname ?? ''}`.trimEnd())
            .join('\n') +
          '\n',
      )
      return {
        ok: true,
        providerCampaignId: `dry-run-${crypto.randomUUID()}`,
        recipientsCount: request.recipients.length,
        unitsUsed: null,
        pagesPerMessage: null,
      }
    },

    async balance(): Promise<BalanceResult> {
      return { ok: true, balance: Number.POSITIVE_INFINITY, unit: 'SMS units (dry run)' }
    },

    async report(providerCampaignId: string): Promise<CampaignReport> {
      return {
        ok: true,
        providerCampaignId,
        status: 'completed',
        sender: null,
        createdAt: new Date().toISOString(),
        summary: { total: 0, delivered: 0, pending: 0, failed: 0 },
      }
    },
  }
}

let cached: SmsProvider | undefined
/*
 * Kept beside the cached provider rather than parsed back out of its name.
 * `provider.name` is "dry-run (SMS_DRY_RUN=true)", so using it as the reason
 * produced "dry-run mode (dry-run (SMS_DRY_RUN=true))" on screen.
 */
let cachedDryRunReason: string | undefined

/**
 * Resolve the SMS provider from the environment.
 *
 * Falls back to the dry-run provider when credentials are missing rather than
 * throwing, so the app still boots on a fresh checkout. Production readiness
 * is reported by `smsProviderStatus()` and surfaced in the admin UI, so a
 * missing key is visible rather than silently swallowed at send time.
 */
export function getSmsProvider(): SmsProvider {
  if (cached) return cached

  const apiKey = process.env.SIMPLYSEND_API_KEY
  const anonKey = process.env.SIMPLYSEND_ANON_KEY
  const defaultSender = process.env.SIMPLYSEND_SENDER_ID
  const baseUrl = process.env.SIMPLYSEND_BASE_URL

  if (process.env.SMS_DRY_RUN === 'true') {
    cachedDryRunReason = 'SMS_DRY_RUN=true'
    cached = createDryRunProvider(cachedDryRunReason)
  } else if (!apiKey || !anonKey || !defaultSender || !baseUrl) {
    cachedDryRunReason = 'SimplySend credentials are not configured'
    cached = createDryRunProvider(cachedDryRunReason)
  } else {
    cached = createSimplySendProvider({ baseUrl, apiKey, anonKey, defaultSender })
  }

  return cached
}

export function smsProviderStatus(): { configured: boolean; dryRun: boolean; reason?: string } {
  const provider = getSmsProvider()
  const dryRun = provider.name.startsWith('dry-run')
  return {
    configured: !dryRun,
    dryRun,
    ...(dryRun && cachedDryRunReason ? { reason: cachedDryRunReason } : {}),
  }
}
