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
import type { SpaceRef } from "./PageTree";
import { moveNeedsReview } from "./sharingModel";

const spaceOptions = (spaces: SpaceRef[]) => spaces.map(space => ({ value: space.id ?? "company", label: space.name }));
/** A page with the pages above it, so two pages of the same name can be told apart. */
export function pageOptions(pages: TreePage[], all: TreePage[], spaces: SpaceRef[]) {
  const byId = new Map(all.map(page => [page.id, page]));
  return pages.map(page => {
    const above: string[] = [];
    for (let next = page.parentId ? byId.get(page.parentId) : undefined; next && above.length < 6; next = next.parentId ? byId.get(next.parentId) : undefined) above.unshift(pageTitle(next.title));
    return { value: page.id, label: pageTitle(page.title), note: [spaces.find(space => space.id === page.spaceId)?.name, ...above].filter(Boolean).join(" / ") };
  });
}

export function MoveDialog({ api, page, pages, spaces, blocked, close, onMoved }: { api: PagesApi; page: TreePage; pages: TreePage[]; spaces: SpaceRef[]; blocked: Set<string>; close: () => void; onMoved: (parentId: string | null) => Promise<void> }) {
  const [space, setSpace] = useState(page.spaceId ?? "company"), [parent, setParent] = useState(page.parentId ?? "top"), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [preview, setPreview] = useState<{ changed: boolean; token: string } | null>(null), [agreed, setAgreed] = useState(false);
  useEffect(() => { setPreview(null); setAgreed(false); setError(""); }, [space, parent]);
  const parents = pages.filter(item => (item.spaceId ?? "company") === space && item.role === "editor" && !blocked.has(item.id));
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const target = { parentId: parent === "top" ? null : parent, spaceId: space === "company" ? null : space };
      const impact = await api.moveImpact(page.id, target);
      if (moveNeedsReview(impact, preview, agreed)) { setPreview(impact); setAgreed(false); setBusy(false); return; }
      await api.move(page.id, { ...target, accessAcknowledgement: impact.token });
      await onMoved(target.parentId); close();
    } catch (failure) { setError(errorMessage(failure)); setPreview(null); setAgreed(false); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent data-motion="dialog">
    <DialogHeader><DialogTitle>Move “{pageTitle(page.title)}”</DialogTitle><DialogDescription>Its subpages move with it.</DialogDescription></DialogHeader>
    <form className="grid gap-4" onSubmit={submit}>
      <div className="grid gap-2"><Label htmlFor="move-space">Space</Label><SearchSelect id="move-space" label="Space" noun="spaces" className="w-full" value={space} disabled={busy} options={spaceOptions(spaces)} onChange={value => { setSpace(value); setParent("top"); }}/></div>
      <div className="grid gap-2"><Label htmlFor="move-parent">Place under</Label><SearchSelect id="move-parent" label="Place under" noun="pages" className="w-full" value={parent} disabled={busy} options={[{ value: "top", label: "Top of the space" }, ...pageOptions(parents, pages, spaces)]} onChange={setParent}/></div>
      {preview?.changed && <label className="flex items-start gap-3 text-sm"><Checkbox className="mt-0.5" checked={agreed} disabled={busy} onCheckedChange={value => setAgreed(value === true)}/><span>Other people will be able to open this page there, or some lose access. That is what I want.</span></label>}
      {error && <Problem>{error}</Problem>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" disabled={busy || (preview?.changed && !agreed)} aria-busy={busy}><PendingLabel busy={busy} label="Move" pending="Moving…"/></Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}

export function ImportDialog({ api, spaces, close, onImported }: { api: PagesApi; spaces: SpaceRef[]; close: () => void; onImported: (count: number) => Promise<void> }) {
  const [space, setSpace] = useState("company"), [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState(""), input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.setAttribute("webkitdirectory", ""); }, []);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const result = await api.importMarkdown(space === "company" ? null : space, await Promise.all(files.map(async file => ({ path: file.webkitRelativePath || file.name, content: await file.text() }))));
      await onImported(result.imported); close();
    } catch (failure) { setError(errorMessage(failure)); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent data-motion="dialog">
    <DialogHeader><DialogTitle>Import Markdown</DialogTitle><DialogDescription>Choose a folder with .md files. Each file becomes a page, and folders become the pages above them.</DialogDescription></DialogHeader>
    <form className="grid gap-4" onSubmit={submit}>
      <div className="grid gap-2"><Label htmlFor="import-space">Import into</Label><SearchSelect id="import-space" label="Import into" noun="spaces" className="w-full" value={space} disabled={busy} options={spaceOptions(spaces)} onChange={setSpace}/></div>
      <div className="grid gap-2"><Label htmlFor="import-files">Folder</Label>
        <input ref={input} id="import-files" type="file" multiple accept=".md,text/markdown" className="sr-only" tabIndex={-1} disabled={busy} onChange={event => { const found = Array.from(event.target.files ?? []).filter(file => file.name.toLowerCase().endsWith(".md")); setFiles(found); setError(found.length ? "" : "There are no .md files in this folder."); }}/>
        <div className="flex flex-wrap items-center gap-3"><Button type="button" variant="outline" disabled={busy} onClick={() => input.current?.click()}><FolderUp aria-hidden="true"/>Choose folder</Button><span className="text-sm text-muted-foreground" role="status">{files.length ? `${files.length} Markdown ${files.length === 1 ? "file" : "files"}` : "No folder chosen"}</span></div></div>
      {error && <Problem>{error}</Problem>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" disabled={busy || !files.length} aria-busy={busy}><PendingLabel busy={busy} label="Import" pending="Importing…"/></Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
