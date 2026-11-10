import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { reportFilterSchema, reportPeriodRange } from '@/lib/reporting'
import type { ChurchReport, ReportFilters } from '@/lib/reporting'

const subscribeToPlatform = () => () => {}
const platformShortcut = () => (navigator.userAgent.includes('Mac') ? '⌘↵' : 'Ctrl+Enter')
const serverShortcut = () => 'Ctrl+Enter'

type Preset = 'month' | 'last-month' | 'quarter' | 'year' | 'custom'

const selectClass =
  'h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

export function ReportFiltersForm({
  report,
  onApply,
  pending,
}: {
  report: ChurchReport
  onApply: (filters: ReportFilters) => void
  pending: boolean
}) {
  const id = useId()
  const submitHint = useSyncExternalStore(subscribeToPlatform, platformShortcut, serverShortcut)
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key === 'Enter' &&
        formRef.current?.contains(event.target as Node)
      ) {
        event.preventDefault()
        if (!pending) formRef.current.requestSubmit()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [pending])
  const [draft, setDraft] = useState(report.filters)
  const [preset, setPreset] = useState<Preset>('custom')
  const [error, setError] = useState<string | null>(null)
  const update = <K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) =>
    setDraft((current) => ({ ...current, [key]: value }))
  const serviceFilter =
    report.area === 'overview' ||
    report.area === 'services' ||
    report.area === 'visitors' ||
    report.area === 'groups'
  const peopleFilter = report.area !== 'care'

  return (
    <form
      className="rounded-xl border bg-card p-4 sm:p-5"
      aria-label="Report filters"
      ref={formRef}
      onSubmit={(event) => {
        event.preventDefault()
        if (pending) return
        const parsed = reportFilterSchema.safeParse(draft)
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? 'Check the selected filters.')
          return
        }
        setError(null)
        onApply(parsed.data)
      }}
    >
      <div className="mb-4 flex items-center gap-2 text-sm font-medium">
        <SlidersHorizontal className="size-4 text-muted-foreground" />
        Reporting period and filters
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-period`}>Period</Label>
          <select
            id={`${id}-period`}
            value={preset}
            className={selectClass}
            onChange={(event) => {
              const value = event.target.value as Preset
              setPreset(value)
              if (value !== 'custom')
                setDraft((current) => ({
                  ...current,
                  ...reportPeriodRange(value, report.evaluatedAt),
                }))
            }}
          >
            <option value="month">This month</option>
            <option value="last-month">Last month</option>
            <option value="quarter">This quarter</option>
            <option value="year">This year</option>
            <option value="custom">Custom dates</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-from`}>From</Label>
          <Input
            id={`${id}-from`}
            type="date"
            required
            value={draft.from}
            onChange={(e) => {
              update('from', e.target.value)
              setPreset('custom')
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-to`}>To</Label>
          <Input
            id={`${id}-to`}
            type="date"
            required
            value={draft.to}
            onChange={(e) => {
              update('to', e.target.value)
              setPreset('custom')
            }}
          />
        </div>
        {serviceFilter ? (
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-type`}>Service type</Label>
            <select
              id={`${id}-type`}
              className={selectClass}
              value={draft.serviceTypeId ?? ''}
              onChange={(e) => update('serviceTypeId', e.target.value || null)}
            >
              <option value="">All service types</option>
              {report.options.serviceTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {peopleFilter ? (
          <>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-group`}>Cell or group</Label>
              <select
                id={`${id}-group`}
                className={selectClass}
                value={draft.groupId ?? ''}
                onChange={(e) => update('groupId', e.target.value || null)}
              >
                <option value="">All cells and groups</option>
                {report.options.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-stage`}>Membership stage</Label>
              <select
                id={`${id}-stage`}
                className={selectClass}
                value={draft.stage ?? ''}
                onChange={(e) =>
                  update('stage', (e.target.value || null) as ReportFilters['stage'])
                }
              >
                <option value="">All stages</option>
                <option value="first_timer">First timer</option>
                <option value="visitor">Visitor</option>
                <option value="regular">Regular</option>
                <option value="member">Member</option>
              </select>
            </div>
          </>
        ) : null}
        {report.area === 'visitors' ? (
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-weeks`}>Newcomer return window (weeks)</Label>
            <Input
              id={`${id}-weeks`}
              type="number"
              min={1}
              max={52}
              required
              value={draft.returnWeeks}
              onChange={(e) => update('returnWeeks', Number(e.target.value))}
            />
          </div>
        ) : null}
      </div>
      <div className="mt-5 border-t pt-4">
        <label className="flex min-h-8 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={draft.compare}
            onChange={(e) => update('compare', e.target.checked)}
            className="size-4 accent-primary"
          />
          Compare with another period
        </label>
        {draft.compare ? (
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-compare-from`}>Comparison from (optional)</Label>
              <Input
                id={`${id}-compare-from`}
                type="date"
                value={draft.compareFrom ?? ''}
                onChange={(e) => update('compareFrom', e.target.value || undefined)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-compare-to`}>Comparison to (optional)</Label>
              <Input
                id={`${id}-compare-to`}
                type="date"
                value={draft.compareTo ?? ''}
                onChange={(e) => update('compareTo', e.target.value || undefined)}
              />
            </div>
            <p className="text-xs text-muted-foreground sm:col-span-2">
              Leave both blank to compare with the preceding period of the same length.
            </p>
          </div>
        ) : null}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <Button type="submit" disabled={pending} className="h-11">
          {pending ? 'Loading report…' : `Apply filters ${submitHint}`}
        </Button>
      </div>
    </form>
  )
}
