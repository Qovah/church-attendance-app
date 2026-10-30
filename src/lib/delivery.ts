/**
 * How a new account's first password reaches the person.
 *
 * Client-safe (CLAUDE.md §1): the Users screen needs the labels for its
 * setting control and the member page needs them for the grant dialog, while
 * the setting itself is read and written by `src/lib/server/settings.ts`. Same
 * split as `src/lib/audit.ts`.
 *
 * Three values, and the distinction between the first two matters:
 *
 *   sms     prefer a text, fall back to email if there is no phone number
 *   email   prefer email, fall back to a text if there is no address
 *   screen  never send it anywhere; show it once to whoever is granting access
 *
 * `screen` is also where both of the others end up when the preferred channel
 * is unconfigured or the member has neither contact detail — which, today, is
 * every member, since nobody on the roll has an email address and SMS is still
 * in dry-run. So `screen` is not a fallback of last resort bolted on; it is
 * the normal path until the providers are live.
 */

export const DELIVERY_CHANNELS = ['sms', 'email', 'screen'] as const
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number]

export function isDeliveryChannel(value: unknown): value is DeliveryChannel {
  return typeof value === 'string' && (DELIVERY_CHANNELS as readonly string[]).includes(value)
}

/** The app-settings key holding the default. */
export const DELIVERY_SETTING_KEY = 'access.passwordDelivery'

/**
 * The default default. Ghana: a phone number is the one contact detail almost
 * everybody has, and the password arrives on the device they will sign in
 * with. 0 of ~910 members have an email address.
 */
export const DELIVERY_DEFAULT: DeliveryChannel = 'sms'

export const DELIVERY_LABELS: Record<DeliveryChannel, string> = {
  sms: 'Text message',
  email: 'Email',
  screen: 'Show on screen only',
}

/** What choosing each one actually means, for the setting control. */
export const DELIVERY_DESCRIPTIONS: Record<DeliveryChannel, string> = {
  sms: 'Text it to their phone. If they have no number on record, email it instead.',
  email: 'Email it. If they have no address on record, text it instead.',
  screen: 'Never send it. It is shown once to you, to read out in person.',
}

/** Past tense, for reporting what happened after the fact. */
export const DELIVERY_OUTCOME_LABELS: Record<DeliveryChannel, string> = {
  sms: 'Texted',
  email: 'Emailed',
  screen: 'Shown on screen',
}
