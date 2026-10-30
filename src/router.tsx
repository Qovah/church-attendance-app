import { QueryClient } from '@tanstack/react-query'
import { createRouter } from '@tanstack/react-router'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'
import { RouteError, RouteNotFound, RoutePending } from './components/route-states'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  // One QueryClient per request on the server; one per tab on the client.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // Attendance marking retries on flaky mobile data rather than failing.
        retry: 2,
      },
    },
  })

  const router = createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    scrollRestoration: true,

    /*
     * Boundaries for every route, set once here rather than repeated per file.
     *
     * Without them a single route throwing took the whole application down: the
     * router logged "The following error wasn't caught by any route!" and React
     * unmounted everything, navigation included, leaving a blank screen. The
     * same applied to waiting — `useSuspenseQuery` re-suspends when its query is
     * invalidated, so refreshing the user list blanked the app mid-render.
     *
     * A route can still override any of these; these are the floor, and the
     * floor is what was missing.
     */
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: () => <RouteNotFound />,
    defaultPendingComponent: () => <RoutePending />,

    /*
     * Show the skeleton only once a wait is perceptible, then keep it up long
     * enough to read. Without the minimum, a fast response flashes a skeleton
     * for one frame, which reads as a glitch rather than as loading.
     */
    defaultPendingMs: 300,
    defaultPendingMinMs: 500,
  })

  // Replaces the deprecated `routerWithQueryClient` integration.
  setupRouterSsrQueryIntegration({ router, queryClient })

  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
