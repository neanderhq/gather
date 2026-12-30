import { useEffect, useState } from "react";
import { Button } from "./components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { Label } from "./components/ui/label";
import { Problem, SearchSelect } from "./controls";
import { pageOptions } from "./PageDialogs";
import type { PagesApi, PageTemplate, TreePage } from "./pagesApi";
import type { SpaceRef } from "./PageTree";
import { errorMessage, LoadingRows } from "./shell";

export function TemplateChooser({ api, pages, spaces, anywhere, onCreated, onClose }: { api: PagesApi; pages: TreePage[]; spaces: SpaceRef[]; /** Viewers write only below pages somebody opened for them. */ anywhere: boolean; onCreated: (id: string) => void; onClose: () => void }) {
  const [templates, setTemplates] = useState<PageTemplate[] | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [attempt, setAttempt] = useState(0);
  const below = pageOptions(pages.filter(page => page.role === "editor"), pages, spaces).map(option => ({ ...option, value: `page:${option.value}` }));
  const places = [...(anywhere ? spaces.map(space => ({ value: `space:${space.id ?? "company"}`, label: space.name, note: "Top of the space" })) : []), ...below];
  const [place, setPlace] = useState(places[0]?.value ?? "");
  useEffect(() => {
    let active = true;
    setTemplates(null); setError("");
    api.templates().then(result => { if (active) setTemplates(result.templates); }).catch(failure => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [api, attempt]);
  async function create(templateId: string) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await api.create({ templateId, ...(place.startsWith("page:") ? { parentId: place.slice(5) } : { spaceId: place === "space:company" ? null : place.slice(6) }) });
      onCreated(result.id);
    } catch (failure) { setError(errorMessage(failure)); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}><DialogContent data-motion="dialog">
    <DialogHeader><DialogTitle>New page from a template</DialogTitle><DialogDescription>The people who can open the place you choose can open the new page.</DialogDescription></DialogHeader>
    <div className="grid gap-2"><Label htmlFor="template-place">Place under</Label><SearchSelect id="template-place" label="Place under" noun="places" className="w-full" value={place} disabled={busy} options={places} onChange={setPlace}/></div>
    {error && <Problem retry={templates ? undefined : () => setAttempt(value => value + 1)}>{error}</Problem>}
    {!templates ? !error && <LoadingRows rows={4} label="Loading templates"/> : <ul data-template-list="">{templates.map(template => <li key={template.id}><div><strong>{template.name}</strong><p>{template.description}</p></div><Button variant="outline" size="sm" disabled={busy || !place} aria-label={`Use ${template.name}`} onClick={() => void create(template.id)}>Use</Button></li>)}</ul>}
    <DialogFooter><Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button></DialogFooter>
  </DialogContent></Dialog>;
}
