import { forwardRef } from 'react'
import type { ComponentProps } from 'react'
import { Link, useCanGoBack, useRouter } from '@tanstack/react-router'

/** Preserve the originating page, with a TanStack route fallback for direct entries. */
export const BackLink = forwardRef<HTMLAnchorElement, ComponentProps<typeof Link>>(
  function BackLink({ onClick, ...props }, ref) {
    const router = useRouter()
    const canGoBack = useCanGoBack()
    return (
      <Link
        {...props}
        ref={ref}
        onClick={(event) => {
          onClick?.(event)
          if (
            !event.defaultPrevented &&
            canGoBack &&
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey &&
            (!props.target || props.target === '_self')
          ) {
            event.preventDefault()
            router.history.back()
          }
        }}
      />
    )
  },
) as typeof Link

export function useReturnToPrevious(fallback: string) {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  return () => {
    if (canGoBack) router.history.back()
    else void router.navigate({ href: fallback, replace: true })
  }
}
