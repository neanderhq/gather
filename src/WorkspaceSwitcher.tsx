import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { Check, Plus } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, pictureText, type Identity } from "./api";
import { matches, Problem } from "./controls";
import { PendingLabel } from "./house/motion";
import { PictureButton, readPicture } from "./house/picture-setting";
import { errorMessage, roleLabel } from "./shell";

type Company = Identity["companies"][number];
const searchFrom = 8;

/** A workspace's logo, or its first letter. */
const Mark = ({ name, logo }: { name: string; logo?: string | null }) => <span data-picture="logo" aria-hidden="true" style={{ width: 28, height: 28, margin: 0, borderRadius: 8, fontSize: 13 }}>{logo ? <img src={logo} alt=""/> : (name.trim()[0] ?? "").toUpperCase()}</span>;

type ListProps = { companies: Company[]; companyId: string; canCreate: boolean; onOpen: () => void; onSwitch: (companyId: string) => void; onCreate: () => void };
/** What opens at the top of the side panel: every workspace this person is in, and a new one. */
export function WorkspaceMenu({ rail, ...list }: ListProps & { rail: boolean }) {
  return <DropdownMenu.Portal><DropdownMenu.Content data-side-menu="" data-workspace-menu="" data-motion="popup" side={rail ? "right" : "bottom"} align="start" sideOffset={rail ? 20 : 8} collisionPadding={8} aria-label="Workspaces" style={{ width: "min(280px, calc(100vw - 16px))" }}>
    <List {...list}/>
  </DropdownMenu.Content></DropdownMenu.Portal>;
}
// Mounted each time the menu opens, so it always starts with a fresh answer.
function List({ companies, companyId, canCreate, onOpen, onSwitch, onCreate }: ListProps) {
  const [query, setQuery] = useState(""), [unread, setUnread] = useState<string[]>([]), box = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null), newTab = useRef(false);
  // The words as they were typed come before names that only contain them somewhere.
  const phrase = query.trim().toLocaleLowerCase(), exact = (company: Company) => Number(company.name.toLocaleLowerCase().includes(phrase));
  const shown = companies.filter(company => matches(query, company.name)).sort((left, right) => exact(right) - exact(left));
  useEffect(() => {
    let active = true;
    onOpen();
    if (companies.length > 1) api<{ companies: string[] }>("/api/me/unread").then(value => { if (active) setUnread(value.companies); }).catch(() => undefined);
    // Not on a phone, where the keyboard would cover the list.
    const timer = window.setTimeout(() => { if (matchMedia("(hover: hover)").matches) search.current?.focus(); });
    return () => { active = false; window.clearTimeout(timer); };
  }, []);
  function onKeyDown(event: KeyboardEvent) {
    const items = [...box.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []];
    if (event.key === "Escape" || event.key === "Tab") return;
    // The menu would take every letter for its own jump to an entry.
    event.stopPropagation();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); items.at(event.key === "ArrowDown" ? 0 : -1)?.focus(); }
    if (event.key === "Enter") { event.preventDefault(); if (query) items[0]?.click(); }
  }
  return <>
    {companies.length >= searchFrom && <div className="p-1 pb-2" onKeyDown={onKeyDown}><Input ref={search} type="search" aria-label="Search workspaces" placeholder="Search workspaces" value={query} onChange={event => setQuery(event.target.value)}/></div>}
    <div ref={box} data-workspace-list="" onClick={event => { if (!newTab.current) event.preventDefault(); }}>
      {shown.map(company => { const here = company.companyId === companyId; return <DropdownMenu.Item key={company.companyId} asChild onSelect={() => { if (!newTab.current && !here) onSwitch(company.companyId); }}>
        <a href={`/?company=${encodeURIComponent(company.companyId)}`} title={company.name} aria-current={here || undefined} onClick={(event: MouseEvent) => { newTab.current = event.metaKey || event.ctrlKey || event.shiftKey; }}>
          <Mark name={company.name} logo={company.logo}/>
          <span className="flex min-w-0 flex-1 flex-col leading-tight"><span className="truncate">{company.name}</span><small className="text-xs text-muted-foreground">{roleLabel(company.role)}</small></span>
          {!here && unread.includes(company.companyId) && <span data-workspace-unread=""><span className="sr-only">Unread notifications</span></span>}
          {here && <Check aria-label="Open now"/>}
        </a>
      </DropdownMenu.Item>; })}
      {!shown.length && <p role="status" className="px-2 py-3 text-sm text-muted-foreground">Nothing found for “{query.trim()}”.</p>}
    </div>
    {canCreate && <><DropdownMenu.Separator/><DropdownMenu.Item onSelect={onCreate}><span className="grid w-7 place-items-center"><Plus aria-hidden="true"/></span><span>New workspace</span></DropdownMenu.Item></>}
  </>;
}

