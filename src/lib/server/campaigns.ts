/**
 * SMS campaigns (ARCHITECTURE.md §8).
 *
 * This is the only module in the app that spends money, and the only one whose
 * mistakes cannot be undone — an SMS, once delivered, cannot be recalled. So
 * it is written defensively in ways the rest of the codebase is not:
 *
 * **1. Sending is claimed, not just started.** `sendCampaign` flips the status
 * to `sending` with a conditional UPDATE and proceeds only if that UPDATE
 * actually changed a row. Two people pressing Send at the same moment — or one
 * person double-tapping on a slow phone — is otherwise a second full campaign.
 * The database, not the UI, is what prevents it.
 *
 * **2. Sending is resumable, and resuming never re-sends.** Batches are rows
 * with a unique `(campaign_id, batch_index)`. A batch that already reached the
 * provider is skipped on a retry, so recovering from a crash, a timeout or an
 * exhausted balance costs nothing and duplicates nobody.
 *
 * **3. Batches are small and cell-shaped.** SimplySend accepts 1,000
 * recipients per call but reports delivery only per campaign — `{total,
 * delivered, pending, failed}` with no per-message IDs. One 200-recipient call
 * reporting "12 failed" names nobody. Twenty-five-recipient batches grouped by
 * cell turn that into "12 failures, all in Grace Cell", which a human can act
 * on.
 *
 * **4. Running out of credit stops the run.** On a 402 the loop breaks instead
 * of grinding through thirty more batches that will all fail the same way, and
 * the campaign is left `partial` — which is precisely the state a resume
 * expects.
 */
import { createServerFn } from '@tanstack/react-start'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import {
  groups,
  members,
  savedSegments,
  smsBatches,
  smsCampaigns,
  smsRecipients,
  user as userTable,
} from '@/db/schema'
import { can } from '@/lib/permission-catalog'
import { formatPhoneForDisplay } from '@/lib/phone'
import {
  defaultSmsSender,
  getSmsProvider,
  isApprovedSender,
  smsProviderStatus,
  smsSenders,
} from '@/lib/sms'
import { PREFERRED_BATCH_SIZE, estimateUnits, renderTemplate } from '@/lib/sms/types'
import type { SegmentRecipient } from '@/lib/server/segment-engine'
import {
  describeSegment,
  resolveSegment,
  segmentDefinitionSchema,
} from '@/lib/server/segment-engine'
import { recordAudit } from '@/lib/server/audit'
import { requirePermission } from '@/lib/server/middleware'
import { byName } from '@/lib/server/roster-filters'

/* ------------------------------------------------------------------ */
/* Provider status                                                     */
/* ------------------------------------------------------------------ */

export type SmsStatus = {
  configured: boolean
  dryRun: boolean
  reason?: string
  /** The default sender — what an unattended send goes out as. */
  senderId: string | null
  /**
   * Every approved sender name, for the compose screen's picker.
   *
   * Sent from here rather than exported as a constant from a client-safe
   * module because the list is environment configuration, not a shared enum:
   * preview and production have different approvals.
   */
  senders: string[]
  balance: { ok: true; balance: number; unit: string } | { ok: false; error: string } | null
}

/**
 * Whether sending is actually possible, and what it would cost against.
 *
 * Surfaced in the UI rather than discovered at send time: the Sender ID has to
 * be approved by SimplySend over WhatsApp before anything can go out, so "not
 * configured" is an expected state for a while and needs to read as a clear
 * instruction instead of a crash.
 */
export const fetchSmsStatus = createServerFn({ method: 'GET' })
  .middleware([requirePermission('sms.read')])
  .handler(async (): Promise<SmsStatus> => {
    const status = smsProviderStatus()
    const balance = await getSmsProvider().balance()

    return {
      ...status,
      senderId: defaultSmsSender(),
      senders: smsSenders(),
      balance: balance.ok
        ? { ok: true, balance: balance.balance, unit: balance.unit }
        : { ok: false, error: balance.error },
    }
  })

/* ------------------------------------------------------------------ */
/* Draft                                                               */
/* ------------------------------------------------------------------ */

