import { Component, lazy, useCallback, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { Activity, Check, CircleCheck, CloudOff, Copy, Ellipsis, Eye, FileQuestion, Globe, History, LoaderCircle, MessageSquare, RotateCcw, Smile, Star, TriangleAlert, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "./api";
import { ConflictError, type Block, type PageDetail, type PagesApi, type PublicPage } from "./pagesApi";
import { commentsChanged, insertMentionToken, mentionPopoverPlacement, mentionQueryAt, type ActivityRow, type CollabApi, type MentionMember, type RevisionRow, type Thread } from "./collabApi";
import type { Member } from "./api";
import { canReviewPage, type TreeAction } from "./pageActions";
import { ConfirmDialog, MoreMenu, Problem, SearchSelect, Status } from "./controls";
import { InitialsAvatar } from "./house/initials-avatar";
import { PageLoader, PanelEnter } from "./house/motion";
import { IconPicker } from "./IconPicker";
import { makeRoom } from "./NotificationsDrawer";
import { PageIcon } from "./page-icon";
import { PublicPageDialog } from "./PublicPage";
import { day, dayTime, EmptyState, LoadingRows, pageTitle, RoundMark, tapIcon } from "./shell";
import { PageBacklinks, PageTags } from "./PageTools";
import { printPage } from "./printPage";
import { keepSaver, openSaver, PageSaver, waitingSaver } from "./pageSaver";
import { toast } from "./toast";
import "./print.css";

// BlockNote is large, so the editor loads on demand the first time a page opens.
const loadEditor = () => import("./PageEditor"), PageEditor = lazy(loadEditor);
const message = (error: unknown) => error instanceof Error ? error.message
  : error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message
  : "The page could not be opened. Please try again.";
type Crumb = { id: string; title: string; icon: string | null };
type Loaded = { state: "loading" } | { state: "missing" } | { state: "error"; message: string } | { state: "ready"; page: PageDetail; breadcrumbs: Crumb[] };
export type PageEvents = { onOpen: (id: string) => void; onShare: (id: string, name: string, at?: HTMLElement | null) => void; onAction: (kind: TreeAction, id: string) => void; onUnsaved: (unsaved: boolean) => void; onTitle: (id: string, title: string) => void; onIcon: (id: string, icon: string | null) => void; onCrumbs: (crumbs: Crumb[]) => void; onChanged: () => void };

function EditorFallback() {
  return <LoadingRows rows={4} label="Opening the page"/>;
}

function MentionTextarea({ id, api, pageId, value, onChange, label, placeholder, autoFocus = false, rows }: { id?: string; api: CollabApi; pageId: string; value: string; onChange: (value: string) => void; label?: string; placeholder: string; autoFocus?: boolean; rows: number }) {
  useEffect(() => { if (autoFocus && input.current) { input.current.focus(); input.current.setSelectionRange(value.length, value.length); } }, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const optionsId = useId();
  const [query, setQuery] = useState<string | null>(null), [members, setMembers] = useState<MentionMember[]>([]), [active, setActive] = useState(0);
  const [placement, setPlacement] = useState<ReturnType<typeof mentionPopoverPlacement> | null>(null);
  useEffect(() => {
    if (!query) { setMembers([]); return; }
    let current = true;
    const timer = window.setTimeout(() => {
      void api.mentionMembers(pageId, query).then(result => { if (current) { setMembers(result.members); setActive(0); } }).catch(() => { if (current) setMembers([]); });
    }, 100);
    return () => { current = false; window.clearTimeout(timer); };
  }, [api, pageId, query]);
  useLayoutEffect(() => {
    if (!members.length) { setPlacement(null); return; }
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const element = input.current;
        if (!element) return;
        const visual = window.visualViewport;
        const rect = element.getBoundingClientRect();
        const place = mentionPopoverPlacement(rect, {
          width: visual?.width ?? window.innerWidth,
          height: visual?.height ?? window.innerHeight,
          offsetLeft: visual?.offsetLeft ?? 0,
          offsetTop: visual?.offsetTop ?? 0,
          layoutWidth: window.innerWidth,
          layoutHeight: window.innerHeight,
        });
        // Inside a drawer the list is placed from the edge of the drawer, not of the window.
        const drawer = element.closest('[role="dialog"]')?.getBoundingClientRect();
        if (drawer) { place.left -= drawer.left; if (place.side === "below") place.top! -= drawer.top; else place.bottom! -= window.innerHeight - drawer.bottom; }
        setPlacement(place);
      });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, [members.length]);
  function choose(member: MentionMember) {
    const element = input.current;
    if (!element) return;
    const inserted = insertMentionToken(value, element.selectionStart, member.email);
    onChange(inserted.value); setQuery(null);
    requestAnimationFrame(() => { element.focus(); element.setSelectionRange(inserted.caret, inserted.caret); });
  }
  return <div className="pw-mention-field">
    <textarea ref={input} id={id} data-slot="textarea" aria-label={label} aria-autocomplete="list" aria-controls={members.length ? optionsId : undefined} aria-activedescendant={members.length ? `${optionsId}-${active}` : undefined} value={value} onChange={event => {
      onChange(event.target.value);
      const match = mentionQueryAt(event.target.value, event.target.selectionStart);
      setQuery(match && match.query ? match.query : null);
    }} onKeyDown={event => {
      if (!members.length) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setActive(index => (index + (event.key === "ArrowDown" ? 1 : members.length - 1)) % members.length); }
      else if (event.key === "Enter" && members[active]) { event.preventDefault(); choose(members[active]); }
      else if (event.key === "Escape") { event.preventDefault(); setMembers([]); setQuery(null); }
    }} placeholder={placeholder} rows={rows}/>
    {members.length > 0 && placement && createPortal(<div className="pw-mention-options" id={optionsId} role="listbox" aria-label="Mention a workspace member" style={{ position: "fixed", zIndex: 10000, left: placement.left, width: placement.width, maxHeight: placement.maxHeight, overflowY: "auto", ...(placement.side === "below" ? { top: placement.top } : { bottom: placement.bottom }) }}>
      {members.map((member, index) => <button type="button" id={`${optionsId}-${index}`} role="option" aria-selected={index === active} key={member.userId} onMouseDown={event => event.preventDefault()} onClick={() => choose(member)}><strong>{member.name}</strong><span>{member.email}</span></button>)}
    </div>, input.current?.closest<HTMLElement>('[role="dialog"]') ?? document.body)}
  </div>;
}

class PageEditorBoundary extends Component<{ children: ReactNode; onRetry: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <Problem retry={this.props.onRetry}>The text could not be opened. Your saved page is unchanged.</Problem>;
    return this.props.children;
  }
}

