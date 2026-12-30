import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { FileText, Mail, UsersRound, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Workspace } from "./api";
import type { AccessImpact, AccessSummary, Grant, Invited, PageRole, PagesApi, Sent, SharingTarget } from "./pagesApi";
import { ConfirmDialog, matches, MoreMenu, Problem } from "./controls";
import { ChoiceCards } from "./house/choice-cards";
import { GroupAvatar } from "./house/group-avatar";
import { InitialsAvatar } from "./house/initials-avatar";
import { PendingLabel } from "./house/motion";
import { PermissionDetails } from "./PermissionDetails";
import { copyText, errorMessage, LoadingRows, tapIcon } from "./shell";
import { accessChanged, availablePrincipals, emptyGrantMessage, grantLabel, impactWords, inheritLabel, keptGrants, sharingPrincipals, takeAddresses, type Chosen } from "./sharingModel";
import { toast } from "./toast";

const roles: PageRole[] = ["viewer", "commenter", "editor"];
const Face = ({ type, id, name }: { type: string; id: string; name: string }) => type === "group" ? <GroupAvatar id={id} name={name} icon={UsersRound} size="small"/> : <InitialsAvatar id={id} name={name} size="small"/>;

const Guest = () => <span data-guest-mark="">Guest</span>;

// Opened with the mouse, the first control has the focus without a ring. The first key brings the ring.
let byMouse = false;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => { byMouse = true; }, true);
  window.addEventListener("keydown", () => { byMouse = false; }, true);
}

type PanelProps = { api: PagesApi; target: SharingTarget; /** The page it is in, for a subpage. */ above: string | null; members: Workspace["members"]; groups: Workspace["groups"]; onClose: () => void; onSaved: () => Promise<void>; /** Somebody was invited: the lists behind the window are read again. */ onInvited: () => Promise<void> };