const draftInput = z.object({
  name: z.string().trim().min(2).max(80),
  messageTemplate: z.string().trim().min(2).max(1600),
  /** Either a saved segment, or an inline one-off definition. */
  segmentId: z.string().uuid().nullable().default(null),
  definition: segmentDefinitionSchema.nullable().default(null),
  /**
   * Which approved sender name this goes out as. Null means "the default".
   *
   * Only shape is checked here; whether the name is *approved* is checked in
   * the handler against the env allowlist, because a Zod enum built at module
   * scope would freeze the list into the bundle at build time.
   */
  senderId: z.string().trim().min(1).max(64).nullable().default(null),
})

export const createCampaign = createServerFn({ method: 'POST' })
  .middleware([requirePermission('sms.create')])
  .validator((data: unknown) => draftInput.parse(data))
  .handler(async ({ data, context }): Promise<{ id: string }> => {
    /*
     * A Sender ID is mandatory to *send*, but not to draft in dry-run mode.
     *
     * SimplySend approves Sender IDs by hand over WhatsApp, with no stated
     * turnaround. Requiring one to draft would mean the whole feature — and
     * any staff training on it — sat idle waiting for a reply from a third
     * party. Dry run exists exactly for that gap: nothing leaves the building,
     * so the sender name is irrelevant and a labelled placeholder is honest.
     * A live send still refuses, below and in the provider itself.
     */
    const dryRun = smsProviderStatus().dryRun

    /*
     * A picked sender is checked against the approved list here, not trusted.
     * The dropdown on the compose screen is UX; this handler is a public POST
     * endpoint, so `senderId` is an arbitrary caller-supplied string until
     * proven otherwise. Sending as an unapproved name is not merely rejected
     * by the provider — it is impersonation, so it fails closed even in dry
     * run, where it would otherwise be recorded as if it were legitimate.
     */
    const requested = data.senderId?.trim() || null
    if (requested && !isApprovedSender(requested)) {
      const approved = smsSenders()
      throw new Error(
        approved.length > 0
          ? `"${requested}" is not an approved sender name. Approved: ${approved.join(', ')}.`
          : `"${requested}" is not an approved sender name, and none are configured for this environment.`,
      )
    }

    const senderId = requested ?? defaultSmsSender() ?? (dryRun ? 'DRY-RUN' : '')
    if (!senderId) {
      throw new Error(
        'No SimplySend Sender ID is configured. SimplySend must approve one over WhatsApp before a campaign can be created.',
      )
    }
    if (!data.segmentId && !data.definition) {
      throw new Error('A campaign needs a segment — either a saved one or a set of filters.')
    }

    const [created] = await db
      .insert(smsCampaigns)
      .values({
        name: data.name,
        messageTemplate: data.messageTemplate,
        senderId,
        segmentId: data.segmentId,
        requestedBy: context.user.id,
        status: 'draft',
      })
      .returning({ id: smsCampaigns.id })

    if (!created) throw new Error('Could not create that campaign.')

    /*
     * An inline definition is stored as a saved segment named after the
     * campaign, because `sms_campaigns` has nowhere else to keep it and a
     * campaign whose audience cannot be reconstructed is not auditable. It is
     * marked in the description so the segment list can tell a deliberate,
     * reusable segment apart from this bookkeeping.
     */
    if (!data.segmentId && data.definition) {
      const [segment] = await db
        .insert(savedSegments)
        .values({
          name: `Campaign: ${data.name} (${new Date().toISOString().slice(0, 10)})`,
          description: 'Created inline for a single campaign.',
          definition: data.definition,
          createdBy: context.user.id,
        })
        .returning({ id: savedSegments.id })

      if (segment) {
        await db
          .update(smsCampaigns)
          .set({ segmentId: segment.id })
          .where(eq(smsCampaigns.id, created.id))
      }
    }

    await recordAudit({
      actorUserId: context.user.id,
      action: 'sms.campaign.drafted',
      entityType: 'sms_campaign',
      entityId: created.id,
      /*
       * `senderId` is audited because it is the name ~1,000 people see the
       * text come from. "Which of our two senders did that go out as?" is a
       * question that gets asked after the fact, and the campaign row alone
       * would not say whether it was chosen or inherited from the default.
       */
      after: {
        name: data.name,
        messageTemplate: data.messageTemplate,
        senderId,
        senderPicked: requested !== null,
      },
    })

    return { id: created.id }
  })

