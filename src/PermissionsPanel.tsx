import { useEffect, useState } from "react";
import { UsersRound, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Workspace } from "./api";
import type { AccessSummary, Grant, PageRole, PagesApi, SharingTarget } from "./pagesApi";
import { Problem, SearchSelect } from "./controls";
import { GroupAvatar } from "./house/group-avatar";
import { InitialsAvatar } from "./house/initials-avatar";
import { PendingLabel } from "./house/motion";
import { PermissionDetails } from "./PermissionDetails";
import { errorMessage, LoadingRows, tapIcon } from "./shell";
import { availablePrincipals, emptyGrantMessage, grantLabel, sharingPrincipals } from "./sharingModel";
import { toast } from "./toast";

const roles: PageRole[] = ["viewer", "commenter", "editor"];
const Face = ({ type, id, name }: { type: string; id: string; name: string }) => type === "group" ? <GroupAvatar id={id} name={name} icon={UsersRound} size="small"/> : <InitialsAvatar id={id} name={name} size="small"/>;

export function PermissionsPanel({ api, target, members, groups, onClose, onSaved }: { api: PagesApi; target: SharingTarget; members: Workspace["members"]; groups: Workspace["groups"]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [summary, setSummary] = useState<AccessSummary | null>(null), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  const [inherits, setInherits] = useState(true), [grants, setGrants] = useState<Grant[]>([]), [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false), [confirmed, setConfirmed] = useState(false), [needsConfirmation, setNeedsConfirmation] = useState(false);
  const principals = sharingPrincipals(members, groups);
  const label = (grant: Grant) => principals.find(entry => entry.type === grant.principalType && entry.id === grant.principalId)?.name ?? grant.name ?? "Somebody who left";
  useEffect(() => {
    let active = true;
    setError("");
    api.access(target).then(value => { if (active) { setSummary(value); setInherits(value.inherits); setGrants(value.grants); } }).catch(failure => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [api, target, attempt]);
  function changed() { setDirty(true); setConfirmed(false); setNeedsConfirmation(false); setError(""); }
  async function save() {
    setBusy(true); setError("");
    try { await api.saveAccess(target, { inherits, grants: inherits && target.kind === "page" ? [] : grants, confirmSelfLockout: confirmed }); }
    catch (failure) {
      const own = errorMessage(failure).includes("Confirm self-lockout");
      setNeedsConfirmation(own); if (!own) setError(errorMessage(failure)); setBusy(false); return;
    }
    toast("Saved. The people you chose can open it now.");
    // The change is stored. A list that could not be loaded again is no reason to say it was not.
    try { await onSaved(); } catch { toast("The page list could not be refreshed. Reload the window to see the change.", { problem: true }); }
    onClose();
  }
  const own = target.kind === "space" || !inherits, manage = !!summary?.canManage;
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}><DialogContent className="pw-permissions" data-motion="dialog" showCloseButton={!busy}>
    <DialogHeader><DialogTitle>{manage ? `Share “${target.name}”` : `Who can open “${target.name}”`}</DialogTitle><DialogDescription>Only people in this workspace.</DialogDescription></DialogHeader>
    <div className="pw-permissions-body">
      {!summary && !error && <LoadingRows rows={3} label="Loading who can open it"/>}
      {summary && <>
        {target.kind === "page" && manage && <div className="grid gap-2"><Label htmlFor="permission-mode">Who can open it</Label><Select value={inherits ? "inherit" : "chosen"} disabled={busy} onValueChange={value => { setInherits(value === "inherit"); changed(); }}><SelectTrigger id="permission-mode" className="w-full"><SelectValue/></SelectTrigger><SelectContent className="pw-permission-select"><SelectItem value="inherit">Same as the place it is in</SelectItem><SelectItem value="chosen">Only people I choose</SelectItem></SelectContent></Select></div>}
        <PermissionDetails summary={summary} kind={target.kind} inherits={inherits} label={label}/>
        {own && manage && <section className="grid gap-3" aria-label="People and groups">
          <SearchSelect className="w-full" label="Add people or groups" placeholder="Add people or groups" noun="people and groups" value="" disabled={busy} options={availablePrincipals(principals, grants).map(entry => ({ value: entry.key, label: entry.name, note: entry.note, picture: <Face type={entry.type} id={entry.id} name={entry.name}/> }))}
            onChange={key => { const entry = principals.find(value => value.key === key); if (entry) { setGrants([...grants, { principalType: entry.type, principalId: entry.id, role: "viewer" }]); changed(); } }}/>
          <ul className="pw-permission-list">{grants.map((grant, index) => <li key={`${grant.principalType}:${grant.principalId}`}><Face type={grant.principalType} id={grant.principalId} name={label(grant)}/><span>{label(grant)}</span>
            <Select value={grant.role} disabled={busy} onValueChange={role => { setGrants(grants.map((entry, position) => position === index ? { ...entry, role: role as PageRole } : entry)); changed(); }}><SelectTrigger size="sm" aria-label={`Access for ${label(grant)}`}><SelectValue/></SelectTrigger><SelectContent className="pw-permission-select">{roles.map(role => <SelectItem key={role} value={role}>{grantLabel(role)}</SelectItem>)}</SelectContent></Select>
            <Button variant="ghost" size="icon-sm" className={tapIcon} disabled={busy} aria-label={`Remove ${label(grant)}`} title="Remove" onClick={() => { setGrants(grants.filter((_, position) => position !== index)); changed(); }}><X aria-hidden="true"/></Button></li>)}</ul>
          {!grants.length && <p role="status">{emptyGrantMessage(target.kind)}</p>}
        </section>}
      </>}
      {error && <Problem retry={summary ? undefined : () => setAttempt(value => value + 1)}>{error}</Problem>}
      {needsConfirmation && <label className="pw-permission-confirm"><Checkbox className="mt-0.5" checked={confirmed} disabled={busy} onCheckedChange={value => setConfirmed(value === true)}/><span>After this I may not be able to open it myself, and only an admin or editor can change it back. Save it anyway.</span></label>}
    </div>
    <DialogFooter><Button variant="outline" disabled={busy} onClick={onClose}>{manage ? "Cancel" : "Close"}</Button>{manage && <Button disabled={busy || !dirty || (needsConfirmation && !confirmed)} aria-busy={busy} onClick={() => void save()}><PendingLabel busy={busy} label="Save" pending="Saving…"/></Button>}</DialogFooter>
  </DialogContent></Dialog>;
}
