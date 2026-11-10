import type { QueryClient } from '@tanstack/react-query'
import { HeadContent, Outlet, Scripts, createRootRouteWithContext } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { OfflineBanner, ServiceWorkerRegistration } from '@/components/pwa'
import { Toaster } from '@/components/ui/sonner'
import appCss from '@/styles.css?url'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1, interactive-widget=resizes-content',
      },
      // Attendance is taken on phones; keep the browser chrome out of the way.
      // Matches the sidebar black so the status bar reads as part of the app.
      { name: 'theme-color', content: '#0a0a0a' },
      { title: 'GHLC Attendance' },
      /*
       * Installed-app chrome. iOS still ignores the manifest's `display` and
       * needs its own meta to drop the Safari bars, and without
       * `status-bar-style` the notch area renders white against the black
       * sidebar.
       */
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
      { name: 'apple-mobile-web-app-title', content: 'GHLC' },
      { name: 'mobile-web-app-capable', content: 'yes' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'manifest', href: '/manifest.webmanifest' },
      { rel: 'icon', href: '/ghlc-icon-on-light.png' },
      /* Opaque and dark-grounded: iOS composites this onto a white tile, so
       * the transparent artwork would lose its black cross entirely. */
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
    ],
  }),
  shellComponent: RootDocument,
  component: () => <Outlet />,
})

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        {/* Bottom-centre on phones so it isn't under the thumb or the nav bar. */}
        <Toaster position="top-center" richColors closeButton />
        <OfflineBanner />
        <ServiceWorkerRegistration />
        <Scripts />
      </body>
    </html>
  )
}