/* ------------------------------------------------------------------ */
/* Send                                                                */
/* ------------------------------------------------------------------ */

/**
 * Group recipients into provider calls.
 *
 * Cell-shaped on purpose (see the header): a batch that maps onto a real cell
 * turns an anonymous "12 failed" into a conversation with one leader. Members
 * with no cell are batched among themselves rather than padded into somebody
 * else's, so a failure there is also attributable.
 */
function intoBatches(
  recipients: SegmentRecipient[],
  cellOf: Map<string, string | null>,
): SegmentRecipient[][] {
  const byCell = new Map<string, SegmentRecipient[]>()
  for (const r of recipients) {
    const key = cellOf.get(r.memberId) ?? 'unassigned'
    const list = byCell.get(key)
    if (list) list.push(r)
    else byCell.set(key, [r])
  }

  const batches: SegmentRecipient[][] = []
  // Sorted so batch indices are stable across a resume.
  for (const key of [...byCell.keys()].toSorted()) {
    const list = byCell.get(key) ?? []
    for (let i = 0; i < list.length; i += PREFERRED_BATCH_SIZE) {
      batches.push(list.slice(i, i + PREFERRED_BATCH_SIZE))
    }
  }
  return batches
}

export type SendOutcome = {
  campaignId: string
  status: 'completed' | 'partial' | 'failed'
  dryRun: boolean
  recipients: number
  unitsUsed: number
  batches: { sent: number; failed: number; skipped: number }
  /** Set when the run stopped early, e.g. credits ran out. */
  stoppedBecause?: string
  errors: string[]
}

