/**
 * Client-safe presentation helpers for campaigns.
 *
 * These live here rather than in `src/lib/server/campaigns.ts` for a reason
 * that cost an hour to find: a server module's `createServerFn` exports are
 * split out and replaced with client stubs, but a *plain* exported value is
 * not. Importing one from a route therefore forces the browser to evaluate the
 * whole module — including its top-level `import { db } from '@/db'` — which
 * pulls `pg` into the client bundle, throws `Buffer is not defined` during
 * module init, and silently breaks hydration on every page in the app. The
 * symptom is not an error anyone sees: forms quietly fall back to native
 * submits and buttons stop responding.
 *
 * So the rule is: anything a component imports as a *value* must live in a
 * module that never imports the database.
 */
import type { SmsStatus } from '@/lib/server/campaigns'

/** Kept in one place so a status badge and its copy cannot drift apart. */
export const CAMPAIGN_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  queued: 'Queued',
  sending: 'Sending…',
  completed: 'Sent',
  partial: 'Partly sent',
  failed: 'Failed',
}

/** A campaign in one of these states can be sent, or resumed after a failure. */
export const RESUMABLE_STATUSES = new Set(['draft', 'partial'])

/**
 * Why sending is currently blocked or degraded, in words worth showing.
 *
 * Returns null when everything is ready. Phrased as an instruction rather than
 * an error because the usual cause — no approved Sender ID — is resolved by
 * messaging SimplySend, not by anything in this app.
 */
export function describeBlockedSend(status: SmsStatus): string | null {
  if (status.dryRun) {
    return `SMS is in dry-run mode (${status.reason ?? 'no credentials'}). Campaigns are recorded in full, but no texts leave the building and no credits are spent.`
  }
  if (!status.senderId || status.senders.length === 0) {
    return 'No Sender ID is configured. SimplySend must approve one over WhatsApp before anything can be sent.'
  }
  if (status.balance && !status.balance.ok) {
    return `Could not read the SimplySend balance: ${status.balance.error}`
  }
  return null
}
