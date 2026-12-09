import { useId, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  reportDateLabel,
  reportFilterSchema,
  reportPeriodRange,
  reportStageLabels,
} from '@/lib/reporting'
import type { ChurchReport, ReportFilters } from '@/lib/reporting'

const selectClass = 'h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm'
type Mode = 'day' | 'service' | 'range'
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
  const [draft, setDraft] = useState(report.filters)
  const [error, setError] = useState<string | null>(null)
  const mode = draft.mode ?? (draft.from === draft.to ? 'day' : 'range')
  const services = (report.options.services ?? []).toSorted((a, b) => b.date.localeCompare(a.date))
  const maySelectService = ['overview', 'services'].includes(report.area)
  const apply = (value: ReportFilters) => {
    const parsed = reportFilterSchema.safeParse({
      ...value,
      compare: false,
      compareFrom: undefined,
      compareTo: undefined,
    })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check your selection.')
      return
    }
    setError(null)
    onApply(parsed.data)
  }
  const switchMode = (next: Mode) => {
    const selectedService =
      services.find((candidate) => candidate.id === draft.serviceId) ??
      services.find((candidate) => candidate.date === draft.to) ??
      services.find((candidate) => candidate.date <= report.evaluatedAt.slice(0, 10)) ??
      services[0]
    const value = {
      ...draft,
      mode: next,
      compare: false,
      serviceId: next === 'service' ? selectedService?.id : null,
      ...(next === 'day'
        ? { from: draft.to, to: draft.to }
        : next === 'service' && selectedService
          ? { from: selectedService.date, to: selectedService.date }
          : {}),
    }
    setDraft(value)
    if (next !== 'service' || selectedService) apply(value)
  }
  const update = <K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) =>
    setDraft((current) => ({ ...current, [key]: value }))
  return (
    <form
      aria-label="Report selection"
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (!pending) apply(draft)
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex gap-1 rounded-lg border p-1" aria-label="View reports by">
          {(['day', ...(maySelectService ? ['service' as const] : []), 'range'] as const).map(
            (value) => (
              <Button
                key={value}
                type="button"
                variant="ghost"
                disabled={pending}
                aria-pressed={mode === value}
                className={mode === value ? 'bg-muted font-semibold' : 'text-muted-foreground'}
                onClick={() => switchMode(value)}
              >
                {value === 'day' ? 'Day' : value === 'service' ? 'Service' : 'Date range'}
              </Button>
            ),
          )}
        </div>
        <span className="text-xs text-muted-foreground">
          {[
            report.options.groups.find((group) => group.id === report.filters.groupId)?.name,
            report.filters.stage ? reportStageLabels[report.filters.stage] : null,
          ]
            .filter(Boolean)
            .join(' · ') || 'All people'}
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {mode === 'service' ? (
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor={`${id}-service`}>Service</Label>
            <select
              id={`${id}-service`}
              required
              className={selectClass}
              value={draft.serviceId ?? ''}
              onChange={(event) => {
                const service = services.find((candidate) => candidate.id === event.target.value)
                setDraft((current) => ({
                  ...current,
                  serviceId: event.target.value,
                  ...(service ? { from: service.date, to: service.date } : {}),
                }))
              }}
            >
              <option value="" disabled>
                Choose a service
              </option>
              {services.map((service) => (
                <option key={service.id} value={service.id}>
                  {service.name} · {reportDateLabel(service.date)}
                  {service.closed ? '' : service.submitted ? ' · Awaiting approval' : ' · Open'}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <>
            {mode === 'range' ? (
              <div className="min-w-36 flex-1 space-y-1.5">
                <Label htmlFor={`${id}-range`}>Period</Label>
                <select
                  id={`${id}-range`}
                  className={selectClass}
                  defaultValue="custom"
                  onChange={(event) => {
                    if (event.target.value !== 'custom')
                      setDraft((current) => ({
                        ...current,
                        ...reportPeriodRange(
                          event.target.value as 'month' | 'last-month' | 'quarter' | 'year',
                          report.evaluatedAt,
                        ),
                      }))
                  }}
                >
                  <option value="custom">Custom dates</option>
                  <option value="month">This month</option>
                  <option value="last-month">Last month</option>
                  <option value="quarter">This quarter</option>
                  <option value="year">This year</option>
                </select>
              </div>
            ) : null}
            <div className="min-w-36 flex-1 space-y-1.5">
              <Label htmlFor={`${id}-from`}>{mode === 'day' ? 'Date' : 'From'}</Label>
              <Input
                id={`${id}-from`}
                type="date"
                required
                value={draft.from}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    from: event.target.value,
                    ...(mode === 'day' ? { to: event.target.value } : {}),
                  }))
                }
              />
            </div>
            {mode === 'range' ? (
              <div className="min-w-36 flex-1 space-y-1.5">
                <Label htmlFor={`${id}-to`}>To</Label>
                <Input
                  id={`${id}-to`}
                  type="date"
                  required
                  value={draft.to}
                  onChange={(event) => update('to', event.target.value)}
                />
              </div>
            ) : null}
          </>
        )}
        <Button type="submit" disabled={pending}>
          {pending ? 'Loading…' : 'Show report'}
        </Button>
      </div>
      <details className="border-b pb-3">
        <summary className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <SlidersHorizontal className="size-4" />
          Filters
        </summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          {mode !== 'service' ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-type`}>Service type</Label>
              <select
                id={`${id}-type`}
                className={selectClass}
                value={draft.serviceTypeId ?? ''}
                onChange={(event) => update('serviceTypeId', event.target.value || null)}
              >
                <option value="">All service types</option>
                {report.options.serviceTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-group`}>Cell or group</Label>
            <select
              id={`${id}-group`}
              className={selectClass}
              value={draft.groupId ?? ''}
              onChange={(event) => update('groupId', event.target.value || null)}
            >
              <option value="">All cells and groups</option>
              {report.options.groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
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
              onChange={(event) =>
                update('stage', (event.target.value || null) as ReportFilters['stage'])
              }
            >
              <option value="">All stages</option>
              <option value="not_visitor">{reportStageLabels.not_visitor}</option>
              <option value="first_timer">First timer</option>
              <option value="visitor">Visitor</option>
              <option value="regular">Regular</option>
              <option value="member">Member</option>
            </select>
          </div>
          {report.area === 'visitors' ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-weeks`}>Return window (weeks)</Label>
              <Input
                id={`${id}-weeks`}
                type="number"
                min={1}
                max={52}
                value={draft.returnWeeks}
                onChange={(event) => update('returnWeeks', Number(event.target.value))}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2 sm:col-span-3">
            <Button type="submit" variant="outline" disabled={pending}>
              Apply filters
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                const value = { ...draft, serviceTypeId: null, groupId: null, stage: null }
                setDraft(value)
                apply(value)
              }}
            >
              Clear filters
            </Button>
          </div>
        </div>
      </details>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  )
}