export const sendCampaign = createServerFn({ method: 'POST' })
  .middleware([requirePermission('sms.send')])
  .validator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }): Promise<SendOutcome> => {
    const campaign = await db.query.smsCampaigns.findFirst({
      where: eq(smsCampaigns.id, data.id),
    })
    if (!campaign) throw new Error('That campaign no longer exists.')

    /*
     * Claim it. Only a draft or a half-finished run may be sent; `sending`,
     * `completed` and `failed` are all refused. Because the guard is the WHERE
     * clause of an UPDATE, two simultaneous presses cannot both win it.
     */
    const [claimed] = await db
      .update(smsCampaigns)
      .set({ status: 'sending', sentAt: campaign.sentAt ?? new Date() })
      .where(and(eq(smsCampaigns.id, data.id), inArray(smsCampaigns.status, ['draft', 'partial'])))
      .returning({ id: smsCampaigns.id })

    if (!claimed) {
      throw new Error(
        campaign.status === 'sending'
          ? 'That campaign is already being sent right now.'
          : `That campaign has already been sent (status: ${campaign.status}).`,
      )
    }

    const errors: string[] = []
    let stoppedBecause: string | undefined

    try {
      /* The predicate is re-evaluated here, at send time. Never a frozen list. */
      const segment = campaign.segmentId
        ? await db.query.savedSegments.findFirst({
            where: eq(savedSegments.id, campaign.segmentId),
          })
        : undefined

      const parsedDefinition = segmentDefinitionSchema.safeParse(segment?.definition ?? {})
      if (!parsedDefinition.success) {
        throw new Error('This campaign’s segment is no longer valid and cannot be resolved.')
      }

      const resolution = await resolveSegment(parsedDefinition.data)
      if (resolution.recipients.length === 0) {
        await db
          .update(smsCampaigns)
          .set({ status: 'failed', completedAt: new Date() })
          .where(eq(smsCampaigns.id, data.id))
        return {
          campaignId: data.id,
          status: 'failed',
          dryRun: smsProviderStatus().dryRun,
          recipients: 0,
          unitsUsed: 0,
          batches: { sent: 0, failed: 0, skipped: 0 },
          errors: ['Nobody matches this segment, so there was nothing to send.'],
        }
      }

      const provider = getSmsProvider()
      const dryRun = smsProviderStatus().dryRun
      const estimate = estimateUnits(campaign.messageTemplate, resolution.recipients.length)

      /*
       * Pre-flight the balance so an underfunded campaign fails before it
       * starts rather than halfway through, leaving half a congregation
       * texted. Only enforced when the provider reports a usable figure: a
       * balance endpoint that is down must not become a reason nobody can send
       * anything.
       */
      const balance = await provider.balance()
      if (balance.ok && Number.isFinite(balance.balance) && balance.balance < estimate.totalUnits) {
        await db.update(smsCampaigns).set({ status: 'draft' }).where(eq(smsCampaigns.id, data.id))
        throw new Error(
          `Not enough SMS credit: this needs about ${estimate.totalUnits} units and the account has ${balance.balance}. Top up and try again — nothing has been sent.`,
        )
      }

      const cellRows = await db
        .select({ id: members.id, cellId: members.primaryCellId })
        .from(members)
        .where(
          inArray(
            members.id,
            resolution.recipients.map((r) => r.memberId),
          ),
        )
      const cellOf = new Map(cellRows.map((r) => [r.id, r.cellId]))

      /*
       * The recipient roster is ours, not the provider's — they give no
       * per-message IDs, so this table is the only record of who a campaign
       * was aimed at and what each person was supposed to receive. Written
       * before the first call so a crash mid-send still leaves evidence.
       */
      await db
        .insert(smsRecipients)
        .values(
          resolution.recipients.map((r) => ({
            campaignId: data.id,
            memberId: r.memberId,
            phoneE164: r.phoneE164,
            renderedMessage: renderTemplate(campaign.messageTemplate, {
              phoneE164: r.phoneE164,
              firstname: r.givenName ?? undefined,
              lastname: r.familyName ?? undefined,
            }),
          })),
        )
        .onConflictDoNothing({ target: [smsRecipients.campaignId, smsRecipients.memberId] })

      const batches = intoBatches(resolution.recipients, cellOf)

      /* Batches already away are never re-sent — this is what makes resume safe. */
      const existing = await db
        .select({ batchIndex: smsBatches.batchIndex, status: smsBatches.status })
        .from(smsBatches)
        .where(eq(smsBatches.campaignId, data.id))
      const alreadySent = new Set(
        existing
          .filter((b) => b.status !== 'pending' && b.status !== 'failed')
          .map((b) => b.batchIndex),
      )

      let sent = 0
      let failed = 0
      let skipped = 0
      let unitsUsed = 0

      for (const [index, batch] of batches.entries()) {
        if (alreadySent.has(index)) {
          skipped += 1
          continue
        }

        const [row] = await db
          .insert(smsBatches)
          .values({
            campaignId: data.id,
            batchIndex: index,
            recipientsCount: batch.length,
            status: 'pending',
          })
          .onConflictDoUpdate({
            target: [smsBatches.campaignId, smsBatches.batchIndex],
            set: { recipientsCount: batch.length },
          })
          .returning({ id: smsBatches.id })

        const result = await provider.send({
          recipients: batch.map((r) => ({
            phoneE164: r.phoneE164,
            firstname: r.givenName ?? undefined,
            lastname: r.familyName ?? undefined,
          })),
          message: campaign.messageTemplate,
          sender: campaign.senderId,
        })

        if (row) {
          await db
            .update(smsBatches)
            .set(
              result.ok
                ? {
                    status: 'sent',
                    providerCampaignId: result.providerCampaignId,
                    unitsUsed: result.unitsUsed,
                    pagesPerMessage: result.pagesPerMessage,
                    error: null,
                  }
                : { status: 'failed', error: result.error },
            )
            .where(eq(smsBatches.id, row.id))

          await db
            .update(smsRecipients)
            .set({ batchId: row.id })
            .where(
              and(
                eq(smsRecipients.campaignId, data.id),
                inArray(
                  smsRecipients.memberId,
                  batch.map((r) => r.memberId),
                ),
              ),
            )
        }

        if (result.ok) {
          sent += 1
          unitsUsed += result.unitsUsed ?? estimate.partsPerMessage * batch.length
        } else {
          failed += 1
          errors.push(`Batch ${index + 1}: ${result.error}`)

          /* Out of credit — stop. Thirty more identical failures help nobody. */
          if (result.status === 402) {
            stoppedBecause = 'The SimplySend account ran out of credit part-way through.'
            break
          }
          /* A bad key or a rejected Sender ID will reject every batch too. */
          if (result.status === 401) {
            stoppedBecause = 'SimplySend rejected our credentials, so the run was stopped.'
            break
          }
        }
      }

      const status = failed === 0 ? 'completed' : sent > 0 || skipped > 0 ? 'partial' : 'failed'

      await db
        .update(smsCampaigns)
        .set({
          status,
          dryRun,
          recipientsCount: resolution.recipients.length,
          unitsUsed,
          completedAt: status === 'partial' ? null : new Date(),
        })
        .where(eq(smsCampaigns.id, data.id))

      await recordAudit({
        actorUserId: context.user.id,
        action: 'sms.campaign.sent',
        entityType: 'sms_campaign',
        entityId: data.id,
        after: {
          status,
          dryRun,
          recipients: resolution.recipients.length,
          unitsUsed,
          batches: { sent, failed, skipped },
          excluded: resolution.excluded,
          segment: describeSegment(parsedDefinition.data),
        },
      })

      return {
        campaignId: data.id,
        status,
        dryRun,
        recipients: resolution.recipients.length,
        unitsUsed,
        batches: { sent, failed, skipped },
        ...(stoppedBecause ? { stoppedBecause } : {}),
        errors,
      }
    } catch (cause) {
      /*
       * Never leave a campaign stuck in `sending`, or it can never be retried:
       * the claim above only accepts `draft` and `partial`. `partial` is the
       * honest state after a crash, because some batches may well have gone.
       */
      await db
        .update(smsCampaigns)
        .set({ status: 'partial' })
        .where(and(eq(smsCampaigns.id, data.id), eq(smsCampaigns.status, 'sending')))
      throw cause
    }
  })

