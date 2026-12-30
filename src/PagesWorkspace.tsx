import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { Archive, Bell, ClipboardCheck, FileQuestion, FileText, House, Settings as Gear } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, pictureUrl, type Identity, type Workspace } from "./api";
import { pagesApi, type ArchivedPage, type PageLink, type SharingTarget, type TreePage } from "./pagesApi";
import { collabApi } from "./collabApi";
import { ConfirmDialog, NameDialog, Problem } from "./controls";
import { AppShell } from "./house/app-shell";
import { PeoplePictures } from "./house/initials-avatar";
import { PageEnter } from "./house/motion";
import { NavContext, pagePath, type Nav } from "./nav";
import { NotificationsDrawer } from "./NotificationsDrawer";
import { createNotificationFeed } from "./notificationFeed";
import { canManageWorkspacePages } from "./pageActions";
import { ImportDialog, MoveDialog } from "./PageDialogs";
import { ArchiveView, HomeView, ReviewDueView, SearchView } from "./PageLists";
import { childrenMap, Favorites, PageTree, top, type TreeAction } from "./PageTree";
import { PageView } from "./PageView";
import { openSaver, waitingSaver } from "./pageSaver";
import { PermissionsPanel } from "./PermissionsPanel";
import { SearchDialog } from "./SearchDialog";
import { Settings, settingsTitle } from "./Settings";
import { CreateMenu, EmptyState, errorMessage, LoadingRows, pageTitle, ProductMark, productName, roleLabel, useTitle } from "./shell";
import { TemplateChooser } from "./TemplateChooser";
import { toast } from "./toast";
import { decodePageReference, uuidPattern } from "../server/page-reference.ts";
import { iconPicture } from "../server/icon-svg.ts";
import { readIcon } from "../server/page-icon.ts";
import { PageIcon } from "./page-icon";
import "./pages.css";

/** The page a subpage is in, in quotes, or in general words when this person can’t open it. */
const aboveOf = (page: TreePage | undefined, byId: Map<string, TreePage>) => page?.outside ? "the page above it" : page?.parentId ? `“${pageTitle(byId.get(page.parentId)?.title)}”` : null;
type Lists = { pages: TreePage[]; favorites: PageLink[]; recent: PageLink[] };
type Open = { kind: "rename" | "move" | "archive"; page: TreePage } | { kind: "import" } | { kind: "template" } | null;
export type Crumb = { id: string; title: string; icon: string | null };

/** Links in a text show the icon of the page they lead to, as far as this person can open it. */
function linkStyle(pages: TreePage[]) {
  return pages.flatMap(({ id, icon }) => {
    const own = readIcon(icon), picture = iconPicture(icon);
    if (!own || !picture) return [];
    const look = "emoji" in own ? `content: ${JSON.stringify(own.emoji)}; display: inline-block; margin-inline-end: .25em;` : `content: ""; display: inline-block; width: 1em; height: 1em; margin-inline-end: .25em; vertical-align: -.125em; background: url("${picture}") center / contain no-repeat; print-color-adjust: exact;`;
    return [`.pw-editor .bn-editor a[href*="/p/${id}"]::before { ${look} }`];
  }).join("\n");
}
// Ids of a page and everything below it in the visible tree.
function descendants(children: Map<string, TreePage[]>, id: string) {
  const ids = new Set([id]), queue = [id];
  while (queue.length) for (const kid of children.get(queue.shift()!) ?? []) if (!ids.has(kid.id)) { ids.add(kid.id); queue.push(kid.id); }
  return ids;
}
const views = { "/": ["home", "Home"], "/search": ["search", "Search"], "/review-due": ["review-due", "Review due"], "/trash": ["archive", "Archive"] } as const;

