import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { UsersRound, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Workspace } from "./api";
import type { AccessSummary, Grant, PageRole, PagesApi, SharingTarget } from "./pagesApi";
import { ConfirmDialog, Problem, SearchSelect } from "./controls";
import { GroupAvatar } from "./house/group-avatar";
import { InitialsAvatar } from "./house/initials-avatar";
import { PendingLabel } from "./house/motion";
import { PermissionDetails } from "./PermissionDetails";
import { errorMessage, LoadingRows, tapIcon } from "./shell";
import { accessChanged, availablePrincipals, emptyGrantMessage, grantLabel, inheritLabel, sharingPrincipals } from "./sharingModel";
import { toast } from "./toast";

const roles: PageRole[] = ["viewer", "commenter", "editor"];
const Face = ({ type, id, name }: { type: string; id: string; name: string }) => type === "group" ? <GroupAvatar id={id} name={name} icon={UsersRound} size="small"/> : <InitialsAvatar id={id} name={name} size="small"/>;

// Opened with the mouse, the first control has the focus without a ring. The first key brings the ring.
let byMouse = false;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => { byMouse = true; }, true);
  window.addEventListener("keydown", () => { byMouse = false; }, true);
}

type PanelProps = { api: PagesApi; target: SharingTarget; /** The page it is in, for a subpage. */ above: string | null; members: Workspace["members"]; groups: Workspace["groups"]; onClose: () => void; onSaved: () => Promise<void> };