/* ------------------------------------------------------------------ */
/* Reconciliation                                                      */
/* ------------------------------------------------------------------ */

const RECONCILE_AFTER_MINUTES = 60

/**
 * Poll `/api-report` for batches whose delivery outcome we still don't know.
 *
 * SimplySend's webhook is the fast path, but it is **never retried** and a
 * dropped one is lost forever, so this is the safety net. Only batches older
 * than an hour are polled: delivery to a Ghanaian handset is not instant, and
 * polling a two-minute-old batch just records "pending" and learns nothing.
 */
export const reconcileCampaigns = createServerFn({ method: 'POST' })
  .middleware([requirePermission('sms.send')])
  .validator((data: unknown) =>
    z
      .object({ campaignId: z.string().uuid().nullable().default(null) })
      .default({ campaignId: null })
      .parse(data ?? {}),
  )
  .handler(
    async ({ data, context }): Promise<{ polled: number; updated: number; errors: string[] }> => {
      const cutoff = new Date(Date.now() - RECONCILE_AFTER_MINUTES * 60_000)

      /*
       * One campaign named = a person pressed "Check delivery" and wants an
       * answer now. No campaign named = the background sweep, which must be
       * gentle: it only touches batches that are at least an hour old and have
       * not been polled within the hour.
       *
       * The age floor matters. Without it the sweep polls every batch the moment
       * it is sent, records "pending" — which is all the provider can say that
       * early — and learns nothing, while making one HTTP call per batch every
       * time it runs.
       */
      const onDemand = Boolean(data.campaignId)
      const stale = await db
        .select({ id: smsBatches.id, providerCampaignId: smsBatches.providerCampaignId })
        .from(smsBatches)
        .where(
          and(
            isNotNull(smsBatches.providerCampaignId),
            inArray(smsBatches.status, ['sent', 'partial']),
            data.campaignId ? eq(smsBatches.campaignId, data.campaignId) : undefined,
            onDemand
              ? undefined
              : and(
                  lt(smsBatches.createdAt, cutoff),
                  or(isNull(smsBatches.lastPolledAt), lt(smsBatches.lastPolledAt, cutoff)),
                ),
          ),
        )
        .limit(50)

      const provider = getSmsProvider()
      const errors: string[] = []
      let updated = 0

      for (const batch of stale) {
        if (!batch.providerCampaignId) continue
        const report = await provider.report(batch.providerCampaignId)

        if (!report.ok) {
          errors.push(report.error)
          await db
            .update(smsBatches)
            .set({ lastPolledAt: new Date(), error: report.error })
            .where(eq(smsBatches.id, batch.id))
          continue
        }

        const { total, delivered, pending, failed } = report.summary
        /*
         * Only settle a batch once nothing is pending. A batch with deliveries
         * still in flight stays `sent` so the next run picks it up again —
         * recording "partial" early would raise a follow-up for a text that
         * arrives ten minutes later.
         */
        const settled = pending === 0 && total > 0
        await db
          .update(smsBatches)
          .set({
            summaryTotal: total,
            summaryDelivered: delivered,
            summaryPending: pending,
            summaryFailed: failed,
            lastPolledAt: new Date(),
            error: null,
            ...(settled
              ? { status: failed > 0 ? ('partial' as const) : ('completed' as const) }
              : {}),
          })
          .where(eq(smsBatches.id, batch.id))

        updated += 1
      }

      /*
       * Audited only when a person asked for it.
       *
       * The background sweep runs on a timer against every unsettled batch and
       * usually changes nothing a human would recognise as an event; logging it
       * would add rows faster than every other action in the app combined and
       * bury them. An on-demand "Check delivery" is somebody deciding to go and
       * ask the provider about a specific campaign, which is worth a row.
       */
      if (data.campaignId) {
        await recordAudit({
          actorUserId: context.user.id,
          action: 'sms.campaign.reconciled',
          entityType: 'sms_campaign',
          entityId: data.campaignId,
          after: { batchesPolled: stale.length, batchesUpdated: updated },
        })
      }

      return { polled: stale.length, updated, errors }
    },
  )

