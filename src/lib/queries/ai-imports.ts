/**
 * Client-safe React Query options for the AI bulk importer.
 *
 * Lives outside `src/lib/server/ai-imports.ts` so that module stays
 * all-`createServerFn` and keeps being stubbed out of the browser bundle
 * (CLAUDE.md §1). One plain export in there and the drizzle schema ships.
 */
import { fetchMemberDraft, fetchMemberDrafts } from '@/lib/server/ai-imports'

export const memberDraftsQueryOptions = {
  queryKey: ['ai-import-drafts'] as const,
  queryFn: () => fetchMemberDrafts(),
}

export const memberDraftQueryOptions = (draftId: string) => ({
  queryKey: ['ai-import-draft', draftId] as const,
  queryFn: () => fetchMemberDraft({ data: { draftId } }),
})