/** Who can open a page, in a small window at what was pressed. On a phone it comes from the bottom edge. */
export function PermissionsPanel({ api, target, above, members, groups, onClose, onSaved }: PanelProps) {
  const [summary, setSummary] = useState<AccessSummary | null>(null), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  const [inherits, setInherits] = useState(true), [grants, setGrants] = useState<Grant[]>([]), [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false), [confirmed, setConfirmed] = useState(false), [needsConfirmation, setNeedsConfirmation] = useState(false), [quiet, setQuiet] = useState(byMouse);
  // In the side panel of a small window there is no room beside the row, so it takes the bottom edge as well.
  const [sheet] = useState(() => matchMedia("(max-width: 767px)").matches || !target.at?.isConnected || !!target.at.closest('[role="dialog"]'));
  const row = target.at?.closest<HTMLElement>("[data-tree-row]"), anchor = useRef(row ?? target.at ?? null), box = useRef<HTMLDivElement>(null), title = useId();
  const principals = sharingPrincipals(members, groups), dirty = !!summary && accessChanged(summary, inherits, grants);
  const label = (grant: Grant) => principals.find(entry => entry.type === grant.principalType && entry.id === grant.principalId)?.name ?? grant.name ?? "Somebody who left";
  useEffect(() => {
    let active = true;
    api.access(target.id).then(value => { if (active) { setSummary(value); setInherits(value.inherits); setGrants(value.grants); } }).catch(failure => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [api, target.id, attempt]);
  // The first thing to choose has the focus as soon as it is there.
  const ready = !!summary;
  useEffect(() => { if (ready && (box.current?.contains(document.activeElement) || document.activeElement === document.body)) box.current?.querySelector<HTMLElement>("#permission-mode")?.focus(); }, [ready]);
  const leave = () => { if (busy) return; if (dirty) setAsking(true); else onClose(); }, latest = useRef(leave); latest.current = leave;
  // What opened it closes it again.
  useEffect(() => {
    const button = target.at;
    if (!button || sheet) return;
    const press = (event: Event) => { event.preventDefault(); event.stopPropagation(); latest.current(); };
    button.addEventListener("click", press, true); button.setAttribute("aria-expanded", "true");
    return () => { button.removeEventListener("click", press, true); button.setAttribute("aria-expanded", "false"); };
  }, [target.at, sheet]);
  function changed() { setConfirmed(false); setNeedsConfirmation(false); setError(""); }
  async function save() {
    setBusy(true); setError("");
    try { await api.saveAccess(target.id, { inherits, grants: inherits ? [] : grants, confirmSelfLockout: confirmed, seen: summary?.sign }); }
    catch (failure) {
      const text = errorMessage(failure), own = text.includes("Confirm self-lockout");
      setNeedsConfirmation(own); if (!own) setError(text); setBusy(false);
      if (text.includes("in the meantime")) setAttempt(value => value + 1);
      return;
    }
    onClose();
    toast("Saved. The people you chose can open it now.");
    // The change is stored. A list that could not be loaded again is no reason to say it was not.
    try { await onSaved(); } catch { toast("The page list could not be refreshed. Reload the window to see the change.", { problem: true }); }
    backToShare();
  }
  function focusBack(event: Event) {
    event.preventDefault();
    if (target.at?.isConnected) target.at.focus({ preventScroll: true }); else backToShare();
  }
  const manage = !!summary?.canManage, heading = manage ? `Share “${target.name}”` : `Who can open “${target.name}”`;
  const manners = { className: "pw-permissions", "data-quiet": quiet || undefined, onKeyDown: () => setQuiet(false), onCloseAutoFocus: focusBack };
  const content = <>
    <div className="pw-permissions-body">
      {!summary && !error && <LoadingRows rows={3} label="Loading who can open it"/>}
      {summary && <>
        {manage && <div className="grid gap-2"><Label htmlFor="permission-mode">Who can open it</Label><Select value={inherits ? "inherit" : "chosen"} disabled={busy} onValueChange={value => { setInherits(value === "inherit"); changed(); }}><SelectTrigger id="permission-mode" className="w-full"><SelectValue/></SelectTrigger><SelectContent className="pw-permission-select"><SelectItem value="inherit">{inheritLabel(summary, above)}</SelectItem><SelectItem value="chosen">Only people I choose</SelectItem></SelectContent></Select></div>}
        {!inherits && manage && <section className="grid gap-3" aria-label="People and groups">
          <SearchSelect className="w-full" label="Add people or groups" placeholder="Add people or groups" noun="people and groups" value="" disabled={busy} options={availablePrincipals(principals, grants).map(entry => ({ value: entry.key, label: entry.name, note: entry.note, picture: <Face type={entry.type} id={entry.id} name={entry.name}/> }))}
            onChange={key => { const entry = principals.find(value => value.key === key); if (entry) { setGrants([...grants, { principalType: entry.type, principalId: entry.id, role: "viewer" }]); changed(); } }}/>
          {grants.length ? <ul className="pw-permission-list">{grants.map((grant, index) => <li key={`${grant.principalType}:${grant.principalId}`}><Face type={grant.principalType} id={grant.principalId} name={label(grant)}/><span title={label(grant)}>{label(grant)}</span>
            <Select value={grant.role} disabled={busy} onValueChange={role => { setGrants(grants.map((entry, position) => position === index ? { ...entry, role: role as PageRole } : entry)); changed(); }}><SelectTrigger size="sm" aria-label={`Access for ${label(grant)}`}><SelectValue/></SelectTrigger><SelectContent className="pw-permission-select">{roles.map(role => <SelectItem key={role} value={role}>{grantLabel(role)}</SelectItem>)}</SelectContent></Select>
            <Button variant="ghost" size="icon-sm" className={tapIcon} disabled={busy} aria-label={`Remove ${label(grant)}`} title="Remove" onClick={() => { setGrants(grants.filter((_, position) => position !== index)); changed(); }}><X aria-hidden="true"/></Button></li>)}</ul>
            : <p role="status">{summary.workspaceRole === "admin" ? emptyGrantMessage.split(". ")[0] + "." : emptyGrantMessage}</p>}
        </section>}
        <PermissionDetails summary={summary} inherits={inherits} inside={!!above} label={label}/>
      </>}
    </div>
    {error && <Problem retry={summary ? undefined : () => { setError(""); setAttempt(value => value + 1); }}>{error}</Problem>}
    {needsConfirmation && <label className="pw-permission-confirm"><Checkbox className="mt-0.5" checked={confirmed} disabled={busy} onCheckedChange={value => setConfirmed(value === true)}/><span>After this I may not be able to open it myself, and only an admin or editor can change it back. Save it anyway.</span></label>}
    {dirty && <div className="pw-permissions-foot"><Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || (needsConfirmation && !confirmed)} aria-busy={busy} onClick={() => void save()}><PendingLabel busy={busy} label="Save" pending="Saving…"/></Button></div>}
    {asking && <ConfirmDialog title="Leave without saving?" action="Leave without saving" close={() => setAsking(false)} run={async () => onClose()}>Your changes to who can open this page are not saved yet.</ConfirmDialog>}
  </>;
  if (sheet) return <Dialog open onOpenChange={open => { if (!open) leave(); }}><DialogContent ref={box} {...manners} data-motion="dialog" aria-describedby={undefined} showCloseButton={!busy}><DialogTitle>{heading}</DialogTitle>{content}</DialogContent></Dialog>;
  // A press on the button that opened it is answered by the button.
  const outside = (event: { target: EventTarget | null; preventDefault: () => void }) => { if (event.target instanceof Node && target.at?.contains(event.target)) event.preventDefault(); };
  return <Popover open onOpenChange={open => { if (!open) leave(); }}><PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>}/>
    <PopoverContent ref={box} {...manners} align={row ? "start" : "end"} side={row ? "right" : "bottom"} sideOffset={8} collisionPadding={12} aria-labelledby={title} onInteractOutside={outside}><h2 id={title}>{heading}</h2>{content}</PopoverContent></Popover>;
}
/** The page is read again after a change, so its Share button is a new one a moment later. */
function backToShare() {
  let left = 30;
  const timer = window.setInterval(() => {
    if (!left-- || (document.activeElement && document.activeElement !== document.body)) return window.clearInterval(timer);
    const button = document.querySelector<HTMLElement>("[data-share]");
    if (button) { button.focus({ preventScroll: true }); window.clearInterval(timer); }
  }, 100);
}