/** Who can open a page, in a small window at what was pressed. On a phone it comes from the bottom edge. */
export function PermissionsPanel({ api, target, above, members, groups, onClose, onSaved, onInvited }: PanelProps) {
  const [summary, setSummary] = useState<AccessSummary | null>(null), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  const [inherits, setInherits] = useState(true), [grants, setGrants] = useState<Grant[]>([]), [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false), [confirmed, setConfirmed] = useState(false), [needsConfirmation, setNeedsConfirmation] = useState(false), [quiet, setQuiet] = useState(byMouse);
  // In the side panel of a small window there is no room beside the row, so it takes the bottom edge as well.
  const [sheet] = useState(() => matchMedia("(max-width: 767px)").matches || !target.at?.isConnected || !!target.at.closest('[role="dialog"]'));
  const row = target.at?.closest<HTMLElement>("[data-tree-row]"), anchor = useRef(row ?? target.at ?? null), box = useRef<HTMLDivElement>(null), title = useId();
  const principals = sharingPrincipals(members, groups), dirty = !!summary && accessChanged(summary, inherits, grants);
  const isGuest = (grant: Grant) => grant.guest || grant.principalType === "user" && members.some(member => member.userId === grant.principalId && member.status === "guest");
  const [impact, setImpact] = useState<AccessImpact | null>(null), plan = JSON.stringify({ inherits, grants });
  // Before anything is saved it says who gets in and who does not any more.
  useEffect(() => {
    setImpact(null);
    if (!dirty) return;
    let active = true;
    const timer = window.setTimeout(() => { api.accessImpact(target.id, { inherits, grants }).then(value => { if (active) setImpact(value); }).catch(() => undefined); }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [api, target.id, dirty, plan]);
  /** After an invitation. What is being changed in the list stays as it is. */
  async function again() {
    const value = await api.access(target.id);
    setSummary(before => dirty && before ? { ...before, invited: value.invited } : value);
    if (!dirty) { setInherits(value.inherits); setGrants(value.grants); }
  }
  const label = (grant: Grant) => principals.find(entry => entry.type === grant.principalType && entry.id === grant.principalId)?.name ?? grant.name ?? "Somebody who left";
  useEffect(() => {
    let active = true;
    api.access(target.id).then(value => { if (active) { setSummary(value); setInherits(value.inherits); setGrants(value.grants); } }).catch(failure => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [api, target.id, attempt]);
  // The first thing to choose has the focus as soon as it is there.
  const ready = !!summary;
  useEffect(() => { if (ready && (box.current?.contains(document.activeElement) || document.activeElement === document.body)) box.current?.querySelector<HTMLElement>("#share-with, #permission-mode")?.focus(); }, [ready]);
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
    try { await api.saveAccess(target.id, { inherits, grants, confirmSelfLockout: confirmed, seen: summary?.sign }); }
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
        {manage && <ShareWith api={api} pageId={target.id} admin={summary.workspaceRole === "admin"} principals={availablePrincipals(principals, grants)} known={principals} draft={dirty} disabled={busy} onAdd={(people, role) => { setGrants([...grants, ...people.map(person => ({ principalType: person.type, principalId: person.id, role }))]); changed(); }} onShared={async () => { await again(); void onInvited(); }}/>}
        {manage && <div className="grid gap-2"><Label htmlFor="permission-mode">Who can open it</Label><Select value={inherits ? "inherit" : "chosen"} disabled={busy} onValueChange={value => { const next = value === "inherit"; setInherits(next); setGrants(keptGrants(summary, grants, next)); changed(); }}><SelectTrigger id="permission-mode" className="w-full"><SelectValue/></SelectTrigger><SelectContent className="pw-permission-select"><SelectItem value="inherit">{inheritLabel(summary, above)}</SelectItem><SelectItem value="chosen">Only people I choose</SelectItem></SelectContent></Select></div>}
        {inherits && <PermissionDetails summary={summary} inherits={inherits} inside={!!above} label={label}/>}
        {manage && (!inherits || !!grants.length || !!summary.invited?.length) && <section className="grid gap-3" aria-label="People with access">
          {inherits && <p>Also shared with</p>}
          {(!!grants.length || !!summary.invited?.length) && <ul className="pw-permission-list">{grants.map((grant, index) => <li key={`${grant.principalType}:${grant.principalId}`}><Face type={grant.principalType} id={grant.principalId} name={label(grant)}/><span title={label(grant)}>{label(grant)}{isGuest(grant) && <Guest/>}</span>
            <Select value={grant.role} disabled={busy} onValueChange={role => { setGrants(grants.map((entry, position) => position === index ? { ...entry, role: role as PageRole } : entry)); changed(); }}><SelectTrigger size="sm" className="w-full" aria-label={`Access for ${label(grant)}`}><SelectValue/></SelectTrigger><SelectContent className="pw-permission-select">{roles.map(role => <SelectItem key={role} value={role}>{grantLabel(role)}</SelectItem>)}</SelectContent></Select>
            <Button variant="ghost" size="icon-sm" className={tapIcon} disabled={busy} aria-label={`Remove ${label(grant)}`} data-hint="Remove" onClick={() => { setGrants(grants.filter((_, position) => position !== index)); changed(); }}><X aria-hidden="true"/></Button></li>)}
            {summary.invited?.map(item => <InvitedRow key={item.id} api={api} pageId={target.id} item={item} admin={summary.workspaceRole === "admin"} disabled={busy} changed={again}/>)}</ul>}
          {!inherits && !grants.length && <p role="status">{summary.workspaceRole === "admin" ? emptyGrantMessage.split(". ")[0] + "." : emptyGrantMessage}</p>}
        </section>}
        {!inherits && <PermissionDetails summary={summary} inherits={inherits} inside={!!above} label={label}/>}
      </>}
    </div>
    {error && <Problem retry={summary ? undefined : () => { setError(""); setAttempt(value => value + 1); }}>{error}</Problem>}
    {dirty && impact && impactWords(impact) && <p className="pw-permission-impact" role="status">{impactWords(impact)}</p>}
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

type Principals = ReturnType<typeof sharingPrincipals>;
/** The first line of the window: names, groups and email addresses, what they may do, and off it goes. It only ever adds. */
function ShareWith({ api, pageId, admin, principals, known, draft, disabled, onAdd, onShared }: { api: PagesApi; pageId: string; admin: boolean; /** Those who are not on the list yet. */ principals: Principals; known: Principals; /** The list below has changes that are not saved: people join those. */ draft: boolean; disabled: boolean; onAdd: (people: NonNullable<Chosen["person"]>[], role: PageRole) => void; onShared: () => Promise<void> }) {
  const [typed, setTyped] = useState(""), [chosen, setChosen] = useState<Chosen[]>([]), [role, setRole] = useState<PageRole>("viewer"), [scope, setScope] = useState("page"), [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [unsent, setUnsent] = useState<(Sent & { workspaceInvitationId: string | null })[]>([]), field = useRef<HTMLInputElement>(null), list = useId(), help = useId();
  const pending = takeAddresses(typed, known, chosen, true), fresh = pending.chosen.filter(item => !item.person), workspace = admin && scope === "workspace" && fresh.length > 0;
  const found = typed.trim() ? principals.filter(entry => !chosen.some(item => item.key === entry.key) && matches(typed, entry.name, entry.email)).slice(0, 6) : [], at = Math.min(active, found.length - 1), showing = open && found.length > 0;
  // A member of the workspace is a viewer or an editor there.
  const sentRole = workspace && role === "commenter" ? "viewer" : role;
  const pick = (entry: Principals[number]) => { setChosen([...chosen, { key: entry.key, name: entry.name, person: { type: entry.type, id: entry.id } }]); setTyped(""); setActive(0); setError(""); field.current?.focus(); };
  const type = (value: string) => { const next = takeAddresses(value, known, chosen); setChosen(next.chosen); setTyped(next.rest); setOpen(true); setActive(0); setError(""); };
  async function submit() {
    const { chosen: all, rest } = pending;
    if (rest.trim()) return setError(rest.includes("@") ? `“${rest.trim()}” is not a full email address.` : "Choose a name from the list, or enter a full email address.");
    if (!all.length) { field.current?.focus(); return setError("Enter a name or an email address."); }
    const people = all.flatMap(item => item.person ?? []), emails = all.filter(item => !item.person).map(item => item.key);
    if (draft && emails.length) return setError("Save your changes below first, then invite a new address.");
    if (draft) { onAdd(people.filter(person => principals.some(entry => entry.type === person.type && entry.id === person.id)), role); setChosen([]); setTyped(""); return; }
    setBusy(true); setError(""); setChosen(all); setTyped("");
    const failed: typeof unsent = [];
    let done = 0;
    try {
      if (people.length || !workspace) {
        const result = await api.share(pageId, { people: people.map(person => ({ principalType: person.type, principalId: person.id })), emails: workspace ? [] : emails, role: sentRole });
        failed.push(...result.invited.filter(item => !item.sent).map(item => ({ ...item, workspaceInvitationId: null })));
        done += result.invited.length - failed.length; setChosen(workspace ? all.filter(item => !item.person) : []);
        const sent = result.invited.length ? "" : result.added.length ? "Shared. They can open it now." : "They could open it already.";
        if (sent) toast(sent);
      }
      if (workspace) for (const email of emails) {
        const result = await api.inviteMember(pageId, email, sentRole === "editor" ? "editor" : "viewer");
        setChosen(previous => previous.filter(item => item.key !== email));
        if (result.sent) done++; else failed.push({ id: result.id, email, sent: false, workspaceInvitationId: result.id });
      }
      if (done) toast(done === 1 ? "The invitation is on its way." : `${done} invitations are on their way.`);
    } catch (failure) { setError(errorMessage(failure)); }
    setUnsent(failed);
    await onShared().catch(() => undefined);
    setBusy(false);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (showing && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); setActive((at + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length); }
    else if (event.key === "Enter") { event.preventDefault(); if (showing) pick(found[at]); else void submit(); }
    else if (event.key === "Escape" && showing) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
    else if (event.key === "Backspace" && !typed && chosen.length) setChosen(chosen.slice(0, -1));
  }
  const off = disabled || busy;
  return <section className="pw-share-with" aria-label="Share with somebody">
    <div className="pw-share-row">
      <div className="pw-share-field" data-disabled={off || undefined} aria-invalid={!!error || undefined} onMouseDown={event => { if (event.target === event.currentTarget) { event.preventDefault(); field.current?.focus(); } }}>
        {chosen.map(item => <span key={item.key} data-share-chip=""><span title={item.name}>{item.name}</span><button type="button" disabled={off} data-hint="Remove" aria-label={`Take out ${item.name}`} onClick={() => { setChosen(chosen.filter(other => other !== item)); field.current?.focus(); }}><X aria-hidden="true"/></button></span>)}
        <input ref={field} id="share-with" type="text" inputMode="email" role="combobox" aria-label="Name or email" aria-expanded={showing} aria-controls={showing ? list : undefined} aria-activedescendant={showing ? `${list}-${at}` : undefined} aria-autocomplete="list" aria-describedby={error ? help : undefined} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={5000} placeholder={chosen.length ? "" : "Name or email"} value={typed} disabled={off} onChange={event => type(event.target.value)} onKeyDown={onKeyDown} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}/>
      </div>
      <Select value={sentRole} disabled={off} onValueChange={value => setRole(value as PageRole)}><SelectTrigger aria-label="Access" className="w-full"><SelectValue/></SelectTrigger><SelectContent className="pw-permission-select">{roles.filter(value => !workspace || value !== "commenter").map(value => <SelectItem key={value} value={value}>{grantLabel(value)}</SelectItem>)}</SelectContent></Select>
      <Button disabled={off} aria-busy={busy} onClick={() => void submit()}><PendingLabel busy={busy} label={draft ? "Add" : "Invite"} pending="Inviting…"/></Button>
      {showing && <ul id={list} role="listbox" aria-label="People and groups" className="pw-share-found">{found.map((entry, index) => <li key={entry.key} id={`${list}-${index}`} role="option" aria-selected={index === at} onPointerMove={() => setActive(index)} onMouseDown={event => { event.preventDefault(); pick(entry); }}><Face type={entry.type} id={entry.id} name={entry.name}/><span><span>{entry.name}</span><small>{entry.note}</small></span></li>)}</ul>}
    </div>
    {error && <p id={help} role="alert" className="pw-share-error">{error}</p>}
    {fresh.length > 0 && !draft && (admin ? <ChoiceCards legend="What a new person can open" value={scope} disabled={off} onChange={setScope} options={[
      { value: "page", label: "Only this page", note: "Sees this page and the pages inside it, nothing else", icon: FileText },
      { value: "workspace", label: "Add to the workspace", note: "Becomes a member and sees everything members see", icon: UsersRound },
    ]}/> : <p>{fresh.length === 1 ? "A new person sees" : "New people see"} this page and the pages inside it, nothing else.</p>)}
    {unsent.map(item => <div key={item.id} role="alert" className="pw-share-unsent"><p>The email to <strong>{item.email}</strong> could not be sent. Copy the link and send it yourself.</p><Button size="sm" variant="outline" onClick={() => void copyLink(api, pageId, item)}>Copy link</Button></div>)}
  </section>;
}
async function copyLink(api: PagesApi, pageId: string, item: Pick<Invited, "id" | "email" | "workspaceInvitationId">) {
  try { await copyText((await api.invitation(pageId, item).link()).url); toast(`The link for ${item.email} is copied. It works only for this address.`); }
  catch (failure) { toast(errorMessage(failure), { problem: true }); }
}

const undelivered: Partial<Record<NonNullable<Invited["emailStatus"]>, string>> = { rejected: "The address refused the email", expired: "The email was not sent", uncertain: "The email is not confirmed" };
/** Somebody who has not accepted yet. What is done here counts at once. */
function InvitedRow({ api, pageId, item, admin, disabled, changed }: { api: PagesApi; pageId: string; item: Invited; admin: boolean; disabled: boolean; changed: () => Promise<void> }) {
  const [busy, setBusy] = useState(false), whole = !!item.workspaceInvitationId, off = disabled || busy, mine = api.invitation(pageId, item), may = !whole || admin;
  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try { const result = await work(); if ((result as { sent?: boolean } | undefined)?.sent === false) toast("The email could not be sent. Copy the link and send it yourself.", { problem: true }); else toast(done); await changed(); }
    catch (failure) { toast(errorMessage(failure), { problem: true }); }
    finally { setBusy(false); }
  }
  return <li><span data-avatar="" className="pw-invited-sign" aria-hidden="true"><Mail/></span>
    <span className="pw-invited-name" title={item.email}><span>{item.email}</span><small>{!item.open ? "The invitation has expired" : item.emailStatus && undelivered[item.emailStatus] || (whole ? "Invited as member, not joined" : "Invited, not joined yet")}</small></span>
    {whole ? <span className="pw-invited-role">{grantLabel(item.role)}</span> : <Select value={item.role} disabled={off} onValueChange={role => void run(() => mine.setRole(role as PageRole), "Saved")}><SelectTrigger size="sm" className="w-full" aria-label={`Access for ${item.email}`}><SelectValue/></SelectTrigger><SelectContent className="pw-permission-select">{roles.map(role => <SelectItem key={role} value={role}>{grantLabel(role)}</SelectItem>)}</SelectContent></Select>}
    {may ? <MoreMenu name={item.email} items={[item.open && { label: "Copy link", disabled: off, run: () => void copyLink(api, pageId, item) }, { label: "Send again", disabled: off, run: () => void run(() => mine.resend(), `The invitation to ${item.email} was sent again.`) }, { label: "Remove", destructive: true, disabled: off, run: () => void run(() => mine.cancel(), `${item.email} is not invited any more.`) }]}/> : <span/>}</li>;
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