/* ------------------------------------------------------------------ */
/* History                                                             */
/* ------------------------------------------------------------------ */

export type CampaignRow = {
  id: string
  name: string
  status: string
  dryRun: boolean
  recipientsCount: number
  unitsUsed: number
  requestedByName: string | null
  createdAt: string
  sentAt: string | null
}

export const fetchCampaigns = createServerFn({ method: 'GET' })
  .middleware([requirePermission('sms.read')])
  .handler(async (): Promise<CampaignRow[]> => {
    const rows = await db
      .select({
        id: smsCampaigns.id,
        name: smsCampaigns.name,
        status: smsCampaigns.status,
        dryRun: smsCampaigns.dryRun,
        recipientsCount: smsCampaigns.recipientsCount,
        unitsUsed: smsCampaigns.unitsUsed,
        requestedByName: userTable.name,
        createdAt: smsCampaigns.createdAt,
        sentAt: smsCampaigns.sentAt,
      })
      .from(smsCampaigns)
      .leftJoin(userTable, eq(userTable.id, smsCampaigns.requestedBy))
      .orderBy(desc(smsCampaigns.createdAt))
      .limit(100)

    return rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      sentAt: r.sentAt?.toISOString() ?? null,
    }))
  })

export type CampaignDetail = {
  id: string
  name: string
  messageTemplate: string
  senderId: string
  status: string
  dryRun: boolean
  recipientsCount: number
  unitsUsed: number
  requestedByName: string | null
  createdAt: string
  sentAt: string | null
  completedAt: string | null
  segmentDescription: string[]
  batches: {
    id: string
    batchIndex: number
    recipientsCount: number
    status: string
    providerCampaignId: string | null
    delivered: number | null
    failed: number | null
    pending: number | null
    error: string | null
  }[]
  recipients: {
    memberId: string
    displayName: string
    phoneDisplay: string | null
    batchIndex: number | null
    batchStatus: string | null
  }[]
  canSeeContacts: boolean
}

