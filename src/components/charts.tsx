/**
 * The three charts this app needs, as inline SVG.
 *
 * All three are SINGLE-series, which settles most of the usual chart
 * questions before they arise: no categorical palette, no legend (the heading
 * names the series), and no risk of a filter repainting the survivors. The one
 * hue is `--primary`, which the theme already redefines for dark mode, so dark
 * is a *chosen* step from the same ramp rather than an automatic inversion.
 * Both steps were checked against their own surface for the L band, chroma
 * floor and 3:1 contrast before being used here.
 *
 * Deliberately not pulling in a charting library: three fixed, simple forms
 * over at most a few dozen points do not justify the bundle, and hand-rolled
 * SVG is what lets the marks follow the spec exactly (2px strokes, rounded
 * data-ends anchored to the baseline, recessive grid, labels on selected
 * points only rather than every one).
 *
 * No dual axes anywhere. Where two measures of different scale exist — named
 * attendance against the door headcount — they share one count axis, which is
 * legitimate because both are people.
 */
import { useId, useState } from 'react'

/* ------------------------------------------------------------------ */
/* Shared                                                              */
/* ------------------------------------------------------------------ */

function niceCeil(value: number): number {
  if (value <= 5) return 5
  const magnitude = 10 ** Math.floor(Math.log10(value))
  for (const step of [1, 2, 2.5, 5, 10]) {
    const candidate = step * magnitude
    if (candidate >= value) return candidate
  }
  return 10 * magnitude
}

function Tooltip({ x, y, width, lines }: { x: number; y: number; width: number; lines: string[] }) {
  const boxWidth = 132
  /* Flip to the other side when it would run off the right edge. */
  const left = x + boxWidth + 12 > width ? x - boxWidth - 10 : x + 10
  const height = 16 + lines.length * 15

  return (
    <g pointerEvents="none">
      <rect
        x={left}
        y={Math.max(2, y - height / 2)}
        width={boxWidth}
        height={height}
        rx={8}
        className="fill-popover stroke-border"
        strokeWidth={1}
      />
      {lines.map((line, i) => (
        <text
          key={line}
          x={left + 10}
          y={Math.max(2, y - height / 2) + 19 + i * 15}
          className={
            i === 0
              ? 'fill-foreground text-[11px] font-medium'
              : 'fill-muted-foreground text-[11px]'
          }
        >
          {line}
        </text>
      ))}
    </g>
  )
}

/* ------------------------------------------------------------------ */
/* 1. Attendance trend — change over time                              */
/* ------------------------------------------------------------------ */

export type TrendDatum = {
  label: string
  sublabel: string
  value: number
  /** Drawn as a faint second line on the same axis — both are people. */
  reference?: number | null
}

export function TrendChart({
  data,
  valueLabel = 'present',
  referenceLabel = 'at the door',
  title,
}: {
  data: TrendDatum[]
  valueLabel?: string
  referenceLabel?: string
  title?: string
}) {
  const gradientId = useId()
  const titleId = useId()
  const [hover, setHover] = useState<number | null>(null)

  const width = 760
  const height = 260
  const pad = { top: 16, right: 16, bottom: 36, left: 40 }
  const plotWidth = width - pad.left - pad.right
  const plotHeight = height - pad.top - pad.bottom

  if (data.length === 0) {
    return (
      <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        No closed gatherings yet, so there is no trend to draw.
      </p>
    )
  }

  const maxValue = niceCeil(Math.max(...data.map((d) => Math.max(d.value, d.reference ?? 0)), 1))

  /* A single point has no line to draw, so centre it. */
  const xOf = (i: number) =>
    pad.left + (data.length === 1 ? plotWidth / 2 : (i / (data.length - 1)) * plotWidth)
  const yOf = (v: number) => pad.top + plotHeight - (v / maxValue) * plotHeight

  const linePath = data.map((d, i) => `${i === 0 ? 'M' : 'L'}${xOf(i)},${yOf(d.value)}`).join(' ')
  const areaPath = `${linePath} L${xOf(data.length - 1)},${pad.top + plotHeight} L${xOf(0)},${
    pad.top + plotHeight
  } Z`

  const hasReference = data.some((d) => typeof d.reference === 'number')
  const referencePath = hasReference
    ? data
        .map((d, i) =>
          typeof d.reference === 'number'
            ? `${i === 0 ? 'M' : 'L'}${xOf(i)},${yOf(d.reference)}`
            : '',
        )
        .filter(Boolean)
        .join(' ')
    : null

  const ticks = [0, maxValue / 2, maxValue]
  /* Label only the ends and the hovered point — never a number on every one. */
  const labelled = new Set([0, data.length - 1])

  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" aria-labelledby={titleId}>
        {/* A <title> child rather than role="img" + aria-label: same result for
            a screen reader, and it is the element SVG actually defines for it. */}
        <title id={titleId}>
          {title ?? `Attendance trend over ${data.length} closed gatherings.`}
        </title>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.18} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
          </linearGradient>
        </defs>

        {/* Recessive grid. */}
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={yOf(t)}
              y2={yOf(t)}
              className="stroke-border"
              strokeWidth={1}
            />
            <text
              x={pad.left - 8}
              y={yOf(t) + 4}
              textAnchor="end"
              className="fill-muted-foreground text-[10px] tabular-nums"
            >
              {Math.round(t)}
            </text>
          </g>
        ))}

        <g className="text-primary">
          <path d={areaPath} fill={`url(#${gradientId})`} />
          {referencePath ? (
            <path
              d={referencePath}
              fill="none"
              className="stroke-muted-foreground"
              strokeWidth={2}
              strokeDasharray="4 4"
              strokeLinecap="round"
              opacity={0.65}
            />
          ) : null}
          <path
            d={linePath}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {data.map((d, i) => (
            <circle
              key={d.label + String(i)}
              cx={xOf(i)}
              cy={yOf(d.value)}
              r={hover === i ? 5 : 3.5}
              fill="currentColor"
              /* A surface ring keeps the marker legible where it meets the line. */
              className="stroke-card"
              strokeWidth={2}
            />
          ))}
        </g>

        {data.map((d, i) =>
          labelled.has(i) || hover === i ? (
            <text
              key={`x-${d.label}-${String(i)}`}
              x={xOf(i)}
              y={height - 12}
              textAnchor={i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'}
              className="fill-muted-foreground text-[10px]"
            >
              {d.sublabel}
            </text>
          ) : null,
        )}

        {hover !== null && data[hover] ? (
          <>
            <line
              x1={xOf(hover)}
              x2={xOf(hover)}
              y1={pad.top}
              y2={pad.top + plotHeight}
              className="stroke-border"
              strokeWidth={1}
            />
            <Tooltip
              x={xOf(hover)}
              y={yOf(data[hover].value)}
              width={width}
              lines={[
                data[hover].label,
                `${data[hover].value} ${valueLabel}`,
                ...(typeof data[hover].reference === 'number'
                  ? [`${data[hover].reference} ${referenceLabel}`]
                  : []),
              ]}
            />
          </>
        ) : null}

        {/* One overlay for pointer tracking: hit targets far wider than the marks. */}
        {data.map((d, i) => (
          <rect
            key={`hit-${d.label}-${String(i)}`}
            x={xOf(i) - plotWidth / Math.max(data.length, 1) / 2}
            y={pad.top}
            width={Math.max(plotWidth / Math.max(data.length, 1), 12)}
            height={plotHeight}
            fill="transparent"
            onPointerEnter={() => setHover(i)}
            onPointerLeave={() => setHover(null)}
          />
        ))}
      </svg>

      {hasReference ? (
        <figcaption className="mt-2 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded-full bg-primary" />
            {valueLabel}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded-full bg-muted-foreground opacity-65" />
            {referenceLabel}
          </span>
        </figcaption>
      ) : null}
    </figure>
  )
}

