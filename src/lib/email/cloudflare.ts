/**
 * Cloudflare Email Sending, over its REST API.
 *
 * Cloudflare offers two ways in: an `env.EMAIL` binding, and this REST
 * endpoint. The binding is the more elegant one — no token, no extra HTTP hop
 * — and it is deliberately NOT what this uses, because the binding only exists
 * inside workerd. Under `pnpm dev` (plain Node) it would be undefined, so the
 * one path that matters here, "does the new leader actually receive their
 * password", would be untestable until it reached production. CLAUDE.md §4
 * exists because of exactly that class of surprise.
 *
 * Requires the sending domain to be onboarded under Email Service with its
 * DNS (SPF/DKIM) in place, and an API token carrying "Email Sending: Edit".
 * An account without the entitlement fails with ACCOUNT_NOT_ENTITLED rather
 * than silently not delivering.
 */
import type { EmailProvider, SendEmailRequest, SendEmailResult } from './types'

export type CloudflareEmailConfig = {
  accountId: string
  apiToken: string
  /** The From address. Must be on the verified sending domain. */
  from: string
  /** Display name shown in the recipient's inbox. */
  fromName?: string | undefined
}

const API_BASE = 'https://api.cloudflare.com/client/v4'

type CloudflareResponse = {
  success?: boolean
  errors?: { code?: number; message?: string }[]
  result?: {
    delivered?: string[]
    queued?: string[]
    permanent_bounces?: string[]
  }
  /** Present on some responses; not documented as guaranteed. */
  messageId?: string
}

function describeErrors(body: CloudflareResponse, status: number): string {
  const messages = (body.errors ?? [])
    .map((e) => (e.code ? `${e.message ?? 'error'} (${e.code})` : e.message))
    .filter(Boolean)
  if (messages.length > 0) return messages.join('; ')
  return `Cloudflare returned HTTP ${status}.`
}

export function createCloudflareEmailProvider(config: CloudflareEmailConfig): EmailProvider {
  return {
    name: 'cloudflare-email',

    async send(request: SendEmailRequest): Promise<SendEmailResult> {
      let response: Response
      try {
        response = await fetch(`${API_BASE}/accounts/${config.accountId}/email/sending/send`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            to: request.to,
            from: config.fromName ? `${config.fromName} <${config.from}>` : config.from,
            subject: request.subject,
            text: request.text,
            ...(request.html ? { html: request.html } : {}),
          }),
        })
      } catch (error) {
        /* A network failure is not a bounce. Say which it was. */
        return { ok: false, error: `Could not reach Cloudflare: ${String(error)}` }
      }

      let body: CloudflareResponse = {}
      try {
        body = (await response.json()) as CloudflareResponse
      } catch {
        /* Non-JSON body; the status alone has to carry the story. */
      }

      if (!response.ok || body.success === false) {
        return { ok: false, error: describeErrors(body, response.status), status: response.status }
      }

      /*
       * A 200 is not delivery. Cloudflare buckets each recipient into
       * delivered / queued / permanent_bounces, so a hard bounce comes back
       * inside a successful response. Treating that as sent would tell an
       * administrator the password was emailed when it never arrived — and the
       * password is not recoverable afterwards, so they would have no way back
       * except a reset they do not know they need.
       */
      const bounced = body.result?.permanent_bounces ?? []
      if (bounced.length > 0) {
        return {
          ok: false,
          error: `${request.to} rejected the message permanently (hard bounce).`,
          status: response.status,
        }
      }

      const accepted = [...(body.result?.delivered ?? []), ...(body.result?.queued ?? [])]
      if (body.result && accepted.length === 0) {
        return { ok: false, error: 'Cloudflare accepted the request but delivered it to nobody.' }
      }

      return { ok: true, messageId: body.messageId ?? null }
    },
  }
}
