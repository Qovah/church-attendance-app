/**
 * Client-safe React Query options for SMS campaigns.
 *
 * `src/lib/server/campaigns.ts` must export server functions and types only,
 * or routes importing these objects would evaluate it in the browser — which
 * means `pg` in the client bundle and hydration dying app-wide (CLAUDE.md §1).
 * Presentation helpers for the same area live in `src/lib/sms/display.ts` for
 * exactly the same reason.
 */
import { fetchBirthdayAutomation } from '@/lib/server/birthdays'
import { fetchCampaign, fetchCampaigns, fetchSmsStatus } from '@/lib/server/campaigns'

export const smsStatusQueryOptions = {
  queryKey: ['sms-status'] as const,
  queryFn: () => fetchSmsStatus(),
}

export const campaignsQueryOptions = {
  queryKey: ['sms-campaigns'] as const,
  queryFn: () => fetchCampaigns(),
}

export const campaignQueryOptions = (id: string) => ({
  queryKey: ['sms-campaign', id] as const,
  queryFn: () => fetchCampaign({ data: { id } }),
})

/**
 * The birthday automation's settings and today's list. Separate query from
 * the campaign history because the two screens refresh for different reasons.
 */
export const birthdayAutomationQueryOptions = {
  queryKey: ['birthday-automation'],
  queryFn: () => fetchBirthdayAutomation(),
}
