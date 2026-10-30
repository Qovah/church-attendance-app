/**
 * Provider-agnostic transactional email interface.
 *
 * Deliberately narrow. This exists to deliver one credential to one person —
 * a first password for a new login — and nothing else. There is no bulk send,
 * no templating and no campaign reporting, because email is not a channel this
 * church reaches its members on: ~910 members have no email address recorded
 * at all. SMS is the channel; email is the exception for the handful of staff
 * who have an address and may not have their phone to hand.
 *
 * Kept behind an interface for the same reason as `src/lib/sms/types.ts`: a
 * provider swap should be one adapter, not a rewrite.
 */

export type SendEmailRequest = {
  to: string
  subject: string
  /** Plain text. Required — an email with no text part reads as spam. */
  text: string
  html?: string | undefined
}

export type SendEmailResult =
  | { ok: true; messageId: string | null }
  | { ok: false; error: string; status?: number | undefined }

export interface EmailProvider {
  readonly name: string
  send(request: SendEmailRequest): Promise<SendEmailResult>
}
