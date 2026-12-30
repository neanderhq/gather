import { useEffect, useRef, useState, type ReactNode } from "react"

// The properties beside a conversation or another long text. It stays in view below the header while the page scrolls,
// and scrolls inside its own frame when it is taller than the window. Below 1024 px it is a normal section of the page.
// Menus and pickers in it open in a layer of their own (a portal), so its edge never cuts them off.
export function SidePanel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null), content = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  // Only a panel that scrolls keeps the wheel for itself. In some browsers a short one would then stop the page.
  useEffect(() => {
    const box = panel.current, inside = content.current
    if (!box || !inside) return
    const watch = new ResizeObserver(() => setLong(box.scrollHeight > box.clientHeight + 1))
    watch.observe(box); watch.observe(inside)
    return () => watch.disconnect()
  }, [])
  return (
    <section ref={panel} aria-label={title} data-panel="" data-side-panel="" data-long={long || undefined} tabIndex={long ? 0 : undefined}>
      <div ref={content}>
        <div data-panel-head=""><h2 data-panel-title="">{title}</h2>{action}</div>
        <div data-side-body="">{children}</div>
      </div>
    </section>
  )
}
