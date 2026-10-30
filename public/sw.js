/**
 * Service worker for the GHLC attendance app.
 *
 * What this deliberately does NOT do is work offline.
 *
 * It would be easy to precache the app shell so the thing opens with no
 * signal, and it would be actively dangerous. Every write in this app —
 * marking a member present, closing a roll — is a server function call. A
 * cached shell would let a cell leader open the app in a basement, tap fifty
 * names, watch each one light up, press "Done", and lose all of it. The app
 * cannot tell them otherwise, because the code that would say so is the code
 * that needs the network. A blank page with "no internet" is a worse
 * experience and a far better outcome: they go and find signal, and the
 * fifty taps still happen.
 *
 * Doing it properly means an outbox — queued mutations in IndexedDB, replayed
 * on reconnect, reconciled against `attendance_service_member_unique`, with
 * the UI honest about what is pending. That is a real feature and worth
 * building. It is not something to get by accident from a caching layer.
 *
 * So this worker exists for the other half of what a PWA is for: installing to
 * the home screen, opening without browser chrome, and not re-downloading a
 * megabyte of JavaScript over 3G every Sunday. Static assets are cached;
 * HTML and every API call go to the network, every time.
 */

/*
 * Bump this on any change to caching behaviour. `activate` deletes every cache
 * whose key does not start with the current VERSION, so a bump is what evicts
 * bad entries from workers already installed on people's phones.
 *
 * v2: stopped caching by `request.destination` alone — see isStaticAsset.
 */
const VERSION = 'ghlc-v2'
const ASSETS = `${VERSION}-assets`
const SHELL = `${VERSION}-shell`

/** Shown only when a navigation fails outright. */
const OFFLINE_URL = '/offline.html'

const PRECACHE = [OFFLINE_URL, '/icon-192.png', '/ghlc-logo-on-dark.png']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(PRECACHE))
      /*
       * Take over immediately rather than waiting for every tab to close.
       * Staff leave this open on a phone for weeks; without this, a fix
       * shipped on Saturday would not reach them on Sunday.
       */
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  )
})

/**
 * Requests that must never be served from, or written to, a cache.
 *
 * `/_serverFn/` is every server function; `/api/` is Better Auth. A stale
 * answer from either is not a slightly old page, it is a wrong attendance
 * figure or a session that looks valid after sign-out.
 */
function isNeverCached(url) {
  return url.pathname.startsWith('/_serverFn') || url.pathname.startsWith('/api/')
}

/**
 * Hashed build output and static images — safe to serve from cache.
 *
 * Matched by PATH, not by `request.destination` alone, and that distinction is
 * the whole point. `destination === 'script'` is true of every JavaScript
 * module on the origin, including the unhashed ones Vite serves in dev from
 * /src/ and /node_modules/. Caching those is not a stale-page bug, it is a
 * broken-app bug: the browser ends up holding modules from two different
 * builds, which means two copies of React, which surfaces as
 * `dispatcher is null` out of the first hook on a lazily-loaded route.
 *
 * Dev should never reach this worker at all — ServiceWorkerRegistration tears
 * it down there — but `pnpm start` puts a production build on the same origin
 * as `pnpm dev`, so "should never" has already failed once. Only content under
 * /assets/ is fingerprinted and therefore safe to keep.
 */
function isStaticAsset(request, url) {
  if (url.pathname === OFFLINE_URL) return false

  // Vite's fingerprinted output. A hit here is the right bytes by construction.
  if (url.pathname.startsWith('/assets/')) return true

  // Un-fingerprinted files in public/: icons, logos, the manifest.
  if (request.destination === 'image') return true
  if (url.pathname === '/manifest.webmanifest') return true

  return false
}

self.addEventListener('fetch', (event) => {
  const { request } = event

  // Leave anything that could change state well alone.
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (isNeverCached(url)) return

  if (request.mode === 'navigate') {
    /*
     * Network-only, with the offline page as the fallback. Note it falls back
     * to an explicit "you are offline" page rather than a cached copy of the
     * app: see the module comment.
     */
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)))
    return
  }

  if (!isStaticAsset(request, url)) return

  /*
   * Stale-while-revalidate. Vite fingerprints its output, so a cached hit is
   * the right bytes by construction; the background refresh is what keeps
   * un-fingerprinted files (the logo, the icons) from going stale forever.
   */
  event.respondWith(
    caches.open(ASSETS).then(async (cache) => {
      const cached = await cache.match(request)
      const network = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone())
          return response
        })
        .catch(() => cached)
      return cached ?? network
    }),
  )
})