/* ------------------------------------------------------------------ */
/* 2. Horizontal bars — identity plus magnitude                        */
/* ------------------------------------------------------------------ */

export type BarDatum = {
  key: string
  label: string
  sublabel?: string | null
  value: number
  /** Shown in the row, not encoded — e.g. "12 of 30". */
  detail?: string
}

/**
 * Horizontal, because the categories are names of arbitrary length and
 * vertical columns would force them to be rotated or truncated.
 */
export function BarRows({
  data,
  format = (v) => String(v),
  max,
}: {
  data: BarDatum[]
  format?: (value: number) => string
  max?: number
}) {
  if (data.length === 0) {
    return (
      <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        Nothing to compare yet.
      </p>
    )
  }

  const ceiling = max ?? Math.max(...data.map((d) => d.value), 0.0001)

  return (
    <ul className="space-y-3">
      {data.map((d) => (
        <li key={d.key}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">
              {d.label}
              {d.sublabel ? (
                <span className="ml-2 text-xs text-muted-foreground">{d.sublabel}</span>
              ) : null}
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {d.detail ?? format(d.value)}
            </span>
          </div>
          {/* 4px rounded data-end, anchored to the baseline at left. */}
          <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.max((d.value / ceiling) * 100, d.value > 0 ? 2 : 0)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  )
}

/* ------------------------------------------------------------------ */
/* 3. Twelve columns — an ordered distribution                         */
/* ------------------------------------------------------------------ */

export function MonthColumns({
  counts,
  selected,
  onSelect,
}: {
  counts: number[]
  selected: number
  onSelect: (month: number) => void
}) {
  const labels = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D']
  const names = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ]
  const ceiling = Math.max(...counts, 1)

  return (
    <div className="flex items-end gap-1.5">
      {counts.map((n, i) => {
        const isSelected = selected === i + 1
        return (
          <button
            key={names[i]}
            type="button"
            onClick={() => onSelect(i + 1)}
            aria-pressed={isSelected}
            title={`${names[i]}: ${n}`}
            className="group flex min-w-0 flex-1 flex-col items-center gap-1.5"
          >
            <span className="text-[10px] tabular-nums text-muted-foreground">{n}</span>
            {/* Fixed-height track so every column shares one baseline and scale. */}
            <span className="flex h-24 w-full items-end">
              <span
                className={`w-full rounded-t-[4px] transition-colors ${
                  isSelected ? 'bg-primary' : 'bg-primary/25 group-hover:bg-primary/45'
                }`}
                style={{ height: `${Math.max((n / ceiling) * 100, n > 0 ? 3 : 0)}%` }}
              />
            </span>
            <span
              className={`text-[10px] ${
                isSelected ? 'font-semibold text-foreground' : 'text-muted-foreground'
              }`}
            >
              {labels[i]}
            </span>
          </button>
        )
      })}
    </div>
  )
}
