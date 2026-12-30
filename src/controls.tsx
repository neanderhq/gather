import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, Ellipsis } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PendingLabel } from "./house/motion";
import { errorMessage, tapSmall } from "./shell";

export function Problem({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-3"><span>{children}</span>{retry && <Button type="button" variant="outline" size="sm" onClick={retry}>Try again</Button>}</AlertDescription></Alert>;
}
export type Tone = "info" | "success" | "warning" | "critical" | "neutral";
export const Status = ({ tone, children }: { tone: Tone; children: ReactNode }) => <Badge variant="secondary" data-status-badge={tone}>{children}</Badge>;

/** One choice out of a list that can be long: people, pages. Typing narrows it by name and by the line below the name. */
export type SearchOption = { value: string; label: string; note?: string; picture?: ReactNode };
export function SearchSelect({ id, label, value, placeholder = "Choose…", noun, options, disabled, className = "", onChange }: {
  id?: string; label: string; value: string; placeholder?: string; noun: string; options: readonly SearchOption[]; disabled?: boolean; className?: string; onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(""), [active, setActive] = useState(0), listId = useId(), list = useRef<HTMLUListElement>(null);
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean), long = options.length > 7;
  const shown = options.filter(option => { const text = `${option.label} ${option.note ?? ""}`.toLocaleLowerCase(); return words.every(word => text.includes(word)); });
  const chosen = options.find(option => option.value === value), at = Math.min(active, shown.length - 1);
  useEffect(() => { if (open) list.current?.querySelector("[data-active=true]")?.scrollIntoView({ block: "nearest" }); }, [open, at, query]);
  const change = (next: boolean) => { setOpen(next); setQuery(""); setActive(Math.max(0, options.findIndex(option => option.value === value))); };
  const pick = (option?: SearchOption) => { if (!option) return; change(false); if (option.value !== value) onChange(option.value); };
  function onKeyDown(event: KeyboardEvent) {
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? shown.length - 1 : undefined;
    if (next !== undefined && !(long && (event.key === "Home" || event.key === "End"))) { event.preventDefault(); setActive(Math.max(0, Math.min(shown.length - 1, next))); }
    if (event.key === "Enter") { event.preventDefault(); pick(shown[at]); }
  }
  return <Popover open={open} onOpenChange={change}>
    <PopoverTrigger asChild><button type="button" id={id} data-slot="select-trigger" data-multi-select="" disabled={disabled} aria-label={`${label}: ${chosen?.label ?? placeholder}`} className={className}>
      <span>{chosen?.label ?? placeholder}</span><ChevronDown aria-hidden="true"/>
    </button></PopoverTrigger>
    <PopoverContent align="start" collisionPadding={12} aria-label={label} data-search-select="" onKeyDown={onKeyDown}
      onOpenAutoFocus={event => { if (!long) { event.preventDefault(); list.current?.focus(); } }}>
      {long && <Input type="search" role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={shown[at] && `${listId}-${at}`} aria-label={`Search ${noun}`} placeholder={`Search ${noun}`} value={query} onChange={event => { setQuery(event.target.value); setActive(0); }}/>}
      <ul ref={list} id={listId} role="listbox" aria-label={label} tabIndex={long ? -1 : 0} aria-activedescendant={!long && shown[at] ? `${listId}-${at}` : undefined}>
        {shown.map((option, index) => <li key={option.value} id={`${listId}-${index}`} role="option" aria-selected={option.value === value} data-active={index === at} onPointerMove={() => setActive(index)} onClick={() => pick(option)}>
          {option.picture}<span><span>{option.label}</span>{option.note && <small>{option.note}</small>}</span>{option.value === value && <Check aria-hidden="true"/>}
        </li>)}
      </ul>
      {!shown.length && <p role="status">{query ? `Nothing found for “${query.trim()}”.` : `No ${noun} to choose from.`}</p>}
    </PopoverContent>
  </Popover>;
}

/** A small window that asks for one name. */
export function NameDialog({ title, description, label = "Name", initial = "", placeholder, min = 2, max = 80, action = "Save", run, close }: {
  title: string; description?: string; label?: string; initial?: string; placeholder?: string; min?: number; max?: number; action?: string; run: (name: string) => Promise<unknown>; close: () => void;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
    if (name === initial.trim() && initial) return close();
    if (name.length < min) return setError(`Use at least ${min} characters.`);
    setBusy(true); setError("");
    try { await run(name); close(); } catch (failure) { setError(errorMessage(failure)); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent data-motion="dialog" {...(description ? {} : { "aria-describedby": undefined })}>
    <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
    <form className="grid gap-4" noValidate onSubmit={submit}>
      <div className="grid gap-2"><Label htmlFor="dialog-name">{label}</Label><Input id="dialog-name" name="name" defaultValue={initial} placeholder={placeholder} maxLength={max} autoComplete="off" autoFocus aria-invalid={!!error || undefined} onFocus={event => event.currentTarget.select()}/></div>
      {error && <Problem>{error}</Problem>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" disabled={busy} aria-busy={busy}><PendingLabel busy={busy} label={action} pending="Saving…"/></Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}

export function ConfirmDialog({ title, children, action, destructive = false, run, close }: { title: string; children: ReactNode; action: string; destructive?: boolean; run: () => Promise<unknown>; close: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function go() { setBusy(true); setError(""); try { await run(); close(); } catch (failure) { setError(errorMessage(failure)); setBusy(false); } }
  return <AlertDialog open onOpenChange={open => { if (!open && !busy) close(); }}><AlertDialogContent data-motion="dialog">
    <AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{children}</AlertDialogDescription></AlertDialogHeader>
    {error && <Problem>{error}</Problem>}
    <AlertDialogFooter><AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel><Button variant={destructive ? "destructive" : "default"} disabled={busy} aria-busy={busy} onClick={() => void go()}><PendingLabel busy={busy} label={action} pending="One moment…"/></Button></AlertDialogFooter>
  </AlertDialogContent></AlertDialog>;
}

export type MenuAction = { label: string; run: () => void; disabled?: boolean; destructive?: boolean } | null | false | undefined;
export function MoreMenu({ name, items }: { name: string; items: MenuAction[] }) {
  const real = items.filter(item => !!item);
  if (!real.length) return null;
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className={tapSmall} data-hint="More" aria-label={`More actions for ${name}`}><Ellipsis aria-hidden="true"/></Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end">{real.map(item => <DropdownMenuItem key={item.label} disabled={item.disabled} variant={item.destructive ? "destructive" : "default"} onSelect={item.run}>{item.label}</DropdownMenuItem>)}</DropdownMenuContent>
  </DropdownMenu>;
}

/** Page buttons under a long list. Nothing when everything fits. */
export function Pager({ offset, size, total, noun, busy = false, onChange }: { offset: number; size: number; total: number; noun: string; busy?: boolean; onChange: (offset: number) => void }) {
  if (total <= size) return null;
  return <nav data-pager="" aria-label={`Pages of ${noun}`}><span role="status">{`${offset + 1}–${Math.min(offset + size, total)} of ${total}`}</span>
    <div><Button type="button" variant="outline" disabled={busy || offset === 0} onClick={() => onChange(Math.max(0, offset - size))}>Previous</Button><Button type="button" variant="outline" disabled={busy || offset + size >= total} onClick={() => onChange(offset + size)}>Next</Button></div>
  </nav>;
}

/** A list in its frame. It scrolls sideways inside the frame when it is wider than the window. */
export function TableFrame({ label, children }: { label: string; children: ReactNode }) {
  return <div data-table-frame="" role="region" aria-label={label} tabIndex={0} className="overflow-x-auto">{children}</div>;
}
export const matches = (query: string, ...texts: (string | null | undefined)[]) => {
  const text = texts.join(" ").toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every(word => text.includes(word));
};
export function ListSearch({ label, value, placeholder, autoFocus, onChange }: { label: string; value: string; placeholder: string; autoFocus?: boolean; onChange: (value: string) => void }) {
  return <label data-list-search="" className="max-md:-my-1 max-md:py-1"><span className="sr-only">{label}</span><Input type="search" value={value} placeholder={placeholder} maxLength={200} autoFocus={autoFocus} onChange={event => onChange(event.target.value)}/></label>;
}
