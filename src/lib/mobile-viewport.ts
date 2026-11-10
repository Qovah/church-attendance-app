/** CSS uses the same 64rem breakpoint for the sidebar and bottom tabs. */
export const MOBILE_VIEWPORT_QUERY = '(width < 64rem)'

export type ViewportReading = { height: number; offsetTop: number; scale: number }

/** Do not resize the app while a user is pinch-zooming, or hide it on transient zero readings. */
export function mobileViewportBounds(viewport: ViewportReading | null, fallbackHeight: number) {
  const height = viewport?.height ?? fallbackHeight
  const top = viewport?.offsetTop ?? 0
  const scale = viewport?.scale ?? 1
  if (
    !Number.isFinite(height) ||
    height <= 0 ||
    !Number.isFinite(top) ||
    !Number.isFinite(scale) ||
    Math.abs(scale - 1) > 0.01
  )
    return null
  return { height, top: Math.max(0, top) }
}