/** One workspace, with everything a signed-in person sees in it. The frame stays in place while the page inside it changes. */
export function PagesWorkspace({ identity, company, several, missing, menu, address, navigate, refresh, logout }: { identity: Identity; company: Identity["companies"][number]; several: boolean; /** The address names a workspace this person is not in. */ missing: boolean; menu?: NonNullable<ComponentProps<typeof AppShell>["workspace"]>["menu"]; address: string; navigate: (path: string, options?: { replace?: boolean }) => void; refresh: () => Promise<boolean>; logout: () => Promise<void> }) {
  const { companyId, name: companyName } = company, admin = company.role === "admin", guest = company.role === "guest", canWrite = canManageWorkspacePages(company.role);
  const client = useMemo(() => pagesApi(companyId), [companyId]), collaboration = useMemo(() => collabApi(companyId), [companyId]);
  const [workspace, setWorkspace] = useState<Workspace | null>(null), [lists, setLists] = useState<Lists | null>(null), [loadError, setLoadError] = useState(""), [attempt, setAttempt] = useState(0), [busy, setBusy] = useState(false), [signingOut, setSigningOut] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set()), [dialog, setDialog] = useState<Open>(null), [sharing, setSharing] = useState<SharingTarget | null>(null), [version, setVersion] = useState(0), [archiveVersion, setArchiveVersion] = useState(0);
  const [crumbs, setCrumbs] = useState<Crumb[]>([]), [slot, setSlot] = useState<HTMLElement | null>(null);
  const feed = useMemo(() => createNotificationFeed(collaboration), [collaboration]), { unread } = useSyncExternalStore(feed.subscribe, feed.getSnapshot);
  const [finding, setFinding] = useState(false);
  const unsaved = useRef(false), creating = useRef(false), blank = useRef<string | null>(null), seen = useRef<string | null>(null);

  const href = (path: string) => several ? `${path}${path.includes("?") ? "&" : "?"}company=${encodeURIComponent(companyId)}` : path;
  const nav: Nav = { href, guest, go: (path, options) => navigate(href(path), options) };
  const go = nav.go, open = (id: string) => go(pagePath(id));
  const pathname = address.split(/[?#]/, 1)[0];
  const reference = pathname.startsWith("/p/") ? decodePageReference(pathname.slice(3)) ?? "" : "";
  const currentId = uuidPattern.test(reference) ? reference.toLowerCase() : (reference && lists?.pages.find(page => page.slug === reference)?.id) || null;
  const settings = !missing && pathname.startsWith("/settings"), page = pathname.startsWith("/p/"), [view, title] = views[(guest && /^\/(review-due|trash)/.test(pathname) ? "/" : pathname) as keyof typeof views] ?? views["/"];
  const children = useMemo(() => childrenMap(lists?.pages ?? []), [lists]);
  const byId = useMemo(() => new Map((lists?.pages ?? []).map(item => [item.id, item])), [lists]);
  const pictures = useMemo(() => Object.fromEntries((workspace?.members ?? []).flatMap(person => { const url = pictureUrl(companyId, person); return url ? [[person.userId, url]] : []; })), [workspace, companyId]);
  const current = currentId ? lists?.pages.find(item => item.id === currentId) : undefined;
  useTitle(settings ? settingsTitle(address, company.role) : page ? (current || crumbs.length ? pageTitle(current?.title ?? crumbs.at(-1)?.title) : "Page") : missing ? "Not found" : title);

  // An answer that was asked for before a later change does not undo that change on the screen.
  const asked = useRef(0);
  const reload = useCallback(async () => {
    const turn = ++asked.current, [tree, favorites, recent] = await Promise.all([client.tree(), client.favorites(), client.recent()]);
    if (turn !== asked.current) return;
    const next = { pages: tree.pages, favorites: favorites.pages, recent: recent.pages };
    setLists(previous => previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
  }, [client]);
  const loadWorkspace = useCallback(async () => { setWorkspace(await api<Workspace>(`/api/companies/${encodeURIComponent(companyId)}`)); }, [companyId]);
  const quietly = useCallback(() => { void reload().catch(() => undefined); }, [reload]);
  useEffect(() => feed.start({ window, document, every: (callback, milliseconds) => { const timer = window.setInterval(callback, milliseconds); return () => window.clearInterval(timer); } }), [feed]);
  useEffect(() => {
    let active = true;
    setWorkspace(null); setLists(null); setLoadError(""); setSharing(null); setDialog(null); setCrumbs([]);
    Promise.all([loadWorkspace(), reload()]).catch(failure => { if (active) setLoadError(errorMessage(failure)); });
    return () => { active = false; };
  }, [loadWorkspace, reload, attempt]);
  // What others rename, move or give an icon appears here without a click.
  useEffect(() => {
    const look = () => { if (document.visibilityState === "visible" && !creating.current) quietly(); };
    window.addEventListener("focus", look);
    const timer = window.setInterval(look, 20_000);
    return () => { window.removeEventListener("focus", look); window.clearInterval(timer); };
  }, [quietly]);
  // What is not shared with a guest any more disappears within seconds, not at the next look.
  useEffect(() => {
    if (!guest) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || creating.current) return;
      void client.tree().then(tree => { if (latest.current.lists && tree.pages.map(item => `${item.id}${item.role}`).sort().join() !== latest.current.lists.pages.map(item => `${item.id}${item.role}`).sort().join()) quietly(); }).catch(() => undefined);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [guest, client, quietly]);
  // Other pages can also mean that the guest is a member now.
  useEffect(() => { if (guest && lists) void refresh().catch(() => undefined); }, [guest, lists]);
  // The open page left the list, or may be edited now or not any more: it is asked for again. Words that are not saved yet stay on the screen.
  const shownRole = useRef<{ id: string; role: string } | null>(null);
  useEffect(() => {
    const before = shownRole.current, role = currentId && lists ? byId.get(currentId)?.role ?? "" : null;
    shownRole.current = currentId && role !== null ? { id: currentId, role } : null;
    if (before && before.id === currentId && role !== null && before.role && before.role !== role && !unsaved.current && !busy) setVersion(value => value + 1);
  }, [currentId, lists]);
  // Team spaces became pages. An address that listed them leads home.
  useEffect(() => { if (/^\/settings(\/spaces\/?$|\/?\?(.*&)?section=spaces\b)/.test(address)) go("/", { replace: true }); else if (pathname === "/settings/spaces") go("/", { replace: true }); }, [address]);
  // Notifications lie over the page as a step of their own in the browser's history, so Back closes them. The page can be scrolled meanwhile, so closing does not put its old place back. Their old address, also in emails, opens them over Home.
  const [notices, setNotices] = useState(() => !!(window.history.state as { notices?: boolean } | null)?.notices);
  const showNotices = () => { if (!window.history.state?.notices) { window.history.scrollRestoration = "manual"; window.history.pushState({ ...window.history.state, notices: true }, "", window.location.href); } setNotices(true); };
  // `elsewhere`: something else was pressed. Going back in the history would arrive after it and could undo a page that opens because of it.
  const leaveNotices = (path?: string, elsewhere = false) => {
    const to = path && href(path);
    if (to && to !== window.location.pathname + window.location.search) { setNotices(false); navigate(to, { replace: true }); window.scrollTo(0, 0); }
    else if (elsewhere && window.history.state?.notices) { window.history.scrollRestoration = "auto"; window.history.replaceState({ ...window.history.state, notices: undefined }, ""); setNotices(false); }
    else if (window.history.state?.notices) window.history.back();
    else setNotices(false);
  };
  useEffect(() => { const look = () => { const on = !!window.history.state?.notices; if (!on) window.history.scrollRestoration = "auto"; setNotices(on); }; window.addEventListener("popstate", look); return () => window.removeEventListener("popstate", look); }, []);
  useEffect(() => { if (!window.history.state?.notices) setNotices(false); }, [address]);
  const oldNotices = pathname === "/inbox" || (pathname === "/" && /[?&]view=inbox(&|$)/.test(address));
  useEffect(() => { if (oldNotices) window.setTimeout(() => { go("/", { replace: true }); showNotices(); }); }, [oldNotices]);
  const mark = page ? current?.icon : null;
  useEffect(() => { document.querySelector('link[rel="icon"]')?.setAttribute("href", iconPicture(mark) ?? "/favicon.svg"); return () => document.querySelector('link[rel="icon"]')?.setAttribute("href", "/favicon.svg"); }, [mark]);
  const linkSigns = useMemo(() => linkStyle(lists?.pages ?? []), [lists]);
  // Command or Ctrl K, also while writing. Before the editor sees it, so the text and the selection stay as they are.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      // With words selected in the page, the same keys make them a link, as before.
      if (event.target instanceof Element && event.target.closest('.bn-editor[contenteditable="true"]') && window.getSelection()?.toString().trim()) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (!document.querySelector('[role="dialog"][data-state="open"]:not([data-beside]), [role="alertdialog"][data-state="open"]')) setFinding(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  // Keep the open page visible in the tree by expanding its parents.
  useEffect(() => {
    if (!currentId || !lists) return;
    const parents: string[] = [];
    for (let next = byId.get(currentId); next?.parentId && parents.length < 256; next = byId.get(next.parentId)) parents.push(next.parentId);
    setExpanded(previous => parents.every(id => previous.has(id)) ? previous : new Set([...previous, ...parents]));
  }, [currentId, !!lists]);

  // A new page that was left without a word goes away again. The server checks that nobody wrote anything.
  useEffect(() => {
    const id = blank.current;
    if (!id || currentId === id) return;
    if (seen.current !== id) return;
    blank.current = null;
    if (waitingSaver(`${companyId}:${id}`) || byId.get(id)?.title || byId.get(id)?.icon) return;
    void client.discard(id).then(result => { if (result.gone) quietly(); }).catch(() => undefined);
  }, [currentId]);
  useEffect(() => { seen.current = currentId; }, [currentId]);

  const toggle = (key: string) => setExpanded(previous => { const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  async function run(work: () => Promise<string | void>, options?: { undo: () => void }) {
    setBusy(true);
    try { const done = await work(); if (done) toast(done, options && { action: { label: "Undo", run: options.undo } }); return true; }
    catch (failure) { toast(errorMessage(failure), { problem: true }); return false; }
    finally { setBusy(false); }
  }
  const share = useCallback((target: SharingTarget) => {
    if (unsaved.current) { toast("Your last changes are not saved yet. Save them first, then share the page.", { problem: true }); return; }
    setSharing(target);
  }, []);
  // The new page shows in the tree right away (under an expanded parent) and opens; a background reload then confirms the tree.
  async function createPage(body: { parentId?: string } = {}) {
    if (creating.current) return;
    creating.current = true;
    await run(async () => {
      const created = await client.create(body), parentId = body.parentId ?? null;
      const fresh: TreePage = { id: created.id, parentId, icon: null, title: "", slug: created.slug, position: Number.MAX_SAFE_INTEGER, inherits: true, updatedAt: new Date().toISOString(), role: "editor" };
      asked.current++; setLists(previous => previous && { ...previous, pages: [...previous.pages.filter(item => item.id !== fresh.id), fresh] });
      setExpanded(previous => { const next = new Set(previous); if (parentId) next.add(parentId); return next; });
      blank.current = created.id; open(created.id); quietly();
    });
    creating.current = false;
  }
  async function restore(item: { id: string; title: string }) {
    return run(async () => { await client.restore(item.id); await Promise.all([reload(), loadWorkspace()]); setArchiveVersion(value => value + 1); return `“${pageTitle(item.title)}” is back in its place.`; });
  }
  async function archive(item: TreePage) {
    const removed = descendants(children, item.id);
    await client.archive(item.id);
    if (currentId && removed.has(currentId)) go("/");
    await reload();
    toast(`“${pageTitle(item.title)}” is in the archive.`, { action: { label: "Undo", run: () => void restore(item) } });
  }
  function act(kind: TreeAction, item: TreePage, at?: HTMLElement | null) {
    const siblings = (children.get(item.parentId ?? top) ?? []).filter(sibling => !sibling.outside), index = siblings.findIndex(sibling => sibling.id === item.id);
    const place = (beforeId?: string) => void run(async () => { await client.move(item.id, { parentId: item.parentId, beforeId }); await reload(); });
    if (kind === "open") open(item.id);
    else if (kind === "share") share({ id: item.id, name: pageTitle(item.title), at });
    else if (kind === "subpage") void createPage({ parentId: item.id });
    else if (kind === "rename" || kind === "archive") setDialog({ kind, page: item });
    else if (kind === "move") { if (unsaved.current) toast("Your last changes are not saved yet. Save them first, then move the page.", { problem: true }); else setDialog({ kind, page: item }); }
    else if (kind === "duplicate") void run(async () => { await client.duplicate(item.id); await reload(); return `A copy of “${pageTitle(item.title)}” is next to it.`; });
    // Reorder: in front of the visible sibling above, or after the one below.
    else if (kind === "up" && index > 0) place(siblings[index - 1].id);
    else if (kind === "down" && index >= 0 && index < siblings.length - 1) place(siblings[index + 2]?.id);
  }
  const latest = useRef({ go, open, act, lists }); latest.current = { go, open, act, lists };
  const events = useMemo(() => ({
    onOpen: (id: string) => id ? latest.current.open(id) : latest.current.go("/"),
    onShare: (id: string, name: string, at?: HTMLElement | null) => share({ id, name, at }),
    onAction: (kind: TreeAction, id: string) => { const item = latest.current.lists?.pages.find(entry => entry.id === id); if (item) latest.current.act(kind, item); },
    onUnsaved: (value: boolean) => { unsaved.current = value; },
    onTitle: (id: string, next: string) => {
      const rename = <Row extends { id: string; title: string }>(rows: Row[]) => rows.map(row => row.id === id ? { ...row, title: next } : row);
      setLists(previous => previous && { pages: rename(previous.pages), favorites: rename(previous.favorites), recent: rename(previous.recent) }); setCrumbs(rename);
    },
    onIcon: (id: string, icon: string | null) => {
      asked.current++;
      const change = <Row extends { id: string; icon: string | null }>(rows: Row[]) => rows.map(row => row.id === id ? { ...row, icon } : row);
      setLists(previous => previous && { pages: change(previous.pages), favorites: change(previous.favorites), recent: change(previous.recent) }); setCrumbs(change);
    },
    onCrumbs: setCrumbs, onChanged: quietly,
  }), [quietly, share]);

  const alone = workspace?.members.filter(person => person.status === "active").length === 1;
  const create = canWrite ? [
    { label: "Blank page", run: () => void createPage() }, { label: "From a template", run: () => setDialog({ kind: "template" }) }, { label: "Import Markdown", run: () => setDialog({ kind: "import" }) },
  ] : lists?.pages.some(item => item.role === "editor") ? [{ label: "From a template", run: () => setDialog({ kind: "template" }) }] : [];
  const trail = settings ? [{ label: "Settings" }] : !page ? [{ label: missing ? "Not found" : title }]
    : crumbs.length || current ? (crumbs.length ? crumbs : [current!]).map(({ id }, index) => { const item = byId.get(id) ?? crumbs[index]; return { label: pageTitle(item.title), icon: item.icon ? <PageIcon icon={item.icon}/> : undefined, href: href(pagePath(id)) }; }) : [{ label: "Page" }];

  return <NavContext value={nav}><PeoplePictures value={pictures}>
    <AppShell
      brand={{ name: productName, href: href("/"), mark: <ProductMark/> }}
      workspace={{ name: companyName, logo: company.logo, menu }}
      search={() => { window.setTimeout(() => setFinding(true)); }}
      groups={[{ caption: "Workspace", items: [
        { href: href("/"), label: "Home", icon: House }, ...guest ? [] : [{ href: href("/review-due"), label: "Review due", icon: ClipboardCheck }],
      ] }]}
      pages={close => lists ? <>
        <Favorites pages={lists.favorites} currentId={currentId} close={close}/>
        <PageTree children={children} currentId={currentId} expanded={expanded} busy={busy} close={close} onToggle={toggle} onAction={act} onCreate={canWrite ? () => void createPage() : undefined}/>
      </> : loadError ? null : <LoadingRows rows={6} label="Loading pages"/>}
      manage={[...guest ? [] : [{ href: href("/trash"), label: "Archive", icon: Archive }], { href: href("/inbox"), label: "Notifications", icon: Bell, count: unread || undefined, open: notices }, { href: href("/settings"), label: "Settings", icon: Gear }]}
      account={{ page: { href: href("/settings/profile"), label: "Your account" }, id: identity.user.id, name: identity.user.name, email: identity.user.email, role: roleLabel(company.role), image: identity.user.picture ? pictureUrl(companyId, { userId: identity.user.id, picture: identity.user.picture }) : undefined, signingOut,
        signOut: () => { setSigningOut(true); void logout().catch(failure => toast(errorMessage(failure), { problem: true })).finally(() => setSigningOut(false)); } }}
      current={page || missing ? "" : href(settings ? "/settings" : view === "archive" ? "/trash" : view === "home" ? "/" : `/${view}`)}
      crumbs={trail} headerEnd={<div ref={setSlot} data-page-actions=""/>}
      onNavigate={(event, target) => { event.preventDefault(); if (target === href("/inbox")) window.setTimeout(notices ? leaveNotices : showNotices); else navigate(target); }}>
      {loadError ? <Problem retry={() => setAttempt(value => value + 1)}>{loadError}</Problem>
        : settings ? <Settings key={companyId} address={address} identity={identity} companyId={companyId} workspace={workspace} refresh={refresh} reload={async () => { await Promise.all([loadWorkspace(), reload()]); }}/>
        : <PageEnter page={pathname}>
          {page ? <PageView key={`${companyId}:${version}`} api={client} collab={collaboration} members={workspace?.members ?? []} userId={identity.user.id} isAdmin={admin} guest={guest} pageId={reference} icon={current?.icon} slot={slot} events={events}/>
            : missing ? <EmptyState icon={<FileQuestion/>} title="Not found or you don’t have access" action={<Button variant="outline" onClick={() => go("/")}>Go to Home</Button>}>Ask a colleague for an invitation if you need this workspace.</EmptyState>
            : <div className="flex flex-col gap-6">
              {view === "archive" ? <ArchiveView key={companyId} api={client} version={archiveVersion} onRestore={(item: ArchivedPage) => restore(item)}/>
                : view === "search" ? <SearchView key={companyId} api={collaboration} members={workspace?.members ?? []} pages={lists?.pages ?? []} address={address}/>
                : view === "review-due" ? <ReviewDueView key={companyId} api={collaboration} pages={lists?.pages ?? []} userId={identity.user.id} role={company.role}/>
                : <HomeView key={companyId} api={client} recent={lists?.recent ?? []} pages={lists?.pages ?? []} children={children} loading={!lists} onAction={act} actions={<CreateMenu label="New page" items={create}/>}
                  empty={<EmptyState icon={<FileText/>} title={canWrite ? "Write your first page" : guest ? "Nothing is shared with you right now" : "No pages to read yet"} action={canWrite && <div className="flex flex-wrap justify-center gap-2"><CreateMenu label="New page" items={create}/>{admin && alone && <Button variant="outline" onClick={() => go("/settings/members?invite=1")}>Invite people</Button>}</div>}>{admin && alone ? "Start with a handbook for everyone, then invite the people who should read it and write with you." : canWrite ? "Start with a handbook for everyone, or a main page for one team." : "Pages appear here as soon as somebody shares them with you."}</EmptyState>}/>}
            </div>}
        </PageEnter>}
    </AppShell>
    {page && linkSigns && <style>{linkSigns}</style>}
    <NotificationsDrawer api={collaboration} feed={feed} open={notices} leave={leaveNotices}/>
    {finding && <SearchDialog api={collaboration} pagesApi={client} pages={lists?.pages ?? []} recent={lists?.recent ?? []} close={() => setFinding(false)}/>}
    {sharing && <PermissionsPanel key={`${companyId}:${sharing.id}`} api={client} target={sharing} above={aboveOf(byId.get(sharing.id), byId)} members={workspace?.members ?? []} groups={workspace?.groups ?? []} onClose={() => setSharing(null)} onInvited={async () => { await Promise.all([reload(), loadWorkspace()]); }} onSaved={async () => { if (page) setVersion(value => value + 1); await Promise.all([reload(), loadWorkspace()]); }}/>}
    {dialog?.kind === "template" && <TemplateChooser api={client} pages={lists?.pages ?? []} anywhere={canWrite} onClose={() => setDialog(null)} onCreated={id => { setDialog(null); quietly(); open(id); }}/>}
    {dialog?.kind === "import" && <ImportDialog api={client} pages={lists?.pages ?? []} close={() => setDialog(null)} onImported={async imported => { await reload(); toast(`${imported} ${imported === 1 ? "page was" : "pages were"} imported.`); }}/>}
    {dialog?.kind === "rename" && <NameDialog title="Rename page" label="Title" initial={dialog.page.title} placeholder="Untitled" min={0} max={200} close={() => setDialog(null)} run={async name => { await client.rename(dialog.page.id, name); openSaver(`${companyId}:${dialog.page.id}`)?.renamed(name); events.onTitle(dialog.page.id, name); await reload(); }}/>}
    {dialog?.kind === "move" && <MoveDialog api={client} page={dialog.page} pages={lists?.pages ?? []} anywhere={canWrite} blocked={descendants(children, dialog.page.id)} close={() => setDialog(null)} onMoved={async parentId => { if (parentId) setExpanded(previous => new Set([...previous, parentId])); if (page) setVersion(value => value + 1); await reload(); toast(`“${pageTitle(dialog.page.title)}” was moved.`); }}/>}
    {dialog?.kind === "archive" && <ConfirmDialog title={`Archive “${pageTitle(dialog.page.title)}”?`} action="Archive" close={() => setDialog(null)} run={() => archive(dialog.page)}>{descendants(children, dialog.page.id).size > 1 ? "The page and its subpages leave the side panel for everyone." : "The page leaves the side panel for everyone."} If it is public, its public link stops working. You can restore it from the archive.</ConfirmDialog>}
  </PeoplePictures></NavContext>;
}
