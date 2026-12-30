"use client"

import { useRef, useState, type ReactNode } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

// A window that shows a list, such as everyone who opened a message. Above eight entries it has a search that covers
// all of them. `items` holds every entry; when the server keeps some back, pass `ask` and let it search there.
// `action` is for the whole list, such as "Export all 240", and stands beside the title.
export function ListWindow<T extends { id: string }>({ open, onOpenChange, title, noun, items, total = items.length, text, row, action, ask }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string; noun: string; items: readonly T[]; total?: number
  text: (item: T) => string; row: (item: T) => ReactNode; action?: ReactNode; ask?: (query: string) => void
}) {
  const [query, setQuery] = useState("")
  const search = useRef<HTMLInputElement>(null)
  const long = total > 8
  const words = query.trim().toLocaleLowerCase()
  const shown = ask || !words ? items : items.filter(item => text(item).toLocaleLowerCase().includes(words))
  const change = (next: string) => { setQuery(next); ask?.(next.trim()) }
  return (
    <Dialog open={open} onOpenChange={next => { if (!next) change(""); onOpenChange(next) }}>
      <DialogContent data-list-window={long ? "long" : "short"} data-motion="dialog" aria-describedby={undefined}
        onOpenAutoFocus={event => { if (long) { event.preventDefault(); search.current?.focus() } }}>
        <div data-window-head=""><DialogTitle>{title}</DialogTitle>{action}</div>
        {long && (
          <div data-window-search=""><label data-list-search="">
            <Input ref={search} type="search" aria-label={`Search all ${total} ${noun}`} placeholder={`Search ${noun}`} value={query} onChange={event => change(event.target.value)} />
          </label></div>
        )}
        <ul data-window-list="" tabIndex={0} aria-label={title}>
          {shown.map(item => <li key={item.id}>{row(item)}</li>)}
          {shown.length === 0 && <li role="status">{words ? `Nothing found for “${query.trim()}”.` : `No ${noun} yet.`}</li>}
        </ul>
      </DialogContent>
    </Dialog>
  )
}
