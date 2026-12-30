import { useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { decodePageReference } from "../server/page-reference.ts";
import { api, apiPathSegment, type Identity } from "./api";
import { AppLoader } from "./house/motion";
import { PagesWorkspace } from "./PagesWorkspace";
import { hasUnsavedPages, saveAllPages, takeUnsaved } from "./pageSaver";
import { copyText, errorMessage, RoundMark, productName } from "./shell";
import { clearToasts, toast } from "./toast";
import { NewWorkspaceDialog, WorkspaceMenu } from "./WorkspaceSwitcher";

type Go = (path: string, options?: { replace?: boolean }) => void;
const askedIn = (address: string) => new URLSearchParams(address.split("?")[1] ?? "").get("company");
const homeOf = (companyId: string) => `/?company=${encodeURIComponent(companyId)}`;
const pageIn = (address: string) => decodePageReference(address.match(/^\/p\/([^/?#]+)/)?.[1] ?? "");
const draft = () => [...document.querySelectorAll<HTMLTextAreaElement>(".pw-panel-form textarea")].some(field => field.value.trim());

/** Decides which workspace this tab shows. The address says it; every step in the browser's history remembers its own.
 *  The part below is made anew for each workspace, so nothing of the one before can stay on the screen. */
export function Workspaces({ identity, address, navigate, refresh, check, logout }: { identity: Identity; address: string; navigate: Go; refresh: () => Promise<boolean>; check: () => void; logout: () => Promise<void> }) {
  const { companies } = identity, several = companies.length > 1, member = (id?: string | null) => companies.find(company => company.companyId === id);
  const names = useRef(new Map<string, string>()), last = useRef("");
  for (const company of companies) names.current.set(company.companyId, company.name);
  const inAddress = askedIn(address), asked = inAddress ?? (window.history.state as { company?: string } | null)?.company ?? null;
  // A link to a page without its workspace: the server says where it is, and only when this person may open it.
  const [found, setFound] = useState<{ address: string; companyId: string | null } | null>(null);
  const reference = !asked && several ? pageIn(address) : undefined, searching = !!reference && found?.address !== address;
  useEffect(() => {
    if (!searching) return;
    let active = true;
    api<{ companyId: string }>(`/api/me/pages/${apiPathSegment(reference)}`).then(value => value.companyId, () => null).then(companyId => { if (active) setFound({ address, companyId }); });
    return () => { active = false; };
  }, [searching, address]);

  const company = (member(asked) ?? (reference ? member(found?.companyId) : undefined) ?? member(last.current) ?? member(identity.lastCompanyId) ?? companies[0])!, { companyId } = company;
  const refused = !!asked && !member(asked), lost = refused && names.current.has(asked), missing = refused && !lost;
  const [creating, setCreating] = useState(false), [asking, setAsking] = useState<{ words: string; go: () => void } | null>(null), leaving = useRef(false);

  useEffect(() => { if (!searching) last.current = companyId; }, [searching, companyId]);
  useEffect(() => { if (!searching && several && companyId !== identity.lastCompanyId) void api("/api/me", "PATCH", { lastCompanyId: companyId }).catch(() => undefined); }, [searching, several, companyId]);
  useEffect(() => {
    if (searching || missing) return;
    if (lost) {
      const words = takeUnsaved(asked!);
      clearToasts();
      toast(`You no longer have access to “${names.current.get(asked!)}”. This is “${company.name}”.`, { problem: true, action: words ? { label: "Copy unsaved text", run: () => void copyText(words).then(() => toast("Copied."), failure => toast(errorMessage(failure), { problem: true })) } : undefined });
      names.current.delete(asked!);
      return navigate(homeOf(companyId), { replace: true });
    }
    const here = window.location.pathname + window.location.search;
    if (several && !inAddress) navigate(`${here}${window.location.search ? "&" : "?"}company=${encodeURIComponent(companyId)}`, { replace: true });
    else if (window.history.state?.company !== companyId) window.history.replaceState({ ...window.history.state, company: companyId }, "", here + window.location.hash);
  }, [address, companyId, several, searching, lost, missing]);

  // Words that are still on their way are saved first. When that fails, the person decides.
  async function leave(go: () => void) {
    if (leaving.current) return;
    leaving.current = true;
    const saved = await Promise.race([saveAllPages(), new Promise<boolean>(done => window.setTimeout(() => done(!hasUnsavedPages()), 5000))]);
    leaving.current = false;
    if (saved && !draft()) go();
    else setAsking({ go, words: saved ? "You started a comment and have not sent it. It is lost when you switch." : `The last words you typed are not saved yet. This window keeps them and saves them as soon as it can, so leave it open.${draft() ? " A comment you have not sent is lost." : ""}` });
  }
  const open = (id: string, welcome?: string) => void leave(() => { clearToasts(); navigate(homeOf(id)); if (welcome) toast(`“${welcome}” is ready.`); });

  if (searching) return <AppLoader mark={<RoundMark/>} label={`Opening ${productName}`}/>;
  return <>
    <PagesWorkspace key={companyId} identity={identity} company={company} several={several} missing={missing} address={lost ? homeOf(companyId) : address} navigate={navigate} refresh={refresh} logout={logout}
      menu={(several || identity.canCreateWorkspace) && (({ rail, close }) => <WorkspaceMenu rail={rail} companies={companies} companyId={companyId} canCreate={identity.canCreateWorkspace} onOpen={check} onSwitch={open} onCreate={() => { close(); window.setTimeout(() => setCreating(true)); }}/>)}/>
    {creating && <NewWorkspaceDialog close={() => setCreating(false)} onRefused={check} onCreated={async (id, name) => { await refresh(); setCreating(false); open(id, name); }}/>}
    <AlertDialog open={asking !== null} onOpenChange={value => { if (!value) setAsking(null); }}><AlertDialogContent data-motion="dialog">
      <AlertDialogHeader><AlertDialogTitle>Switch workspace now?</AlertDialogTitle><AlertDialogDescription>{asking?.words}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>Stay</AlertDialogCancel><Button onClick={() => { asking?.go(); setAsking(null); }}>Switch anyway</Button></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </>;
}
