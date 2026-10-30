/**
 * Installed-app plumbing: the service worker registration and the offline
 * warning.
 *
 * The banner is the important half. The worker deliberately does not fake
 * offline support (see public/sw.js), so when the signal goes the app stops
 * being able to save anything — and the way that shows up on its own is a
 * toast per failed tap, which on a roll of fifty names is just noise. One
 * persistent bar that says "not saving" is the honest version.
 */
import { useEffect, useState } from 'react'
import { WifiOff } from 'lucide-react'

/**
 * Registers the worker in production — and actively tears it down in dev.
 *
 * Not registering in dev is not enough, and assuming it was cost a long
 * debugging session. `pnpm start` serves a *production* build on
 * http://localhost:3000, the same origin `pnpm dev` uses, so one run of it
 * registers a worker that then survives the switch back to dev. A service
 * worker is scoped to an origin, and it does not care which build put it
 * there.
 *
 * What follows is ugly. The worker serves `destination === 'script'`
 * cache-first, which is correct for Vite's fingerprinted production output and
 * actively wrong for dev, where module URLs are unhashed and stable. So the
 * browser mixes stale modules from the old production build with fresh ones
 * from Vite — including two different copies of React and React Query. The
 * symptom is not a stale page but
 * `TypeError: can't access property "useContext", dispatcher is null`, thrown
 * from the first `useSuspenseQuery` on every lazily-loaded route, which reads
 * like an application bug and is not one.
 *
 * Hence: in dev, unregister anything already there and drop its caches.
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return

    if (!import.meta.env.PROD) {
      /*
       * `controller` is the worker currently intercepting this page's
       * requests. Unregistering does not evict it — it keeps serving until
       * the page is reloaded — so when one is present the modules already in
       * memory may be the stale ones, and reloading is the only way out.
       *
       * The sessionStorage flag is what stops that becoming a reload loop if
       * the teardown ever fails.
       */
      const controlled = navigator.serviceWorker.controller !== null
      const RELOAD_FLAG = 'ghlc-sw-dev-reloaded'

      void navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => Promise.all(registrations.map((r) => r.unregister())))
        .then(() => globalThis.caches?.keys())
        .then((keys) => Promise.all((keys ?? []).map((key) => globalThis.caches.delete(key))))
        .then(() => {
          if (!controlled || sessionStorage.getItem(RELOAD_FLAG)) return
          sessionStorage.setItem(RELOAD_FLAG, '1')
          console.warn(
            '[ghlc] Removed a service worker left over from a production build on this origin. Reloading once with fresh modules.',
          )
          location.reload()
        })
        .catch(() => {
          /* Best effort. A dev machine that cannot clear its own caches is
           * not something the app can do anything useful about. */
        })
      return
    }

    /*
     * After load, not during. Registration competes with the first render for
     * bandwidth, and on the 3G this is used on that trade is the wrong way
     * round — the roll needs to be on screen before anything is cached for
     * next week.
     */
    const register = () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        /* An app that works online without a worker is fine; failing to
         * register is not worth bothering anybody about. */
      })
    }

    if (document.readyState === 'complete') register()
    else {
      addEventListener('load', register)
      return () => removeEventListener('load', register)
    }
  }, [])

  return null
}

/**
 * A bar across the bottom while the device is offline.
 *
 * `navigator.onLine` is famously optimistic — it reports true for a Wi-Fi
 * network with no route to the internet — so this is a floor, not a
 * guarantee: false definitely means offline, true only means "an interface is
 * up". Server-function failures still surface their own errors, which covers
 * the case this misses.
 */
export function OfflineBanner() {
  /*
   * Starts true so the server render and the first client render agree.
   * Reading `navigator.onLine` during render would be a hydration mismatch,
   * and the effect corrects it within a frame.
   */
  const [online, setOnline] = useState(true)

  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    update()
    addEventListener('online', update)
    addEventListener('offline', update)
    return () => {
      removeEventListener('online', update)
      removeEventListener('offline', update)
    }
  }, [])

  if (online) return null

  return (
    <output
      aria-live="polite"
      /*
       * Above the mobile tab bar, which is the one thing that must not be
       * covered — somebody reading this needs to be able to leave the screen.
       */
      className="fixed inset-x-0 bottom-[4.5rem] z-50 mx-4 flex items-center gap-2.5 rounded-xl border border-destructive/40 bg-destructive px-4 py-3 text-sm text-destructive-foreground shadow-lg lg:bottom-4 lg:mx-auto lg:max-w-sm"
    >
      <WifiOff className="size-4 shrink-0" />
      <span>
        <span className="font-medium">No connection.</span> Nothing you tap now will be saved.
      </span>
    </output>
  )
}
