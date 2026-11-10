import { useEffect, useRef } from 'react'
import { MOBILE_VIEWPORT_QUERY, mobileViewportBounds } from '@/lib/mobile-viewport'

/** Keep the mobile shell inside the visible viewport, including keyboard and browser-chrome changes. */
export function useAppViewport() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const shell = ref.current
    if (!shell) return
    const mobile = window.matchMedia(MOBILE_VIEWPORT_QUERY)
    const viewport = window.visualViewport
    let frame = 0
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const clear = () => {
      shell.style.removeProperty('--app-viewport-height')
      shell.style.removeProperty('--app-viewport-top')
    }
    const update = () => {
      frame = 0
      if (!mobile.matches) {
        clear()
        return
      }
      const bounds = mobileViewportBounds(viewport, window.innerHeight)
      if (!bounds) return
      shell.style.setProperty('--app-viewport-height', `${bounds.height}px`)
      shell.style.setProperty('--app-viewport-top', `${bounds.top}px`)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    const settle = () => {
      schedule()
      clearTimeout(settleTimer)
      // Some mobile browsers finish keyboard dismissal after focusout/pageshow.
      settleTimer = setTimeout(schedule, 350)
    }
    update()
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    mobile.addEventListener('change', schedule)
    window.addEventListener('resize', schedule)
    window.addEventListener('orientationchange', settle)
    window.addEventListener('pageshow', settle)
    document.addEventListener('focusout', settle)
    document.addEventListener('visibilitychange', settle)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(settleTimer)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      mobile.removeEventListener('change', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('orientationchange', settle)
      window.removeEventListener('pageshow', settle)
      document.removeEventListener('focusout', settle)
      document.removeEventListener('visibilitychange', settle)
      clear()
    }
  }, [])
  return ref
}
