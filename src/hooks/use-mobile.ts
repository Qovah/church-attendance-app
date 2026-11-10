import { useSyncExternalStore } from 'react'
import { MOBILE_VIEWPORT_QUERY } from '@/lib/mobile-viewport'

// Share the exact CSS breakpoint, including fractional widths and browser font settings.
const MOBILE_QUERY = MOBILE_VIEWPORT_QUERY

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
