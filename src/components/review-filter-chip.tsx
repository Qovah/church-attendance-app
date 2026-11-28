export function ReviewFilterChip({
  active,
  onClick,
  label,
  count,
  tone,
}: {
  active: boolean
  onClick: () => void
  label: string
  count: number
  tone?: 'warn'
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
        active ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted'
      }`}
    >
      {count > 0 && tone ? <span className="size-1.5 rounded-full bg-amber-500" /> : null}
      {label}
      <span className={active ? 'opacity-70' : ''}>{count}</span>
    </button>
  )
}
