import { useRef, useState, type RefObject } from "react"

function Remember({ from }: { from: RefObject<Element | null> }) {
  // Read while the window is drawn, before one of its fields takes the focus.
  useState(() => { from.current = document.activeElement })
  return null
}

/** A window opened without a trigger of its own gives the focus back to the button that was pressed. */
export function useReturnFocus(handler?: (event: Event) => void) {
  const from = useRef<Element | null>(null)
  return {
    remember: <Remember from={from} />,
    onCloseAutoFocus: (event: Event) => {
      handler?.(event)
      if (event.defaultPrevented || !(from.current instanceof HTMLElement) || !from.current.isConnected) return
      event.preventDefault()
      from.current.focus()
    },
  }
}
