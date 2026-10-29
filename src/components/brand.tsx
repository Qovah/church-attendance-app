/**
 * The church mark.
 *
 * Two artworks exist because the logo has no single version that works on both
 * grounds: the wordmark and cross are solid black in one and solid white in
 * the other, with the red and blue bowl identical in both. Picking the wrong
 * one gives you black-on-black. `on` names the background you are placing it
 * against, which is the thing the caller actually knows.
 */
import { cn } from '@/lib/utils'

type Props = {
  /** The background this sits on, not the colour of the artwork. */
  on?: 'light' | 'dark'
  className?: string
}

/** Full lockup: cross, bowl and the "Glory Hope Life Centre" wordmark. */
export function Logo({ on = 'light', className }: Props) {
  return (
    <img
      src={on === 'dark' ? '/ghlc-logo-on-dark.png' : '/ghlc-logo-on-light.png'}
      alt="Glory Hope Life Centre"
      width={1080}
      height={1080}
      className={cn('object-contain', className)}
    />
  )
}

/**
 * The bowl alone — red and blue, no black or white in it, so it needs no
 * light/dark variant and reads at small sizes where the wordmark would not.
 */
export function Mark({ className }: Props) {
  return (
    <img
      src="/ghlc-icon-on-dark.png"
      alt=""
      aria-hidden
      width={1080}
      height={1080}
      className={cn('object-contain', className)}
    />
  )
}
