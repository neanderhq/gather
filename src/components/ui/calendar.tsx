import { useRef, useState, type KeyboardEvent } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "./button"

// One month of days for date-picker.tsx. Every date is a UTC day.
const dayLength = 86_400_000
const keyOf = (date: Date) => date.toISOString().slice(0, 10)
const names = Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(2024, 0, 7 + index)))
const text = (date: Date, options: Intl.DateTimeFormatOptions) => date.toLocaleDateString("en-US", { ...options, timeZone: "UTC" })

export function Calendar({ defaultMonth, selected, disabled, onSelect }: {
  mode: "single"; required: true; timeZone: "UTC"
  defaultMonth: Date; selected: Date; disabled: (date: Date) => boolean; onSelect: (date: Date) => void
}) {
  const [at, setAt] = useState(defaultMonth), table = useRef<HTMLTableElement>(null)
  const first = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)), start = first.getTime() - first.getUTCDay() * dayLength
  const days = Array.from({ length: 42 }, (_, index) => new Date(start + index * dayLength))
  const shown = days.slice(0, days[35].getUTCMonth() === first.getUTCMonth() ? 42 : days[28].getUTCMonth() === first.getUTCMonth() ? 35 : 28)
  const month = (step: number) => {
    const target = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + step, 1)), last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
    return new Date(target.getTime() + (Math.min(at.getUTCDate(), last) - 1) * dayLength)
  }
  function onKeyDown(event: KeyboardEvent) {
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -at.getUTCDay(), End: 6 - at.getUTCDay() } as Record<string, number>)[event.key]
    const next = event.key === "PageUp" ? month(-1) : event.key === "PageDown" ? month(1) : step === undefined ? null : new Date(at.getTime() + step * dayLength)
    if (!next) return
    event.preventDefault()
    setAt(next)
    requestAnimationFrame(() => table.current?.querySelector<HTMLElement>(`[data-day="${keyOf(next)}"]`)?.focus())
  }
  return (
    <div data-slot="calendar" className="w-[17rem] p-3">
      <div className="flex items-center justify-between pb-2">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => setAt(month(-1))}><ChevronLeft aria-hidden="true" /></Button>
        <span aria-live="polite" className="text-sm font-medium">{text(first, { month: "long", year: "numeric" })}</span>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Next month" onClick={() => setAt(month(1))}><ChevronRight aria-hidden="true" /></Button>
      </div>
      <table ref={table} role="grid" onKeyDown={onKeyDown} className="w-full border-collapse">
        <thead><tr>{names.map(day => <th key={day.getTime()} scope="col" aria-label={text(day, { weekday: "long" })} className="h-8 text-center text-xs font-normal text-muted-foreground">{text(day, { weekday: "short" }).slice(0, 2)}</th>)}</tr></thead>
        <tbody>{Array.from({ length: shown.length / 7 }, (_, row) => <tr key={row}>{shown.slice(row * 7, row * 7 + 7).map(day => {
          const chosen = keyOf(day) === keyOf(selected), outside = day.getUTCMonth() !== first.getUTCMonth()
          return <td key={keyOf(day)} role="gridcell" aria-selected={chosen || undefined} className="p-0 text-center">
            <button type="button" data-day={keyOf(day)} data-selected={chosen || undefined} tabIndex={keyOf(day) === keyOf(at) ? 0 : -1} disabled={disabled(day)} aria-label={text(day, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
              onClick={() => onSelect(day)} className={`size-9 rounded-md text-sm tabular-nums outline-none disabled:opacity-40 ${chosen ? "bg-primary text-primary-foreground" : outside ? "text-muted-foreground" : ""}`}>{day.getUTCDate()}</button>
          </td>
        })}</tr>)}</tbody>
      </table>
    </div>
  )
}
