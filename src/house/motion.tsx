"use client"

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ChevronDown, LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { LogoLoader } from "./loader"

// One wait can pass through several loaders: the app, then a page, then its editor. The next one goes on
// where the one before stopped, so the logo neither starts again nor waits a second time to appear.
const wait = { began: 0, ended: -1000 }
function goOn(element: HTMLElement | null) {
  if (!element) return
  const now = Number(document.timeline?.currentTime ?? performance.now())
  if (now - wait.ended > 250) wait.began = now
  // The page around it is there already, so it doesn't rise and fade in again with the logo.
  else element.closest("[data-page-enter] > *")?.getAnimations?.().forEach(animation => animation.finish())
  wait.ended = Infinity
  for (const animation of element.getAnimations?.({ subtree: true }) ?? []) animation.startTime = wait.began
  return () => { wait.ended = Number(document.timeline?.currentTime ?? performance.now()) }
}

// Use the app's own round logo, without the wordmark.
export function AppLoader({ mark, label }: { mark: ReactNode; label: string }) {
  return <div ref={goOn} data-app-loader="" className="grid min-h-dvh place-items-center bg-background"><LogoLoader mark={mark} label={label} /></div>
}

// For a whole page inside the shell. The logo stands in the middle of the window below the header, whatever is above it.
export function PageLoader({ mark, label }: { mark: ReactNode; label: string }) {
  const place = (element: HTMLElement | null) => {
    if (!element) return
    let above = -window.scrollY
    for (let box: HTMLElement | null = element; box; box = box.offsetParent as HTMLElement | null) above += box.offsetTop
    const header = document.querySelector<HTMLElement>('[data-ui="shell-header"]')?.offsetHeight ?? 0
    // It ends just below the rings, so waiting never makes the page scroll.
    element.style.height = `${Math.max(140, (window.innerHeight + header) / 2 - above + 56)}px`
    return goOn(element)
  }
  return <div ref={place} data-page-loader="" className="grid items-end justify-items-center pb-8"><LogoLoader mark={mark} label={label} /></div>
}

// Both labels contribute to layout so the action keeps the same width.
export function PendingLabel({ busy, label, pending }: { busy: boolean; label: string; pending: string }) {
  return (
    <span className="grid place-items-center">
      <span className={busy ? "invisible col-start-1 row-start-1" : "col-start-1 row-start-1"}>{label}</span>
      <span className={`col-start-1 row-start-1 flex items-center gap-2 ${busy ? "" : "invisible"}`}>
        {busy && <LoaderCircle data-loader="spin" aria-hidden="true" className="size-4" />}
        {pending}
      </span>
    </span>
  )
}

// For custom inline disclosures. Prefer equivalent built-in primitives when available.
export function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <div>
      <Button type="button" variant="ghost" className="w-full justify-between max-md:min-h-11"
        aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        {title}
        <ChevronDown data-disclosure-icon="" aria-hidden="true" className="size-4" />
      </Button>
      <div id={id} data-disclosure={open ? "open" : "closed"} inert={!open}>
        <div className="min-h-0 overflow-hidden">{children}</div>
      </div>
    </div>
  )
}

export function PageSkeleton({ label, children }: { label: string; children: ReactNode }) {
  return <div role="status" data-page-loader="">
    <span className="sr-only">{label}</span>
    <div aria-hidden="true">{children}</div>
  </div>
}
export function Shimmer({ className }: { className: string }) {
  return <div aria-hidden="true" data-loader="shimmer" className={className} />
}

// Put PageEnter inside the persistent shell, around the content only. `page` names the
// destination or record. Leave drawers, tabs, filters and searches out of it.
export function PageEnter({ page, children }: { page: string; children: ReactNode }) {
  return <div key={page} data-page-enter="">{children}</div>
}
// Tab content slides from the side it sits on. `order` is the tab's position. Keep one PanelEnter
// mounted across the tabs, inside one panel whose value is the open tab, as detail.tsx does. One per
// panel starts fresh on every switch and never moves. Never put it on the panel element itself: some
// libraries cancel animation there.
export function PanelEnter({ order, children }: { order: number; children: ReactNode }) {
  const [seen, setSeen] = useState({ order, from: "" })
  if (seen.order !== order) setSeen({ order, from: order < seen.order ? "back" : "forward" })
  // No motion on first show: the page or drawer is already moving.
  return <div key={order} data-panel-enter={seen.from || undefined}>{children}</div>
}
// The highlight that glides between destinations or tabs. Make it the first child of an
// element with data-slide-track and give it the selected item's own surface classes.
export function SlideMark({ className }: { className: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const mark = ref.current!, track = mark.parentElement!
    const place = () => {
      const on = [...track.querySelectorAll<HTMLElement>("[aria-current]:not([aria-current=false]),[aria-selected=true],[aria-pressed=true],[data-active=true]")].find(e => e.offsetWidth)
      mark.hidden = !on
      if (!on) return
      const a = on.getBoundingClientRect(), b = track.getBoundingClientRect()
      Object.assign(mark.style, { width: a.width + "px", height: a.height + "px",
        transform: `translate(${a.left - b.left - track.clientLeft + track.scrollLeft}px, ${a.top - b.top - track.clientTop + track.scrollTop}px)` })
    }
    place()
    // The first placement does not glide in from the corner.
    const frame = requestAnimationFrame(() => { track.dataset.slideReady = "" })
    // While the container resizes, the mark follows its item exactly. A glide already under way continues.
    const follow = () => {
      if (mark.getAnimations().length) return place()
      mark.style.transition = "none"
      place()
      void mark.offsetWidth
      mark.style.transition = ""
    }
    const changes = new MutationObserver(place), size = new ResizeObserver(follow)
    changes.observe(track, { subtree: true, childList: true, attributeFilter: ["aria-current", "aria-selected", "aria-pressed", "data-active"] })
    size.observe(track)
    // Text gets its final width once the typeface has loaded.
    document.fonts?.addEventListener("loadingdone", follow)
    return () => { document.fonts?.removeEventListener("loadingdone", follow); cancelAnimationFrame(frame); changes.disconnect(); size.disconnect(); delete track.dataset.slideReady }
  }, [])
  return <span ref={ref} hidden aria-hidden="true" data-slide-mark="" className={className} />
}