export const fetchCampaign = createServerFn({ method: 'GET' })
  .middleware([requirePermission('sms.read')])
  .validator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }): Promise<CampaignDetail> => {
    const campaign = await db.query.smsCampaigns.findFirst({
      where: eq(smsCampaigns.id, data.id),
    })
    if (!campaign) throw new Error('That campaign no longer exists.')

    const [requester, segment, batchRows, recipientRows] = await Promise.all([
      campaign.requestedBy
        ? db.query.user.findFirst({ where: eq(userTable.id, campaign.requestedBy) })
        : undefined,
      campaign.segmentId
        ? db.query.savedSegments.findFirst({ where: eq(savedSegments.id, campaign.segmentId) })
        : undefined,
      db
        .select()
        .from(smsBatches)
        .where(eq(smsBatches.campaignId, data.id))
        .orderBy(smsBatches.batchIndex),
      db
        .select({
          memberId: smsRecipients.memberId,
          displayName: members.displayName,
          phoneE164: smsRecipients.phoneE164,
          batchId: smsRecipients.batchId,
        })
        .from(smsRecipients)
        .innerJoin(members, eq(members.id, smsRecipients.memberId))
        .where(eq(smsRecipients.campaignId, data.id))
        .orderBy(asc(byName)),
    ])

    const parsed = segmentDefinitionSchema.safeParse(segment?.definition ?? {})
    /*
     * Named members are resolved here too, so a campaign aimed at one person
     * still reads as their name months later. Without it the history says
     * "1 named person" and the only record of who it reached is the recipient
     * table further down — which is correct but not what someone scanning the
     * audience summary is reading.
     */
    const namedIds = parsed.success ? (parsed.data.memberIds ?? []) : []
    const [cells, ministries, named] = await Promise.all([
      db.select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.type, 'cell')),
      db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .where(eq(groups.type, 'ministry')),
      namedIds.length > 0
        ? db
            .select({ id: members.id, name: members.displayName })
            .from(members)
            .where(inArray(members.id, namedIds))
        : Promise.resolve([]),
    ])

    const batchById = new Map(batchRows.map((b) => [b.id, b]))
    const canSeeContacts = can(context.permissions, 'members.read.phone')

    return {
      id: campaign.id,
      name: campaign.name,
      messageTemplate: campaign.messageTemplate,
      senderId: campaign.senderId,
      status: campaign.status,
      dryRun: campaign.dryRun,
      recipientsCount: campaign.recipientsCount,
      unitsUsed: campaign.unitsUsed,
      requestedByName: requester?.name ?? null,
      createdAt: campaign.createdAt.toISOString(),
      sentAt: campaign.sentAt?.toISOString() ?? null,
      completedAt: campaign.completedAt?.toISOString() ?? null,
      segmentDescription: parsed.success
        ? describeSegment(parsed.data, {
            cells: new Map(cells.map((c) => [c.id, c.name])),
            ministries: new Map(ministries.map((m) => [m.id, m.name])),
            members: new Map(named.map((m) => [m.id, m.name])),
          })
        : ['This segment can no longer be read.'],
      batches: batchRows.map((b) => ({
        id: b.id,
        batchIndex: b.batchIndex,
        recipientsCount: b.recipientsCount,
        status: b.status,
        providerCampaignId: b.providerCampaignId,
        delivered: b.summaryDelivered,
        failed: b.summaryFailed,
        pending: b.summaryPending,
        error: b.error,
      })),
      recipients: recipientRows.map((r) => {
        const batch = r.batchId ? batchById.get(r.batchId) : undefined
        return {
          memberId: r.memberId,
          displayName: r.displayName,
          phoneDisplay: canSeeContacts ? formatPhoneForDisplay(r.phoneE164) : null,
          batchIndex: batch?.batchIndex ?? null,
          batchStatus: batch?.status ?? null,
        }
      }),
      canSeeContacts,
    }
  })

/*
 * Query options and presentation helpers (status labels,
 * `describeBlockedSend`) deliberately do NOT live here: see
 * src/lib/queries/campaigns.ts and src/lib/sms/display.ts. A plain value
 * exported from this module and imported by a component forces the browser to
 * evaluate this file, which imports `db` and breaks hydration app-wide.
 */
