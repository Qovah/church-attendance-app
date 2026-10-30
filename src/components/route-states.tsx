/**
 * What a route shows when it is not showing data: an error, a missing thing,
 * or a wait.
 *
 * These exist because of a specific failure. The app had no error, not-found
 * or pending boundary anywhere — the router warned about it on every throw
 * ("The following error wasn't caught by any route!") — so a component that
 * suspended or threw took the *whole tree* with it. Opening /users and
 * refreshing the list blanked the screen, navigation and all, because
 * `useSuspenseQuery` re-suspends when its query is invalidated and there was
 * no boundary between it and the root to catch that.
 *
 * So the rule these encode: a route failing or loading is a thing that happens
 * **inside the page area**. The header and the navigation are how somebody gets
 * out of a broken screen, and they must survive it.
 *
 * Tone is deliberate. The people using this are church staff on a phone on a
 * Sunday morning, not engineers. Every state says what happened in plain words
 * and offers the one action worth taking. Stack traces are available but never
 * the first thing on screen.
 */
import { Link, useRouter } from '@tanstack/react-router'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { AlertTriangle, ArrowLeft, RotateCw, SearchX, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

/**
 * Network failures are the common case on mobile data and deserve different
 * words from a genuine bug — "try again" is useful advice for one and useless
 * for the other.
 *
 * Matched on message text because that is all a thrown `TypeError: Failed to
 * fetch` gives us; there is no error code to key off. Deliberately broad: a
 * false positive here costs a slightly wrong sentence, a false negative sends
 * somebody to find the developer when they only needed signal.
 */
function looksLikeNetwork(error: Error): boolean {
  const message = `${error.name} ${error.message}`.toLowerCase()
  return (
    message.includes('fetch') ||
    message.includes('network') ||
    message.includes('load failed') ||
    message.includes('connection')
  )
}

/**
 * The route-level error boundary.
 *
 * `reset` clears the boundary's own state; `router.invalidate()` is what
 * actually re-runs the loader. Both are needed — resetting alone re-renders the
 * same failed data and throws again, which looks like a dead button.
 */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter()
  /*
   * `error` is typed `unknown` because anything can be thrown, and in practice
   * something non-Error eventually is. Normalise once so the rendering below
   * cannot itself throw on `error.message` — an error screen that crashes
   * leaves nothing on the page at all.
   */
  const thrown = error instanceof Error ? error : new Error(String(error))
  const offline = looksLikeNetwork(thrown)

  const retry = () => {
    reset()
    void router.invalidate()
  }

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col items-start gap-4 py-10">
      <div className="flex size-11 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
        {offline ? <WifiOff className="size-5" /> : <AlertTriangle className="size-5" />}
      </div>

      <div className="space-y-1.5">
        <h1 className="font-display text-2xl font-light">
          {offline ? 'Could not reach the server' : 'Something went wrong on this page'}
        </h1>
        <p className="text-sm text-muted-foreground">
          {offline
            ? 'Your connection dropped while this page was loading. Nothing was saved or lost — find signal and try again.'
            : 'This page failed to load. The rest of the app still works, so you can move on and come back to it.'}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={retry} className="h-11">
          <RotateCw className="size-4" />
          Try again
        </Button>
        <Button asChild variant="outline" className="h-11">
          <Link to="/dashboard">
            <ArrowLeft className="size-4" />
            Back to dashboard
          </Link>
        </Button>
      </div>

      {/*
       * Collapsed, not hidden. Nobody taking attendance needs this, but the
       * person they phone about it does — and "it just said something went
       * wrong" is a useless bug report.
       */}
      <details className="w-full">
        <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
          Technical details
        </summary>
        <pre className="mt-2 max-h-56 overflow-auto rounded-lg border bg-muted/40 p-3 text-xs break-words whitespace-pre-wrap">
          {thrown.message}
          {thrown.stack ? `\n\n${thrown.stack}` : null}
        </pre>
      </details>
    </div>
  )
}

/**
 * A URL that does not exist, or a record that no longer does.
 *
 * `what` lets a route say "That member" instead of "That page" — a member can
 * be deleted or merged away while somebody holds the link, and the honest
 * answer there is different from a mistyped address.
 */
export function RouteNotFound({ what }: { what?: string }) {
  /*
   * A mistyped URL and a deleted record are both 404s and want different
   * sentences. "It may have been merged into another record" is good advice
   * about a member and nonsense about a misspelled address, so the explanation
   * follows whether a caller named a record.
   */
  const subject = what ?? 'That page'
  const isRecord = what !== undefined

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col items-start gap-4 py-10">
      <div className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <SearchX className="size-5" />
      </div>

      <div className="space-y-1.5">
        <h1 className="font-display text-2xl font-light">{subject} does not exist</h1>
        <p className="text-sm text-muted-foreground">
          {isRecord
            ? 'It may have been deleted, or merged into another record — merging duplicates does that. Try searching for the person instead.'
            : 'Check the address for a typo. If you followed a link from inside the app, it is out of date.'}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button asChild className="h-11">
          <Link to="/dashboard">
            <ArrowLeft className="size-4" />
            Back to dashboard
          </Link>
        </Button>
        <Button asChild variant="outline" className="h-11">
          <Link to="/members">Browse members</Link>
        </Button>
      </div>
    </div>
  )
}

/**
 * The default waiting state: a page heading and a few rows.
 *
 * Shaped like the content rather than a spinner, because every screen in this
 * app is a heading over a list, and a skeleton that matches stops the layout
 * jumping when the data lands.
 *
 * `rows` is the only knob — enough to tell a four-row settings page from a
 * nine-hundred-row roster without inventing a skeleton per screen.
 */
export function RoutePending({ rows = 6 }: { rows?: number }) {
  return (
    <div className="mx-auto w-full max-w-5xl" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>

      <div className="space-y-2.5">
        <Skeleton className="h-8 w-52" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>

      <div className="mt-8 space-y-3">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-4 rounded-xl border p-4">
            <Skeleton className="size-10 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-44 max-w-full" />
              <Skeleton className="h-3 w-28 max-w-full" />
            </div>
            <Skeleton className="hidden h-4 w-16 sm:block" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Waiting state for the statistic grids on the dashboard and reports. */
export function RoutePendingCards({ cards = 4 }: { cards?: number }) {
  return (
    <div className="mx-auto w-full max-w-5xl" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>

      <div className="space-y-2.5">
        <Skeleton className="h-8 w-52" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>

      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className="space-y-3 rounded-xl border p-5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-9 w-20" />
            <Skeleton className="h-3 w-full" />
          </div>
        ))}
      </div>
    </div>
  )
}