export function PageView({ api, collab, members, userId, isAdmin, guest = false, pageId, icon, slot, events }: { guest?: boolean; api: PagesApi; collab: CollabApi; members: Member[]; userId: string; isAdmin: boolean; pageId: string; /** As the side panel shows it, so a change by somebody else appears here too. */ icon?: string | null; /** Where the actions of the open page go, in the header of the frame. */ slot: HTMLElement | null; events: PageEvents }) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" }), [attempt, setAttempt] = useState(0);
  const threadId = new URLSearchParams(window.location.search).get("thread");
  // Both at once: the page and what shows it. A failure is shown where the editor stands.
  useEffect(() => { loadEditor().catch(() => {}); }, []);
  useEffect(() => {
    let active = true;
    setLoaded({ state: "loading" }); events.onCrumbs([]);
    // Words typed here before that are still on their way go first, so the page opens with them.
    (openSaver(`${api.companyId}:${pageId}`)?.save() ?? Promise.resolve()).then(() => api.page(pageId)).then(value => { if (active) { setLoaded({ state: "ready", ...value }); events.onCrumbs([...value.breadcrumbs, { id: value.page.id, title: value.page.title, icon: value.page.icon }]); events.onChanged(); } })
      .catch(failure => { if (active) setLoaded(failure instanceof ApiError && failure.status === 404 ? { state: "missing" } : { state: "error", message: message(failure) }); });
    return () => { active = false; };
  }, [api, pageId, attempt]);
  if (loaded.state === "ready") return <PageDocument key={loaded.page.id} api={api} collab={collab} members={members} userId={userId} isAdmin={isAdmin} guest={guest} initialThreadId={threadId} page={loaded.page} icon={icon === undefined ? loaded.page.icon : icon} slot={slot} events={events}/>;
  if (loaded.state === "loading") return <div className="pw-page"><PageLoader mark={<RoundMark/>} label="Opening the page"/></div>;
  if (loaded.state === "missing") return <EmptyState icon={<FileQuestion/>} title="Page not found or you don’t have access" action={<Button variant="outline" onClick={() => events.onOpen("")}>Go to Home</Button>}>It may be in the archive, or nobody has shared it with you yet. Ask the person who shared it if you need it.</EmptyState>;
  return <Problem retry={() => setAttempt(value => value + 1)}>{loaded.message}</Problem>;
}

