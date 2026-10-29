/**
 * Provider-agnostic SMS interface.
 *
 * SimplySend is the chosen provider, but everything behind this interface so a
 * future swap (mNotify, Arkesel) is one adapter rather than a rewrite of the
 * campaign feature.
 */

export type SmsRecipient = {
  phoneE164: string
  firstname?: string | undefined
  lastname?: string | undefined
}

export type SendSmsRequest = {
  recipients: SmsRecipient[]
  /** May contain {firstname} / {lastname} placeholders. */
  message: string
  sender?: string | undefined
}

export type SendSmsResult =
  | {
      ok: true
      /**
       * The provider's handle for this send. Note that SimplySend issues one ID
       * per *campaign* and none per message, so this cannot be used to trace an
       * individual recipient.
       */
      providerCampaignId: string | null
      recipientsCount: number
      unitsUsed: number | null
      pagesPerMessage: number | null
    }
  | { ok: false; error: string; status?: number | undefined }

export type BalanceResult =
  | { ok: true; balance: number; unit: string }
  | { ok: false; error: string; status?: number | undefined }

export type CampaignReport =
  | {
      ok: true
      providerCampaignId: string
      status: string
      sender: string | null
      createdAt: string | null
      summary: { total: number; delivered: number; pending: number; failed: number }
    }
  | { ok: false; error: string; status?: number | undefined }

export interface SmsProvider {
  readonly name: string
  send(request: SendSmsRequest): Promise<SendSmsResult>
  balance(): Promise<BalanceResult>
  report(providerCampaignId: string): Promise<CampaignReport>
}

/** Max recipients SimplySend accepts in a single request. */
export const PROVIDER_MAX_RECIPIENTS = 1000

/**
 * We batch far below the provider cap on purpose.
 *
 * Delivery status comes back per campaign only, so a 200-recipient blast that
 * reports "12 failed" tells you nothing about *who*. Cell-sized batches narrow
 * any failure to a handful of known people.
 */
export const PREFERRED_BATCH_SIZE = 25

/** GSM-7 single-part length. Each further part costs another unit. */
export const SMS_PART_LENGTH = 160

/**
 * Characters outside the GSM-7 alphabet force the whole message into UCS-2,
 * where a part is only 70 characters. SimplySend's docs don't mention this, so
 * the estimate below is our own and should be treated as approximate until
 * verified against a real send.
 */
const GSM7 =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
const GSM7_EXTENDED = '^{}\\[~]|€'

export function isGsm7(message: string): boolean {
  for (const ch of message) {
    if (!GSM7.includes(ch) && !GSM7_EXTENDED.includes(ch)) return false
  }
  return true
}

export type UnitEstimate = {
  characters: number
  encoding: 'GSM-7' | 'UCS-2'
  partsPerMessage: number
  /** Total billable units across all recipients. */
  totalUnits: number
}

/**
 * Estimate billable units so the compose screen can show cost before sending,
 * and so a campaign can be pre-flighted against the account balance rather
 * than failing with a 402 halfway through.
 */
export function estimateUnits(message: string, recipientCount: number): UnitEstimate {
  const gsm7 = isGsm7(message)
  // Extended GSM-7 characters occupy two septets each.
  const weighted = gsm7
    ? [...message].reduce((n, ch) => n + (GSM7_EXTENDED.includes(ch) ? 2 : 1), 0)
    : [...message].length

  const single = gsm7 ? SMS_PART_LENGTH : 70
  // Concatenated messages lose some payload to the segmentation header.
  const multi = gsm7 ? 153 : 67

  const partsPerMessage = weighted === 0 ? 0 : weighted <= single ? 1 : Math.ceil(weighted / multi)

  return {
    characters: weighted,
    encoding: gsm7 ? 'GSM-7' : 'UCS-2',
    partsPerMessage,
    totalUnits: partsPerMessage * recipientCount,
  }
}

/** Substitute SimplySend's template variables locally, for previews. */
export function renderTemplate(template: string, recipient: SmsRecipient): string {
  return template
    .replaceAll('{firstname}', recipient.firstname ?? '')
    .replaceAll('{lastname}', recipient.lastname ?? '')
    .trim()
}
