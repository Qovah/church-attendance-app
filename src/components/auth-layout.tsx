import type { ReactNode } from 'react'
import { Logo } from '@/components/brand'

/** The shared entry screen for sign-in and changing a password. */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      {/* Brand panel — hidden on phones, where it would only push the form down. */}
      <aside className="relative hidden overflow-hidden bg-sidebar px-12 py-16 lg:flex lg:flex-col lg:justify-between">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'radial-gradient(circle at 18% 22%, white 0.9px, transparent 1px), radial-gradient(circle at 72% 68%, white 0.7px, transparent 1px)',
            backgroundSize: '26px 26px, 34px 34px',
          }}
        />
        <div className="relative">
          <Logo on="dark" className="h-24 w-auto -translate-x-3" />
        </div>

        <div className="relative max-w-md">
          <h1 className="font-display text-6xl leading-[0.95] font-light text-sidebar-foreground">
            Every name,
            <br />
            <span className="text-sidebar-primary italic">accounted for.</span>
          </h1>
          <p className="mt-6 text-[15px] leading-relaxed text-sidebar-foreground/70">
            Attendance, absentees and follow-up for the whole congregation — taken in a few taps on
            a Sunday morning.
          </p>
        </div>

        <div className="relative flex items-end gap-10 border-t border-sidebar-border pt-6">
          <Figure value="1,003" label="members on roll" />
          <Figure value="4" label="services tracked" />
        </div>
      </aside>

      <main className="flex items-center justify-center px-6 py-14 sm:px-10">
        <div className="w-full max-w-sm">
          <div className="lg:hidden">
            <Logo className="h-28 w-auto -translate-x-2" />
            <h1 className="mt-2 font-display text-4xl font-light">Attendance</h1>
          </div>

          <div className="mt-10 lg:mt-0">{children}</div>
        </div>
      </main>
    </div>
  )
}

function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <div className="font-display text-3xl font-light text-sidebar-foreground">{value}</div>
      <div className="mt-1 text-[11px] tracking-wider text-sidebar-foreground/55 uppercase">
        {label}
      </div>
    </div>
  )
}
