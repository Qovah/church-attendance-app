import { createCloudflareEmailProvider } from './cloudflare'
import type { EmailProvider, SendEmailRequest, SendEmailResult } from './types'

export * from './types'

/**
 * Logs instead of sending, for local development.
 *
 * Unlike the SMS dry-run provider, this one **never prints the message body**.
 * The only thing this channel carries is a first password, and the SMS dry-run
 * writing its body to the console is precisely why password delivery may not
 * fall through to it (DECISIONS.md §2) — a credential in a Worker log is a
 * credential leak. Printing the recipient and subject is enough to see that
 * the plumbing fired.
 */
function createDryRunProvider(reason: string): EmailProvider {
  return {
    name: `dry-run (${reason})`,

    async send(request: SendEmailRequest): Promise<SendEmailResult> {
      console.info(
        `[email:dry-run] -> ${request.to} | subject: ${request.subject} | body withheld (${request.text.length} chars)`,
      )
      return { ok: true, messageId: `dry-run-${crypto.randomUUID()}` }
    },
  }
}

let cached: EmailProvider | undefined
let cachedDryRunReason: string | undefined

/**
 * Resolve the email provider from the environment.
 *
 * Falls back to dry-run rather than throwing, so the app boots on a fresh
 * checkout with no mail configured. Readiness is reported by
 * `emailProviderStatus()` and surfaced in the UI, so an unconfigured channel
 * is visible rather than a send that quietly goes nowhere. Same contract as
 * `getSmsProvider()`.
 */
export function getEmailProvider(): EmailProvider {
  if (cached) return cached

  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_EMAIL_TOKEN
  const from = process.env.EMAIL_FROM
  const fromName = process.env.EMAIL_FROM_NAME

  if (process.env.EMAIL_DRY_RUN === 'true') {
    cachedDryRunReason = 'EMAIL_DRY_RUN=true'
    cached = createDryRunProvider(cachedDryRunReason)
  } else if (!accountId || !apiToken || !from) {
    cachedDryRunReason = 'Cloudflare Email Sending is not configured'
    cached = createDryRunProvider(cachedDryRunReason)
  } else {
    cached = createCloudflareEmailProvider({ accountId, apiToken, from, fromName })
  }

  return cached
}

export function emailProviderStatus(): { configured: boolean; dryRun: boolean; reason?: string } {
  const provider = getEmailProvider()
  const dryRun = provider.name.startsWith('dry-run')
  return {
    configured: !dryRun,
    dryRun,
    ...(dryRun && cachedDryRunReason ? { reason: cachedDryRunReason } : {}),
  }
}
