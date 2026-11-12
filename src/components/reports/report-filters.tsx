import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { reportDateLabel, reportFilterSchema, reportPeriodRange } from '@/lib/reporting'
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
  const [preset, setPreset] = useState<Preset>(() => {
    for (const period of ['month', 'last-month', 'quarter', 'year'] as const) {
      const range = reportPeriodRange(period, report.evaluatedAt)
      if (range.from === report.filters.from && range.to === report.filters.to) return period
    }
    return 'custom'
  })
  const [customComparison, setCustomComparison] = useState(
    Boolean(report.filters.compareFrom || report.filters.compareTo),
  )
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
      className="rounded-xl border bg-card"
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
      <div className="grid grid-cols-2 items-end gap-3 p-4 lg:flex lg:flex-wrap">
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
        {preset === 'custom' ? (
          <>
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
          </>
        ) : (
          <p className="col-span-2 text-xs text-muted-foreground lg:pb-3 lg:text-sm">
            {reportDateLabel(draft.from)} to {reportDateLabel(draft.to)}
          </p>
        )}
        <Button type="submit" disabled={pending} className="col-start-2 row-start-1 lg:ml-auto">
          {pending ? 'Updating…' : `Show report ${submitHint}`}
        </Button>
      </div>
      <details className="group border-t">
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-2 text-sm marker:hidden">
          <SlidersHorizontal className="size-4" aria-hidden="true" />
          <span className="font-medium">More filters</span>
          <span className="text-muted-foreground">
            {[
              report.options.serviceTypes.find((type) => type.id === report.filters.serviceTypeId)
                ?.name,
              report.options.groups.find((group) => group.id === report.filters.groupId)?.name,
              report.filters.stage ? report.filters.stage.replaceAll('_', ' ') : undefined,
              report.filters.compare ? 'Comparison on' : undefined,
            ]
              .filter(Boolean)
              .join(' · ') || 'All people'}
          </span>
          <ChevronDown
            className="ml-auto size-4 transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>
        <div className="border-t p-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
              Show how these numbers changed
            </label>
            {draft.compare ? (
              <label className="mt-2 flex min-h-11 items-center gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={customComparison}
                  onChange={(event) => {
                    setCustomComparison(event.target.checked)
                    if (!event.target.checked)
                      setDraft((current) => ({
                        ...current,
                        compareFrom: undefined,
                        compareTo: undefined,
                      }))
                  }}
                />
                Choose different comparison dates (normally the previous period)
              </label>
            ) : null}
            {draft.compare && customComparison ? (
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
          <Button type="submit" disabled={pending} className="mt-4">
            {pending ? 'Updating…' : `Apply filters ${submitHint}`}
          </Button>
        </div>
      </details>
      {error ? (
        <p id={`${id}-error`} role="alert" className="border-t px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  )
}
