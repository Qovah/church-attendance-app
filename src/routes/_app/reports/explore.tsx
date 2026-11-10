import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { RoutePendingCards } from '@/components/route-states'
import { filtersFromSearch, reportSearchSchema } from '@/components/reports/report-search'
import { ReportView } from '@/components/reports/report-view'
import { churchReportQueryOptions } from '@/lib/queries/church-reports'

export const Route = createFileRoute('/_app/reports/explore')({
  validateSearch: reportSearchSchema,
  loaderDeps: ({ search }) => ({
    area: search.area ?? 'people',
    filters: filtersFromSearch(search),
  }),
  loader: async ({ context, deps }) => {
    await context.queryClient.fetchQuery(churchReportQueryOptions(deps.area, deps.filters))
    return deps
  },
  pendingComponent: () => <RoutePendingCards />,
  component: ReportExplorePage,
})

function ReportExplorePage() {
  const { area, filters } = Route.useLoaderData()
  const queryClient = useQueryClient()
  const { data, isFetching } = useSuspenseQuery(churchReportQueryOptions(area, filters))
  const navigate = useNavigate({ from: Route.fullPath })
  const router = useRouter()
  const pending = useRouterState({ select: (state) => state.isLoading })
  return (
    <ReportView
      report={data}
      pending={pending || isFetching}
      onApply={(next) => {
        void navigate({ search: { area, ...next } })
      }}
      onRefresh={() => {
        void queryClient.invalidateQueries({ queryKey: ['report', 'church'] })
        void router.invalidate()
      }}
    />
  )
}
