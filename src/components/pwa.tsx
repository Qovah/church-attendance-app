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
 * Registers the worker, in production only.
 *
 * Not in dev: Vite serves modules unhashed there, so a cached asset survives
 * an edit and you end up debugging code you already changed.
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!import.meta.env.PROD) return
    if (!('serviceWorker' in navigator)) return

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