// One open page. Edits autosave about a second after typing stops, always against the revision they started from.
// A 409 stops autosaving and the editor becomes read-only until the person chooses a version in the conflict panel.
function PageDocument({ api, collab, members, userId, isAdmin, guest, initialThreadId, page, icon, slot, events }: { guest: boolean; api: PagesApi; collab: CollabApi; members: Member[]; userId: string; isAdmin: boolean; initialThreadId: string | null; page: PageDetail; icon: string | null; slot: HTMLElement | null; events: PageEvents }) {
  const canEdit = page.role === "editor";
  const canManageSnapshot = !guest && (isAdmin || page.ownerId === userId);
  const saverKey = `${api.companyId}:${page.id}`;
  const [saver] = useState(() => waitingSaver(saverKey) ?? new PageSaver(api, page));
  const [conflictBusy, setConflictBusy] = useState(false), [conflictNote, setConflictNote] = useState<{ text: string; copyId?: string } | null>(null);
  const [editorContent, setEditorContent] = useState(saver.content), [editorKey, setEditorKey] = useState(0);
  const titleInput = useRef<HTMLInputElement>(null);
  const [early, setEarly] = useState<string | null>(null), earlyField = useRef<HTMLTextAreaElement>(null), beforeEarly = useRef<Block[]>([]);
  const [publicPage, setPublicPage] = useState<PublicPage | null>(null), [publicOpen, setPublicOpen] = useState(false);
  const [favorite, setFavorite] = useState(page.favorite), [pageError, setPageError] = useState(""), [panel, setPanel] = useState<PanelKind | null>(initialThreadId ? "comments" : null), [openComments, setOpenComments] = useState(0);
  // A second link to a comment on the page that is already open.
  useEffect(() => { if (initialThreadId) setPanel("comments"); }, [initialThreadId]);
  const fromPanel = useRef<PanelKind | null>(null), focusPanel = useRef(false);
  const show = (kind: PanelKind) => { if (panel === kind) return closePanel(); focusPanel.current = true; setPanel(kind); };
  function closePanel() {
    fromPanel.current = panel; setPanel(null);
    const address = new URL(window.location.href);
    if (address.searchParams.has("thread")) { address.searchParams.delete("thread"); history.replaceState(history.state, "", address); }
  }
  const putAway = useRef(() => {}); putAway.current = () => { if (panel) { closePanel(); fromPanel.current = null; } };
  useEffect(() => { const make = () => putAway.current(); window.addEventListener(makeRoom, make); return () => window.removeEventListener(makeRoom, make); }, []);
  // The keyboard goes back to the button the panel came from, or to the menu it was chosen in.
  useEffect(() => {
    if (panel || !fromPanel.current) return;
    const own = slot?.querySelector<HTMLElement>(`[data-panel-button="${fromPanel.current}"]`);
    fromPanel.current = null;
    (own?.offsetParent ? own : slot?.querySelector<HTMLElement>("[data-page-menu]"))?.focus();
  }, [panel, slot]);
  const printRoot = useRef<HTMLDivElement>(null), printPreparation = useRef<AbortController | null>(null);
  const [printing, setPrinting] = useState(false);
  useEffect(() => () => { printPreparation.current?.abort(); }, [api]);
  const loadPublic = useCallback(async () => { setPublicPage(await api.publicSnapshotStatus(page.id)); }, [api, page.id]);
  useEffect(() => { if (canManageSnapshot) void loadPublic().catch(() => undefined); }, [canManageSnapshot, loadPublic]);
  async function openPublic() {
    await saver.save(); setPublicOpen(true);
    try { await loadPublic(); } catch (failure) { setPublicOpen(false); toast(message(failure), { problem: true }); }
  }

  const { state: saveState, error: saveError, retrying, title, savedTitle, conflict } = useSyncExternalStore(saver.subscribe, saver.getSnapshot);
  useEffect(() => { saver.onTitle = next => events.onTitle(page.id, next); saver.onSaved = () => window.dispatchEvent(new Event(commentsChanged)); }, [saver, events, page.id]);
  // Leaving the page (or switching to another one) saves what is waiting instead of dropping it.
  useEffect(() => keepSaver(saverKey, saver), [saverKey, saver]);
  useEffect(() => { events.onUnsaved(canEdit && saveState !== "saved"); }, [canEdit, saveState, events]);
  useEffect(() => () => events.onUnsaved(false), [events]);
  useEffect(() => { if (canEdit && !page.title && !page.content.length && !saver.getSnapshot().title) titleInput.current?.focus(); }, []);
  function changed(document: Block[]) { if (canEdit) saver.editText(document); }
  async function prepareComment() {
    await saver.save();
    if (saver.unsaved) throw new Error("Save or resolve the page conflict before commenting on this text.");
  }
  const shareButton = useRef<HTMLButtonElement>(null);
  async function share() {
    await saver.save();
    if (!canEdit || !saver.unsaved) events.onShare(page.id, savedTitle || "Untitled", shareButton.current);
  }
  function startWriting() {
    const text = printRoot.current?.querySelector<HTMLElement>('.pw-editor[aria-label="Page content"] .bn-editor[contenteditable="true"]');
    if (text) return text.focus();
    if (conflict) return titleInput.current?.blur();
    // The editor is still loading: a plain field takes the words, saves them as well, and hands them over.
    beforeEarly.current = saver.content;
    flushSync(() => setEarly(value => value ?? "")); earlyField.current?.focus();
  }
  function takeEarly() {
    if (early === null) return null;
    const focused = document.activeElement === earlyField.current;
    setEarly(null);
    return { text: early, focused };
  }

  function keepTheirs() {
    if (!conflict) return;
    saver.replace(conflict.current.revision, conflict.current.content);
    setEditorContent(conflict.current.content); setEditorKey(key => key + 1); setConflictNote(null);
  }
  // Explicit overwrite: saves my version on top of the server's latest revision named in the conflict.
  async function overwrite() {
    setConflictBusy(true);
    try { await saver.overwrite(); setConflictNote(null); }
    catch (failure) { setConflictNote({ text: failure instanceof ConflictError ? "Someone saved again in the meantime. Compare the newest version below." : message(failure) }); }
    finally { setConflictBusy(false); }
  }
  async function copyMine() {
    if (!conflict) return;
    setConflictBusy(true);
    try {
      const created = await api.create({ title: `${savedTitle || "Untitled"} (my version)`.slice(0, 200), parentId: guest ? page.id : page.parentId, icon });
      await api.save(created.id, conflict.yours.content, 1);
      events.onChanged();
      setConflictNote({ text: `Your version was saved as a new page ${guest ? "inside" : "next to"} this one.`, copyId: created.id });
    } catch (failure) { setConflictNote({ text: message(failure) }); }
    finally { setConflictBusy(false); }
  }
  async function changeIcon(next: string | null) {
    const before = icon;
    events.onIcon(page.id, next);
    try { events.onIcon(page.id, (await api.setIcon(page.id, next)).icon); window.dispatchEvent(new Event(commentsChanged)); }
    catch (failure) { events.onIcon(page.id, before); toast(message(failure), { problem: true }); }
  }
  async function toggleFavorite() {
    try { await api.favorite(page.id, !favorite); setFavorite(!favorite); events.onChanged(); toast(favorite ? "Removed from your favorites." : "Added to your favorites in the side panel."); }
    catch (failure) { toast(message(failure), { problem: true }); }
  }
  async function exportPage() {
    try {
      const blob = await api.exportMarkdown(page.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${savedTitle || "Untitled"}.md`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (failure) { toast(message(failure), { problem: true }); }
  }
  async function exportPdf() {
    if (printPreparation.current) return;
    setPageError("");
    const root = printRoot.current;
    if (!root?.querySelector('.pw-editor[aria-label="Page content"] .bn-editor') || conflict) {
      setPageError("Wait for the page content to open and choose a version before you make a PDF.");
      return;
    }
    const controller = new AbortController();
    printPreparation.current = controller;
    setPrinting(true);
    try { await printPage(root, () => window.print(), { signal: controller.signal }); }
    catch (failure) { if (!controller.signal.aborted) setPageError(`The PDF could not be made. ${message(failure)}`); }
    finally { if (!controller.signal.aborted) setPrinting(false); printPreparation.current = null; }
  }
  async function uploadFile(file: File) {
    try { return (await api.upload(page.id, file)).url; }
    catch (failure) { toast(`“${file.name}” was not added. ${message(failure)}`, { problem: true }); throw failure; }
  }

  // A page nobody wrote in yet has nothing to lose; its first words are what counts.
  const status = !canEdit ? <><Eye size={14} aria-hidden="true"/>{page.role === "commenter" ? "You can comment" : "View only"}</>
    : saveState === "saved" ? <><Check size={14} aria-hidden="true"/>Saved</>
    : saveState === "error" ? <><CloudOff size={14} aria-hidden="true"/>Not saved</>
    : saveState === "conflict" ? <><TriangleAlert size={14} aria-hidden="true"/>Needs your choice</>
    : saveState === "pending" ? <>Not saved yet</>
    : <><LoaderCircle size={14} className="animate-spin" aria-hidden="true"/>Saving…</>;
  const starLabel = favorite ? "Remove from favorites" : "Add to favorites";
  const panelButton = (kind: "comments" | "details", icon: ReactNode, className = "") => <Button data-panel-button={kind} variant="ghost" size="icon" className={`${tapIcon} ${className}`} aria-expanded={panel === kind} data-hint={kind === "comments" && openComments ? `Comments (${openComments})` : panelNames[kind]} aria-label={kind === "comments" && openComments ? `Comments, ${openComments} open` : panelNames[kind]} onClick={() => show(kind)}>{icon}{kind === "comments" && !!openComments && <span data-open-comments="" aria-hidden="true">{openComments > 99 ? "99+" : openComments}</span>}</Button>;
  const actions = <>
    <span className={`pw-save pw-save-${canEdit ? saveState : "view"}`} role="status" aria-live="polite">{status}</span>
    {publicPage?.published && <button type="button" data-public-sign="" className={tapIcon} title="Everyone with the link can read this page" onClick={() => void openPublic()}><Globe aria-hidden="true"/><span>Public</span></button>}
    {panelButton("comments", <MessageSquare aria-hidden="true"/>)}
    {panelButton("details", <CircleCheck aria-hidden="true"/>, "max-md:hidden")}
    <Button variant="ghost" size="icon" className={`max-md:hidden ${tapIcon}`} aria-pressed={favorite} aria-label={starLabel} onClick={() => void toggleFavorite()}><Star fill={favorite ? "currentColor" : "none"} aria-hidden="true"/></Button>
    {!guest && <Button ref={shareButton} data-share="" variant="outline" className="max-md:hidden" disabled={!!conflict} onClick={() => void share()}>{canEdit ? "Share" : "Who can open it"}</Button>}
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" data-page-menu="" className={tapIcon} data-hint="More" aria-label="Page actions"><Ellipsis aria-hidden="true"/></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56" onCloseAutoFocus={event => { if (focusPanel.current) event.preventDefault(); }}>
        <DropdownMenuItem className="md:hidden" onSelect={() => show("details")}><CircleCheck aria-hidden="true"/>Review</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => show("history")}><History aria-hidden="true"/>History</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => show("activity")}><Activity aria-hidden="true"/>Activity</DropdownMenuItem>
        <DropdownMenuSeparator/>
        {!guest && <DropdownMenuItem className="md:hidden" disabled={!!conflict} onSelect={() => void share()}>{canEdit ? "Share" : "Who can open it"}</DropdownMenuItem>}
        {canManageSnapshot && (canEdit || publicPage?.published) && <DropdownMenuItem onSelect={() => void openPublic()}>Public page</DropdownMenuItem>}
        <DropdownMenuItem className="md:hidden" onSelect={() => void toggleFavorite()}>{starLabel}</DropdownMenuItem>
        <DropdownMenuSeparator/>
        <DropdownMenuItem onSelect={() => void exportPage()}>Markdown</DropdownMenuItem>
        <DropdownMenuItem disabled={printing} onSelect={() => void exportPdf()}>{printing ? "Preparing PDF…" : "PDF"}</DropdownMenuItem>
        {canEdit && <><DropdownMenuSeparator/>
          <DropdownMenuItem onSelect={() => events.onAction("subpage", page.id)}>Add a subpage</DropdownMenuItem>
          {!guest && <><DropdownMenuItem onSelect={() => events.onAction("duplicate", page.id)}>Duplicate</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => events.onAction("move", page.id)}>Move to…</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => events.onAction("archive", page.id)}>Archive</DropdownMenuItem></>}</>}
      </DropdownMenuContent>
    </DropdownMenu>
  </>;
  async function restoreRevision(result: { revision: number; content: Block[] }) {
    saver.replace(result.revision, result.content);
    setEditorContent(result.content); setEditorKey(value => value + 1);
  }
  return <>{slot && createPortal(actions, slot)}<div className={`pw-document-layout ${panel ? "pw-document-panel-open" : ""}`}><div className="pw-page" ref={printRoot}>
    <div className="pw-head">
    {canEdit ? <div className="pw-sign"><IconPicker icon={icon} userId={userId} onChoose={value => void changeIcon(value)}>{icon
        ? <button type="button" data-page-sign="" data-hint="Change icon" aria-label="Change icon"><PageIcon icon={icon}/></button>
        : <button type="button" data-add-icon=""><Smile aria-hidden="true"/>Add icon</button>}</IconPicker></div>
      : icon && <div className="pw-sign"><span data-page-sign=""><PageIcon icon={icon}/></span></div>}
    {canEdit
      ? <h1 className="pw-title"><input ref={titleInput} aria-label="Page title" placeholder="Untitled" maxLength={200} value={title} onChange={event => saver.editTitle(event.target.value)} onBlur={() => void saver.save()}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); startWriting(); } if (event.key === "Escape") saver.editTitle(savedTitle); }}/></h1>
      : <h1 className="pw-title">{savedTitle || "Untitled"}</h1>}
    </div>
    {saveState === "error" && <Problem><span>{saveError} {retrying ? "Your changes are still here. We keep trying to save them." : "Your changes are still here."}</span> <Button variant="outline" size="sm" onClick={() => void saver.save()}><RotateCcw aria-hidden="true"/>Retry</Button></Problem>}
    {pageError && <Problem>{pageError}</Problem>}
    {conflict && <section className="pw-conflict" aria-labelledby="pw-conflict-title">
      <div className="pw-conflict-head"><TriangleAlert size={18}/><div><h2 id="pw-conflict-title">Someone else changed this page</h2><p>{conflict.message} Nothing was overwritten. Choose which version to keep.</p></div></div>
      <div className="pw-conflict-grid">
        <div><h3>Their version <small>saved</small></h3><Suspense fallback={<EditorFallback/>}><PageEditor key={`theirs-${conflict.current.revision}`} content={conflict.current.content} editable={false} label="Their version"/></Suspense></div>
        <div><h3>Your version <small>not saved</small></h3><Suspense fallback={<EditorFallback/>}><PageEditor key={`yours-${conflict.current.revision}`} content={conflict.yours.content} editable={false} label="Your version"/></Suspense></div>
      </div>
      {conflictNote && <div role="status" className="text-sm">{conflictNote.text} {conflictNote.copyId && <button type="button" className="font-medium underline underline-offset-4" onClick={() => events.onOpen(conflictNote.copyId!)}>Open the copy</button>}</div>}
      <div className="pw-conflict-actions">
        <Button variant="outline" disabled={conflictBusy} onClick={keepTheirs}><RotateCcw size={14}/>Keep theirs</Button>
        <Button variant="outline" disabled={conflictBusy} onClick={() => void copyMine()}><Copy size={14}/>Copy mine to a new page</Button>
        <Button disabled={conflictBusy} onClick={() => void overwrite()}>{conflictBusy ? <LoaderCircle size={14} className="animate-spin"/> : <Upload size={14}/>}Overwrite with mine</Button>
      </div>
  </section>}
    {early !== null && <textarea ref={earlyField} className="pw-early" aria-label="Page content" value={early} onChange={event => { const text = event.target.value; setEarly(text); saver.editText([...(text ? text.split("\n").map(line => ({ type: "paragraph", content: line ? [{ type: "text", text: line, styles: {} }] : [] })) : []), ...beforeEarly.current]); }}/>}
    <PageEditorBoundary key={editorKey} onRetry={() => setEditorKey(value => value + 1)}><Suspense fallback={<PageLoader mark={<RoundMark/>} label="Opening the page"/>}><PageEditor content={editorContent} editable={canEdit && !conflict} label="Page content" outline takeEarly={takeEarly} onChange={changed} comments={{ api: collab, pageId: page.id, userId, isAdmin, canComment: page.role !== "viewer" && !conflict, prepare: prepareComment, onCreated: () => { if (matchMedia(wideWindow).matches) setPanel("comments"); }, onOpenCount: setOpenComments }} uploadFile={uploadFile}/></Suspense></PageEditorBoundary>
    <PageBacklinks api={collab} pageId={page.id}/>
  </div><PageCollaborationPanel kind={panel} takeFocus={focusPanel} api={collab} page={page} members={members} userId={userId} isAdmin={isAdmin} guest={guest} activeThreadId={initialThreadId} canRestore={canEdit && saveState === "saved" && !conflict} onClose={closePanel} onRestored={restoreRevision}/></div>
    {publicOpen && <PublicPageDialog api={api} pageId={page.id} title={savedTitle || "Untitled"} state={publicPage} canUpdate={canEdit} prepare={async () => { await saver.save(); return !canEdit || !saver.unsaved; }} changed={loadPublic} close={() => setPublicOpen(false)}/>}</>;
}

type ReviewInfo = NonNullable<PageDetail["review"]>;
const doneWords: Record<string, string> = { icon_changed: "Changed the icon", created: "Created the page", edited: "Edited the text", moved: "Moved the page", archived: "Archived the page", restored: "Restored the page", commented: "Commented", resolved: "Resolved a comment", reopened: "Reopened a comment", access_changed: "Changed who can open it", reviewed: "Marked the page as reviewed", verified: "Marked the page as reviewed" };
const activityWords = (row: ActivityRow) => row.action === "renamed" ? `Changed the title to “${pageTitle(row.detail ?? "")}”` : doneWords[row.action] ?? row.detail ?? row.action;
const panelNames = { comments: "Comments", details: "Review", history: "History", activity: "Activity" } as const;
type PanelKind = keyof typeof panelNames;
const wideWindow = "(min-width: 1024px)";
const onWide = (listener: () => void) => { const query = matchMedia(wideWindow); query.addEventListener("change", listener); return () => query.removeEventListener("change", listener); };
// Words not sent yet stay until they are sent or cancelled, also when the panel closes or another page opens.
const unsent = new Map<string, unknown>();
function useUnsent<T>(key: string, empty: T) {
  const [value, setValue] = useState<T>(() => (unsent.get(key) as T | undefined) ?? empty);
  useEffect(() => { if (value) unsent.set(key, value); else unsent.delete(key); }, [key, value]);
  return [value, setValue] as const;
}
/** What belongs to a page beside its text: one thing at a time, always as tall as the window. Where there is no room beside the text it is the drawer of the notifications. */
function PagePanel({ kind, fixed, takeFocus, onClose, body, children }: { kind: PanelKind; fixed?: ReactNode; takeFocus: { current: boolean }; onClose: () => void; body: { current: HTMLDivElement | null }; children: ReactNode }) {
  const wide = useSyncExternalStore(onWide, () => matchMedia(wideWindow).matches), title = panelNames[kind], frame = useRef<HTMLElement>(null);
  useEffect(() => { if (takeFocus.current) { takeFocus.current = false; frame.current?.focus({ preventScroll: true }); } body.current?.scrollTo(0, 0); }, [kind]);
  useEffect(() => {
    if (!wide) return;
    const close = (event: KeyboardEvent) => {
      // An open menu, list or window takes Escape first, and in the text it belongs to the text.
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest(".pw-page")) return;
      if ([...document.querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]')].some(item => !item.closest('[data-state="closed"]'))) return;
      onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  });
  const inside = <><div className="pw-side-fixed" hidden={!fixed}>{fixed}</div><div ref={body} className="pw-side-body" data-kind={kind} role="group" aria-label={title} tabIndex={0}><PanelEnter order={Object.keys(panelNames).indexOf(kind)}><div className="pw-panel-content">{children}</div></PanelEnter></div></>;
  if (!wide) return <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent data-drawer="form" data-motion="drawer" className="pw-side-drawer" aria-describedby={undefined}
      onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }} onCloseAutoFocus={event => event.preventDefault()}
      onEscapeKeyDown={event => { if (document.querySelector(".pw-mention-options")) event.preventDefault(); }}>
      <div data-drawer-head=""><DialogTitle>{title}</DialogTitle></div>{inside}
    </DialogContent>
  </Dialog>;
  return <div className="pw-page-panel"><section ref={frame} tabIndex={-1} className="pw-side" data-panel="" aria-label={title}>
    <div data-panel-head=""><h2 data-panel-title="">{title}</h2><Button variant="ghost" size="icon-sm" className={tapIcon} data-hint="Close" aria-label="Close panel" onClick={onClose}><X aria-hidden="true"/></Button></div>{inside}
  </section></div>;
}
function PageCollaborationPanel({ kind: tab, takeFocus, api, page, members, userId, isAdmin, guest, activeThreadId, canRestore, onClose, onRestored }: { kind: PanelKind | null; takeFocus: { current: boolean }; api: CollabApi; page: PageDetail; members: Member[]; userId: string; isAdmin: boolean; guest: boolean; activeThreadId: string | null; canRestore: boolean; onClose: () => void; onRestored: (result: { revision: number; content: Block[] }) => void }) {
  const [loaded, setLoaded] = useState(false);
  const [threads, setThreads] = useState<Thread[]>([]), [revisions, setRevisions] = useState<RevisionRow[]>([]), [activity, setActivity] = useState<ActivityRow[]>([]);
  const [review, setReview] = useState<ReviewInfo | null>(page.review ?? null), [preview, setPreview] = useState<{ revision: number; content: Block[] } | null>(null);
  const mine = `${userId}:${page.id}`;
  const [draft, setDraft] = useUnsent(`${mine}:comment`, ""), [replyId, setReplyId] = useUnsent(`${mine}:thread`, ""), [replyDraft, setReplyDraft] = useUnsent(`${mine}:reply`, "");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [editing, setEditing] = useUnsent<{ id: string; text: string } | null>(`${mine}:edit`, null), [removing, setRemoving] = useState<{ thread: string; id: string } | null>(null), [showResolved, setShowResolved] = useState(false);
  const root = useRef<HTMLDivElement>(null), open = !!tab;
  const canEdit = page.role === "editor", canComment = page.role !== "viewer";
  const canReview = canReviewPage(page.role, members.find(member => member.userId === userId)?.role, (review?.ownerId ?? page.ownerId) === userId);
  async function refresh() {
    const [commentData, revisionData, activityData, reviewData] = await Promise.all([api.comments(page.id), api.revisions(page.id), api.activity(page.id), api.review(page.id)]);
    setThreads(commentData.threads); setRevisions(revisionData.revisions); setActivity(activityData.activity); setReview(reviewData.review); setLoaded(true); setError("");
  }
  useEffect(() => {
    if (!open) return;
    const load = () => { void refresh().catch(failure => setError(message(failure))); };
    load();
    window.addEventListener(commentsChanged, load);
    return () => window.removeEventListener(commentsChanged, load);
  }, [api, page.id, open]);
  useEffect(() => {
    if (!activeThreadId || !loaded || tab !== "comments") return;
    if (threads.find(thread => thread.id === activeThreadId)?.resolved) setShowResolved(true);
    requestAnimationFrame(() => Array.from(root.current?.querySelectorAll<HTMLElement>("[data-thread-id]") ?? []).find(element => element.dataset.threadId === activeThreadId)?.scrollIntoView({ block: "nearest" }));
  }, [activeThreadId, loaded, tab]);
  async function act(action: () => Promise<unknown>, success?: () => void) {
    setBusy(true); setError("");
    try { await action(); success?.(); await refresh(); window.dispatchEvent(new Event(commentsChanged)); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  async function submitComment(event: React.FormEvent<HTMLFormElement>, threadId?: string) {
    event.preventDefault(); const text = (threadId ? replyDraft : draft).trim(); if (!text) return;
    await act(() => threadId ? api.reply(page.id, threadId, text) : api.comment(page.id, text), () => { if (threadId) { setReplyDraft(""); setReplyId(""); } else setDraft(""); });
  }
  async function selectRevision(number: number) {
    setError(""); setPreview(null);
    try { const value = await api.revision(page.id, number); setPreview({ revision: value.revision.revision, content: value.revision.content }); root.current?.scrollTo(0, 0); }
    catch (failure) { setError(message(failure)); }
  }
  async function restoreSelected() {
    if (!preview) return;
    await act(async () => { const result = await api.restoreRevision(page.id, preview.revision); await onRestored(result); setPreview(null); toast("The page shows this version again. The one before is still in the history."); });
  }
  async function saveReview(body: { ownerId?: string; reviewIntervalDays?: number | null }) {
    setBusy(true); setError("");
    try { const value = await api.updateReview(page.id, body); setReview(value.review); toast("Saved"); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  const openThreads = threads.filter(thread => !thread.resolved), resolved = threads.length - openThreads.length, shown = showResolved ? threads : openThreads;
  if (!tab) return null;
  const compose = tab === "comments" && canComment && <form className="pw-panel-form" onSubmit={event => void submitComment(event)}><Label htmlFor="pw-comment">Add a comment</Label><MentionTextarea id="pw-comment" api={api} pageId={page.id} value={draft} onChange={setDraft} label="Add a comment" placeholder={guest ? "" : "Write @ to mention a colleague"} rows={3}/><Button size="sm" disabled={busy || !draft.trim()}>Comment</Button></form>;
  return <><PagePanel kind={tab} fixed={compose} takeFocus={takeFocus} onClose={onClose} body={root}>
      {error && <Problem retry={loaded ? undefined : () => void refresh().catch(failure => setError(message(failure)))}>{error}</Problem>}
      {!loaded && !error && <LoadingRows rows={3} label="Loading page details"/>}
      {tab === "comments" && loaded && <>
        {!threads.length && <p className="pw-panel-empty">No comments yet.</p>}
        {!!threads.length && !shown.length && <p className="pw-panel-empty">No open comments.</p>}
        {shown.map(thread => <article className="pw-thread" data-thread-id={thread.id} key={thread.id}>
          {thread.kind === "inline" && <div className={`pw-anchor-status ${thread.anchorStatus === "detached" ? "pw-anchor-detached" : ""}`}>{thread.anchorStatus === "detached" ? "Detached — text no longer appears on this page" : <>“{thread.anchor?.quote ?? ""}”</>}</div>}
          {thread.messages.map(item => <div className="pw-comment-message" key={item.id}>
            <div className="pw-thread-heading"><InitialsAvatar id={item.authorId} name={item.authorName} size="small"/><strong>{item.authorName}</strong><time dateTime={item.createdAt}>{dayTime(item.createdAt)}{item.editedAt && !item.deleted ? " · edited" : ""}</time>
              {canComment && !item.deleted && editing?.id !== item.id && <MoreMenu name={`the comment by ${item.authorName}`} items={[item.authorId === userId && { label: "Edit", run: () => setEditing({ id: item.id, text: item.body }) }, (item.authorId === userId || isAdmin) && { label: "Delete", destructive: true, run: () => setRemoving({ thread: thread.id, id: item.id }) }]}/>}</div>
            {editing?.id === item.id ? <form className="pw-panel-form" onSubmit={event => { event.preventDefault(); if (editing.text.trim()) void act(() => api.editMessage(page.id, thread.id, item.id, editing.text.trim()), () => setEditing(null)); }}><MentionTextarea api={api} pageId={page.id} value={editing.text} onChange={text => setEditing({ ...editing, text })} label="Edit comment" placeholder="" rows={3} autoFocus/><div className="flex gap-2"><Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button><Button size="sm" disabled={busy || !editing.text.trim()}>Save</Button></div></form>
              : <p className={item.deleted ? "text-muted-foreground" : undefined}>{item.deleted ? "Comment deleted" : item.body}</p>}
          </div>)}
          {canComment && <div className="pw-thread-actions"><Button type="button" variant="ghost" size="sm" onClick={() => { setReplyId(replyId === thread.id ? "" : thread.id); setReplyDraft(""); }}>Reply</Button><Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void act(() => api.resolve(page.id, thread.id, !thread.resolved))}>{thread.resolved ? "Reopen" : "Resolve"}</Button></div>}
          {thread.resolved && <Status tone="success">Resolved</Status>}
          {replyId === thread.id && <form className="pw-panel-form pw-reply-form" onSubmit={event => void submitComment(event, thread.id)}><MentionTextarea api={api} pageId={page.id} value={replyDraft} onChange={setReplyDraft} label="Reply" placeholder={guest ? "" : "Write @ to mention a colleague"} rows={2} autoFocus/><Button size="sm" disabled={busy || !replyDraft.trim()}>Reply</Button></form>}
        </article>)}
        {resolved > 0 && <Button type="button" variant="ghost" size="sm" className="self-start" aria-expanded={showResolved} onClick={() => setShowResolved(value => !value)}>{showResolved ? "Hide resolved comments" : `Show ${resolved} resolved`}</Button>}
      </>}
      {tab === "history" && loaded && <>
        {preview && <section className="pw-revision-preview"><div><strong>Revision {preview.revision}</strong><Button variant="ghost" size="sm" onClick={() => setPreview(null)}>Close preview</Button></div><Suspense fallback={<EditorFallback/>}><PageEditor key={`preview-${preview.revision}`} content={preview.content} editable={false} label={`Revision ${preview.revision} preview`}/></Suspense>{canEdit && <>{!canRestore && <small>Your last changes have to be saved first.</small>}<Button size="sm" disabled={busy || !canRestore} onClick={() => void restoreSelected()}>Restore this version</Button></>}</section>}
        {!revisions.length && <p className="pw-panel-empty">No saved versions yet.</p>}
        <ul className="pw-panel-list">{revisions.map(row => <li key={row.revision}><div><strong>Revision {row.revision}</strong><small>{row.authorName} · {dayTime(row.createdAt)}</small></div><Button variant="outline" size="sm" aria-pressed={preview?.revision === row.revision} onClick={() => void selectRevision(row.revision)}>Preview</Button></li>)}</ul>
      </>}
      {tab === "activity" && loaded && <ol data-person-history="">{activity.map(row => <li key={row.id}><InitialsAvatar id={row.actorId} name={row.actorName} size="small"/><div data-entry=""><span data-entry-name="">{row.actorName}</span><p>{activityWords(row)}{row.count > 1 && row.action === "edited" ? ` (${row.count} times)` : ""}</p><p data-entry-meta=""><time dateTime={row.updatedAt}>{dayTime(row.updatedAt)}</time></p></div></li>)}</ol>}
      {tab === "details" && loaded && <section className="pw-review-card">
        <div className="grid gap-2"><Label htmlFor="page-owner">Owner</Label>{canEdit && !guest ? <SearchSelect id="page-owner" className="w-full" label="Page owner" noun="people" value={review?.ownerId ?? page.ownerId} disabled={busy} options={members.filter(member => member.status === "active" || member.userId === review?.ownerId).map(member => ({ value: member.userId, label: member.name, note: member.email, picture: <InitialsAvatar id={member.userId} name={member.name} size="small"/> }))} onChange={ownerId => void saveReview({ ownerId })}/> : <span className="flex items-center gap-2 text-sm"><InitialsAvatar id={review?.ownerId} name={review?.ownerName} size="small"/>{review?.ownerName}</span>}</div>
        <div className="flex flex-wrap items-center gap-2"><Status tone={review?.state === "verified" ? "success" : review?.state === "stale" ? "warning" : "neutral"}>{review?.state === "verified" ? "Reviewed" : review?.state === "stale" ? "Review due" : "Not reviewed yet"}</Status>{review?.dueAt && <span className="text-sm text-muted-foreground">Next review {day(review.dueAt)}</span>}</div>
        {review?.lastReviewedAt && <p className="text-sm text-muted-foreground">Last reviewed by {review.lastReviewedByName ?? "a colleague"} on {day(review.lastReviewedAt)}</p>}
        {canReview && <><div className="grid gap-2"><Label htmlFor="review-interval">Review every</Label><Select value={String(review?.reviewIntervalDays ?? "none")} disabled={busy} onValueChange={value => void saveReview({ reviewIntervalDays: value === "none" ? null : Number(value) })}><SelectTrigger id="review-interval" className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="none">Never</SelectItem><SelectItem value="30">30 days</SelectItem><SelectItem value="90">90 days</SelectItem><SelectItem value="180">6 months</SelectItem><SelectItem value="365">Year</SelectItem></SelectContent></Select></div>
          <Button variant="outline" className="justify-self-start" disabled={busy} onClick={() => void act(async () => { const value = await api.markReviewed(page.id); setReview(value.review); toast("The page is marked as reviewed."); })}><CircleCheck aria-hidden="true"/>Mark as reviewed</Button></>}
        <PageTags api={api} pageId={page.id} editable={canEdit}/>
      </section>}
  </PagePanel>
    {removing && <ConfirmDialog destructive title="Delete this comment?" action="Delete" close={() => setRemoving(null)} run={async () => { await api.deleteMessage(page.id, removing.thread, removing.id); await refresh(); window.dispatchEvent(new Event(commentsChanged)); }}>Its text is gone for everyone. The answers to it stay.</ConfirmDialog>}
  </>;
}
