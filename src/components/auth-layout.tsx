import type { ReactNode } from 'react'
import { Logo } from '@/components/brand'

/** The shared entry screen for sign-in and changing a password. */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-6 py-12 sm:px-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-3">
          <Logo className="h-14 w-auto -translate-x-1" />
        </div>
        <div className="rounded-xl border border-border bg-card p-6 sm:p-8">{children}</div>
      </div>
    </main>
  )
}
