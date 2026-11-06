import { useSyncExternalStore } from 'react'

// Match the app's original bottom-tab breakpoint.
const MOBILE_QUERY = '(max-width: 1023px)'

function subscribe(listener: () => void) {
  const query = window.matchMedia(MOBILE_QUERY)
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

export function useIsMobile(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(MOBILE_QUERY).matches,
    () => false,
  )
}