/** Name and logo of a new workspace. Nothing typed is lost when the server says no. */
export function NewWorkspaceDialog({ close, onCreated, onRefused }: { close: () => void; onCreated: (companyId: string, name: string) => Promise<void>; onRefused: () => void }) {
  const [name, setName] = useState(""), [logo, setLogo] = useState<{ file: Blob; url: string } | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [logoError, setLogoError] = useState("");
  const pick = useRef<HTMLButtonElement>(null), field = useRef<HTMLInputElement>(null), asked = useRef({ name: "", id: "" });
  useEffect(() => () => { if (logo) URL.revokeObjectURL(logo.url); }, [logo]);
  async function choose(file: File) {
    setLogoError("");
    try { const copy = await readPicture(file, false, 128 * 1024); setLogo({ file: copy, url: URL.createObjectURL(copy) }); }
    catch (failure) { setLogoError(errorMessage(failure)); }
    pick.current?.focus();
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const wanted = name.trim();
    if (busy) return;
    if (wanted.length < 2) return setError("Use at least 2 characters for the name.");
    setBusy(true); setError("");
    // The same request again after a lost answer finds the workspace it already made.
    if (asked.current.name !== wanted) asked.current = { name: wanted, id: crypto.randomUUID() };
    try { const { companyId } = await api<{ companyId: string }>("/api/companies", "POST", { requestId: asked.current.id, name: wanted, logo: await pictureText(logo?.file ?? null) }); await onCreated(companyId, wanted); }
    catch (failure) { setError(errorMessage(failure)); setBusy(false); onRefused(); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent data-motion="dialog" onOpenAutoFocus={event => { event.preventDefault(); field.current?.focus(); }}>
    <DialogHeader><DialogTitle>New workspace</DialogTitle><DialogDescription>It has its own pages, people and settings. You will be its first admin.</DialogDescription></DialogHeader>
    <form className="grid gap-4" noValidate onSubmit={submit}>
      <div className="grid gap-2"><Label htmlFor="workspace-name">Name</Label><Input ref={field} id="workspace-name" value={name} onChange={event => { setName(event.target.value); setError(""); }} placeholder="Acme Studio" maxLength={80} autoComplete="off" aria-invalid={!!error || undefined}/></div>
      <div className="grid gap-2" role="group" aria-labelledby="workspace-logo"><span id="workspace-logo" className="text-sm leading-none font-medium">Logo <span className="font-normal text-muted-foreground">(optional)</span></span>
        <div><PictureButton ref={pick} name="logo" align="start" picture={logo?.url} empty={<span>{(name.trim()[0] ?? "").toUpperCase()}</span>} busy={busy} onPick={file => void choose(file)} onRemove={() => { setLogo(null); setLogoError(""); pick.current?.focus(); }}/></div>
        {logoError && <Problem>{logoError}</Problem>}
      </div>
      {error && <Problem>{error}</Problem>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" disabled={busy} aria-busy={busy}><PendingLabel busy={busy} label="Create workspace" pending="Creating…"/></Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
