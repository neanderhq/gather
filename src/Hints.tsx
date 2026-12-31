import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Tooltip } from "radix-ui";

// Buttons that bring their own hint, in the same look: the fold button and pictures of the shared parts, and the editor's toolbar.
const own = '[data-ui="rail-toggle"], [data-picture-button], .bn-toolbar *';
const visible = (node: Node): string => node instanceof Element
  ? node.matches('[aria-hidden="true"], .sr-only, svg') ? "" : [...node.childNodes].map(visible).join("") : node.textContent ?? "";

/** The name of a button that shows only a picture, or the whole date of a short time. `data-hint` is a shorter one than the label for screen readers. */
function nameOf(button: HTMLElement) {
  if (button.matches(own) || (button.getAttribute("aria-haspopup") && button.dataset.state === "open")) return "";
  return button.dataset.hint ?? (visible(button).trim() ? "" : button.getAttribute("aria-label") ?? button.querySelector(".sr-only")?.textContent ?? "").trim();
}
const buttonAt = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('button, a[href], [role="button"], time[data-hint]') : null;

/** One hint for every button that shows only a picture, also in windows and menus. It stands once in the app and looks where
 *  the pointer and the keyboard are, so a button needs nothing but its label. Screen readers read that label and not this. */
export function Hints() {
  const [hint, setHint] = useState<{ name: string; box: DOMRect } | null>(null);
  useEffect(() => {
    let over: HTMLElement | null = null, timer = 0, shown = false, goneAt = -1000, byKey = false, x = -1, y = -1;
    const hide = () => {
      window.clearTimeout(timer);
      if (!shown) return;
      // At once, so Escape goes on to the window or panel behind it.
      shown = false; goneAt = performance.now(); flushSync(() => setHint(null));
    };
    const show = (button: HTMLElement, wait: number) => {
      hide(); over = button;
      const name = nameOf(button);
      if (name) timer = window.setTimeout(() => {
        const box = button.getBoundingClientRect(), now = nameOf(button);
        if (button.isConnected && box.width && now) { shown = true; setHint({ name: now, box }); }
      }, wait);
    };
    const onMove = (event: PointerEvent) => {
      // A page that changes under a still pointer is not a move.
      if (event.pointerType === "touch" || (event.clientX === x && event.clientY === y)) return;
      x = event.clientX; y = event.clientY; byKey = false;
      const button = event.buttons ? null : buttonAt(event.target);
      if (button === over) return;
      if (button) show(button, shown || performance.now() - goneAt < 300 ? 0 : 150); else { hide(); over = null; }
    };
    // A press, any key (also the first of a shortcut) or scrolling takes it away until the pointer has been somewhere else.
    const onPress = () => { byKey = false; hide(); };
    const onKey = (event: KeyboardEvent) => { hide(); if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return; byKey = event.key === "Tab" || event.key.startsWith("Arrow"); };
    // Only where Tab or an arrow key led. A closed menu that gives the focus back does not count.
    const onFocus = (event: FocusEvent) => { const button = buttonAt(event.target); if (byKey && button && button === event.target) show(button, 0); else if (byKey) hide(); };
    const onLeave = () => { hide(); over = null; };
    const options = { capture: true, passive: true };
    window.addEventListener("pointermove", onMove, options); window.addEventListener("pointerdown", onPress, options); window.addEventListener("keydown", onKey, options);
    window.addEventListener("focusin", onFocus, options); window.addEventListener("scroll", hide, options); window.addEventListener("resize", hide); window.addEventListener("blur", onLeave); document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", onMove, options); window.removeEventListener("pointerdown", onPress, options); window.removeEventListener("keydown", onKey, options);
      window.removeEventListener("focusin", onFocus, options); window.removeEventListener("scroll", hide, options); window.removeEventListener("resize", hide); window.removeEventListener("blur", onLeave); document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, []);
  if (!hint) return null;
  const { name, box: { left, top, width, height } } = hint;
  return <Tooltip.Provider disableHoverableContent><Tooltip.Root open key={`${left} ${top}`}>
    <Tooltip.Trigger asChild><span aria-hidden="true" style={{ position: "fixed", left, top, width, height, pointerEvents: "none" }}/></Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Content data-side-hint="" data-hint-below="" aria-hidden="true" side="bottom" sideOffset={6} collisionPadding={8}>{name}</Tooltip.Content></Tooltip.Portal>
  </Tooltip.Root></Tooltip.Provider>;
}
