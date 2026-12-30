import { useEffect, useRef, useState, type FormEvent } from "react";
import { FolderUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { PendingLabel } from "./house/motion";
import { Problem, SearchSelect } from "./controls";
import { errorMessage, pageTitle } from "./shell";
import type { PagesApi, TreePage } from "./pagesApi";
import { PageIcon } from "./page-icon";
import { moveNeedsReview } from "./sharingModel";

const atTop = { value: "top", label: "Top of the workspace" };
/** The names of the pages above a page, from the top down, as far as this person can open them. */
export function pathOf(id: string, byId: Map<string, TreePage>) {
  const above: string[] = [];
  for (let next = byId.get(byId.get(id)?.parentId ?? ""); next && above.length < 20; next = byId.get(next.parentId ?? "")) above.unshift(pageTitle(next.title));
  return above.join(" / ");
}
/** Pages with the pages above them, so two pages of the same name can be told apart. */
export function pageOptions(pages: TreePage[], all: TreePage[]) {
  const byId = new Map(all.map(page => [page.id, page]));
  // In the order of the side panel: every page right below the one it belongs to.
  const place = new Map<string, number>(), walk = (parentId: string | null) => { for (const page of all) if (page.parentId === parentId && !place.has(page.id)) { place.set(page.id, place.size); walk(page.id); } };
  walk(null);
  return [...pages].sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0)).map(page => ({ value: page.id, label: pageTitle(page.title), note: pathOf(page.id, byId) || undefined, picture: <span data-option-icon=""><PageIcon icon={page.icon}/></span> }));
}

export function MoveDialog({ api, page, pages, anywhere, blocked, close, onMoved }: { api: PagesApi; page: TreePage; pages: TreePage[]; /** Viewers write only below pages somebody opened for them. */ anywhere: boolean; blocked: Set<string>; close: () => void; onMoved: (parentId: string | null) => Promise<void> }) {
  const [parent, setParent] = useState(page.parentId ?? (page.outside || !anywhere ? "" : "top")), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [preview, setPreview] = useState<{ changed: boolean; token: string } | null>(null), [agreed, setAgreed] = useState(false);
  useEffect(() => { setPreview(null); setAgreed(false); setError(""); }, [parent]);
  const parents = pages.filter(item => item.role === "editor" && !blocked.has(item.id));
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const target = { parentId: parent === "top" ? null : parent };
      const impact = await api.moveImpact(page.id, target);
      if (moveNeedsReview(impact, preview, agreed)) { setPreview(impact); setAgreed(false); setBusy(false); return; }
      await api.move(page.id, { ...target, accessAcknowledgement: impact.token });
      await onMoved(target.parentId); close();
    } catch (failure) { setError(errorMessage(failure)); setPreview(null); setAgreed(false); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent data-motion="dialog">
    <DialogHeader><DialogTitle>Move “{pageTitle(page.title)}”</DialogTitle><DialogDescription>Its subpages move with it.</DialogDescription></DialogHeader>
    <form className="grid gap-4" onSubmit={submit}>
      <div className="grid gap-2"><Label htmlFor="move-parent">Place under</Label><SearchSelect id="move-parent" label="Place under" noun="pages" className="w-full" value={parent} disabled={busy} options={[...anywhere ? [atTop] : [], ...pageOptions(parents, pages)]} onChange={setParent}/></div>
      {preview?.changed && <label className="flex items-start gap-3 text-sm"><Checkbox className="mt-0.5" checked={agreed} disabled={busy} onCheckedChange={value => setAgreed(value === true)}/><span>Other people will be able to open this page there, or some lose access. That is what I want.</span></label>}
      {error && <Problem>{error}</Problem>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" disabled={busy || !parent || (preview?.changed && !agreed)} aria-busy={busy}><PendingLabel busy={busy} label="Move" pending="Moving…"/></Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}

export function ImportDialog({ api, pages, close, onImported }: { api: PagesApi; pages: TreePage[]; close: () => void; onImported: (count: number) => Promise<void> }) {
  const [parent, setParent] = useState("top"), [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState(""), input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.setAttribute("webkitdirectory", ""); }, []);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const result = await api.importMarkdown(parent === "top" ? null : parent, await Promise.all(files.map(async file => ({ path: file.webkitRelativePath || file.name, content: await file.text() }))));
      await onImported(result.imported); close();
    } catch (failure) { setError(errorMessage(failure)); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent data-motion="dialog">
    <DialogHeader><DialogTitle>Import Markdown</DialogTitle><DialogDescription>Choose a folder with .md files. Each file becomes a page, and folders become the pages above them.</DialogDescription></DialogHeader>
    <form className="grid gap-4" onSubmit={submit}>
      <div className="grid gap-2"><Label htmlFor="import-parent">Place under</Label><SearchSelect id="import-parent" label="Place under" noun="pages" className="w-full" value={parent} disabled={busy} options={[atTop, ...pageOptions(pages.filter(page => page.role === "editor"), pages)]} onChange={setParent}/></div>
      <div className="grid gap-2"><Label htmlFor="import-files">Folder</Label>
        <input ref={input} id="import-files" type="file" multiple accept=".md,text/markdown" className="sr-only" tabIndex={-1} disabled={busy} onChange={event => { const found = Array.from(event.target.files ?? []).filter(file => file.name.toLowerCase().endsWith(".md")); setFiles(found); setError(found.length ? "" : "There are no .md files in this folder."); }}/>
        <div className="flex flex-wrap items-center gap-3"><Button type="button" variant="outline" disabled={busy} onClick={() => input.current?.click()}><FolderUp aria-hidden="true"/>Choose folder</Button><span className="text-sm text-muted-foreground" role="status">{files.length ? `${files.length} Markdown ${files.length === 1 ? "file" : "files"}` : "No folder chosen"}</span></div></div>
      {error && <Problem>{error}</Problem>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" disabled={busy || !files.length} aria-busy={busy}><PendingLabel busy={busy} label="Import" pending="Importing…"/></Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
