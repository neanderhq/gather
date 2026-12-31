import { useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { tagsChanged, type CollabApi, type LinkedPage } from "./collabApi";
import { Problem } from "./controls";
import { Link, pagePath } from "./nav";
import { PageIcon } from "./page-icon";
import { addPageTag } from "./pageToolsModel";
import { errorMessage, pageTitle } from "./shell";

/** Pages that link to this one. Nothing is shown while there are none. */
export function PageBacklinks({ api, pageId }: { api: CollabApi; pageId: string }) {
  const [pages, setPages] = useState<LinkedPage[]>([]);
  useEffect(() => {
    let active = true;
    setPages([]);
    api.backlinks(pageId).then(result => { if (active) setPages(result.pages); }).catch(() => undefined);
    return () => { active = false; };
  }, [api, pageId]);
  if (!pages.length) return null;
  return <section className="pw-page-tools pw-backlinks" aria-label="Pages that link here"><h2>Pages that link here</h2>
    <ul data-page-rows="">{pages.map(page => <li key={page.id}><Link to={pagePath(page.id)}><PageIcon icon={page.icon}/><span>{pageTitle(page.title)}</span></Link></li>)}</ul>
  </section>;
}

/** Tags are saved as they are added and taken off. */
export function PageTags({ api, pageId, editable }: { api: CollabApi; pageId: string; editable: boolean }) {
  const [tags, setTags] = useState<string[] | null>(null), [draft, setDraft] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [attempt, setAttempt] = useState(0), generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setTags(null); setError(""); setDraft(""); setBusy(false);
    api.pageTags(pageId).then(result => { if (generation.current === current) setTags(result.tags); }).catch(failure => { if (generation.current === current) setError(errorMessage(failure)); });
    return () => { generation.current++; };
  }, [api, pageId, attempt]);
  async function save(next: string[]) {
    const current = generation.current;
    setBusy(true); setError("");
    try { const result = await api.updateTags(pageId, next); if (generation.current === current) { setTags(result.tags); setDraft(""); window.dispatchEvent(new Event(tagsChanged)); } }
    catch (failure) { if (generation.current === current) setError(errorMessage(failure)); }
    finally { if (generation.current === current) setBusy(false); }
  }
  function add(event: FormEvent) {
    event.preventDefault();
    if (!tags || !draft.trim() || busy) return;
    try { void save(addPageTag(tags, draft)); } catch (failure) { setError(errorMessage(failure)); }
  }
  return <section className="grid gap-2" aria-label="Page tags"><Label htmlFor={editable ? "pw-tag-input" : undefined}>Tags</Label>
    {error && <Problem retry={tags ? undefined : () => setAttempt(value => value + 1)}>{error}</Problem>}
    {tags && <>
      {tags.length > 0 ? <ul className="pw-tag-list">{tags.map(tag => <li key={tag}><span>{tag}</span>{editable && <button type="button" data-hint="Remove tag" aria-label={`Remove tag ${tag}`} disabled={busy} onClick={() => void save(tags.filter(value => value !== tag))}><X aria-hidden="true"/></button>}</li>)}</ul> : !editable && <p className="text-sm text-muted-foreground">No tags</p>}
      {editable && tags.length < 20 && <form className="flex gap-2" onSubmit={add}><Input id="pw-tag-input" value={draft} maxLength={40} autoComplete="off" placeholder="Add a tag" onChange={event => { setDraft(event.target.value); setError(""); }}/><Button type="submit" variant="outline" disabled={busy || !draft.trim()}>Add</Button></form>}
    </>}
  </section>;
}
