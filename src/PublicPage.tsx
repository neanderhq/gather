import { useState } from "react";
import { Copy, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog, Problem, Status } from "./controls";
import type { PagesApi, PublicPage } from "./pagesApi";
import { copyText, dayTime, errorMessage, LoadingRows } from "./shell";
import { toast } from "./toast";

/** One place for the public side of a page: open it to everyone, bring it up to date, share its link, end it. */
export function PublicPageDialog({ api, pageId, title, state, prepare, canUpdate, changed, close }: {
  api: PagesApi; pageId: string; title: string; state: PublicPage | null; /** Saves what is still being typed; false when that failed. */ prepare: () => Promise<boolean>; canUpdate: boolean; changed: () => Promise<void>; close: () => void;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [asking, setAsking] = useState<"end" | "link" | null>(null);
  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true); setError("");
    try { if (!await prepare()) throw new Error("Your last changes are not saved yet. Save them first."); await work(); await changed(); toast(done); }
    catch (failure) { setError(errorMessage(failure)); } finally { setBusy(false); }
  }
  async function copy(url: string) { try { await copyText(url); toast("Public link copied."); } catch (failure) { setError(errorMessage(failure)); } }
  if (asking === "end") return <ConfirmDialog destructive title="Stop showing this page to everyone?" action="Stop sharing" close={() => setAsking(null)} run={async () => { await api.revokeSnapshot(pageId); await changed(); toast("The page is not public any more."); }}>The public link stops working at once, also for people who have it already.</ConfirmDialog>;
  if (asking === "link") return <ConfirmDialog title="Make a new link?" action="Make a new link" close={() => setAsking(null)} run={async () => { await api.publishSnapshot(pageId, true); await changed(); toast("The public page has a new link."); }}>The old link stops working. The public page then shows the page as it is now.</ConfirmDialog>;
  const open = state?.published ? state : null;
  return <Dialog open onOpenChange={next => { if (!next && !busy) close(); }}><DialogContent data-motion="dialog">
    <DialogHeader><DialogTitle>Public page</DialogTitle><DialogDescription>{open ? `Everyone with the link can read “${title}” without signing in. They don’t see comments, names or other pages.` : `Everyone with the link will be able to read “${title}” without signing in. They won’t see comments, names or other pages.`}</DialogDescription></DialogHeader>
    {!state ? <LoadingRows rows={2} label="Loading the public page"/> : open && <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm"><Status tone={open.current ? "success" : "warning"}>{open.current ? "Up to date" : "Older version"}</Status><span className="text-muted-foreground">Shows the page from {dayTime(open.publishedAt)}</span></div>
      {!open.current && <p className="text-sm">The page changed since then. The public page stays as it is until you update it.</p>}
      {open.url ? <div className="grid gap-2"><Label htmlFor="public-link">Link</Label><div className="flex gap-2"><Input id="public-link" readOnly value={open.url} onFocus={event => event.currentTarget.select()}/><Button type="button" variant="outline" onClick={() => void copy(open.url!)}><Copy aria-hidden="true"/>Copy</Button><Button variant="outline" size="icon" asChild><a href={open.url} target="_blank" rel="noreferrer" aria-label="Open the public page"><ExternalLink aria-hidden="true"/></a></Button></div></div>
        : <p className="text-sm text-muted-foreground">The link still works for people who have it, but it was made before links were kept, so it can’t be shown here. Make a new one to share the page again.</p>}
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy || !canUpdate} onClick={() => setAsking("link")}>Make a new link</Button><Button type="button" variant="ghost" disabled={busy} className="text-destructive" onClick={() => setAsking("end")}>Stop sharing</Button></div>
    </div>}
    {error && <Problem>{error}</Problem>}
    <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Close</Button>
      {state && !open && <Button disabled={busy || !canUpdate} onClick={() => void run(() => api.publishSnapshot(pageId), "The page is public. Copy its link to share it.")}>{busy ? "One moment…" : "Make page public"}</Button>}
      {open && !open.current && <Button disabled={busy || !canUpdate} onClick={() => void run(() => api.updateSnapshot(pageId), "The public page is up to date.")}>{busy ? "One moment…" : "Update public page"}</Button>}
    </DialogFooter>
  </DialogContent></Dialog>;
}
