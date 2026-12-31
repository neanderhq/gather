import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Check, TriangleAlert, X } from "lucide-react";
import "./toast.css";

// Short messages at the edge of the screen, where they are seen wherever the page is scrolled to.
type Toast = { id: number; text: string; kind: "done" | "problem"; action?: { label: string; run: () => void } };
let shown: Toast[] = [], next = 1;
const listeners = new Set<() => void>();
const publish = (value: Toast[]) => { shown = value; listeners.forEach(listener => listener()); };
const dismiss = (id: number) => publish(shown.filter(item => item.id !== id));

/** For another workspace: a message can name a page of the one before. */
export const clearToasts = () => publish([]);

export function toast(text: string, options: { problem?: boolean; action?: Toast["action"] } = {}) {
  const id = next++;
  publish([...shown.filter(item => item.text !== text), { id, text, kind: options.problem ? "problem" as const : "done" as const, action: options.action }].slice(-3));
  window.setTimeout(() => dismiss(id), options.problem || options.action ? 9000 : 4500);
}

export function Toaster() {
  const items = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => shown);
  return createPortal(<div data-ui="toasts" role="region" aria-label="Messages">
    {items.map(item => <div key={item.id} data-toast={item.kind} role={item.kind === "problem" ? "alert" : "status"}>
      {item.kind === "problem" ? <TriangleAlert size={16} aria-hidden="true"/> : <Check size={16} aria-hidden="true"/>}
      <span>{item.text}</span>
      {item.action && <button type="button" data-toast-action="" onClick={() => { item.action!.run(); dismiss(item.id); }}>{item.action.label}</button>}
      <button type="button" data-toast-close="" data-hint="Dismiss" aria-label="Dismiss message" onClick={() => dismiss(item.id)}><X size={14} aria-hidden="true"/></button>
    </div>)}
  </div>, document.body);
}
