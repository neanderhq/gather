"use client"

import { useState } from "react"
import { CalendarDays } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

// Controlled, required UTC day. Inputs are validated YYYY-MM-DD values.
// Pass the app's own date formatter as `format`, so the field reads like every other date.
// onChange must mark the form as changed: a picked day is typed input and is never lost silently.
export function DatePicker({ label, value, format, min, max, disabled, onChange }: {
  label: string
  value: string
  format: (day: string) => string
  min?: string
  max?: string
  disabled?: boolean
  onChange: (day: string) => void
}) {
  const [open, setOpen] = useState(false)
  const selected = new Date(value + "T00:00:00Z")
  const display = format(value)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled}
          aria-label={`${label}: ${display}`} className="justify-between gap-3 max-md:min-h-11">
          {display}
          <CalendarDays aria-hidden="true" className="size-4 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} aria-label={label}
        // Start on the chosen day. Left alone, the popover focuses the previous month arrow.
        onOpenAutoFocus={event => {
          const calendar = event.currentTarget as HTMLElement
          // A chosen day outside the limits cannot take focus, so fall back to the day the calendar offers.
          const day = calendar.querySelector<HTMLElement>("[aria-selected=true] button:not(:disabled)")
            ?? calendar.querySelector<HTMLElement>("td button[tabindex='0']:not(:disabled)")
          if (!day) return
          event.preventDefault()
          day.focus()
        }}
        className="max-h-[var(--radix-popover-content-available-height)] w-auto max-w-[calc(100vw-1.5rem)] overflow-auto p-0">
        <Calendar mode="single" required timeZone="UTC"
          defaultMonth={selected} selected={selected}
          disabled={date => {
            const day = date.toISOString().slice(0, 10)
            return !!disabled || (!!min && day < min) || (!!max && day > max)
          }}
          onSelect={date => {
            onChange(date.toISOString().slice(0, 10))
            setOpen(false)
          }} />
      </PopoverContent>
    </Popover>
  )
}
