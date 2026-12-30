import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Archive, Bell, ClipboardCheck, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Workspace } from "./api";
import { tagsChanged, type CollabApi, type Notification, type ReviewDuePage, type SearchResult } from "./collabApi";
import type { ArchivedPage, PageLink, PagesApi, TreePage } from "./pagesApi";
import type { NotificationFeed } from "./notificationFeed";
import { pathOf } from "./PageDialogs";
import { PageIcon } from "./page-icon";
import { canReviewPage } from "./pageActions";
import { ListSearch, matches, MoreMenu, Pager, Problem, SearchSelect, TableFrame } from "./controls";
import { DatePicker } from "./house/date-picker";
import { InitialsAvatar } from "./house/initials-avatar";
import { MultiSelect } from "./house/multi-select";
import { PageHeading, PanelHeading } from "./house/app-shell";
import { Link, pagePath, useNav } from "./nav";
import { day, dayTime, EmptyState, errorMessage, LoadingRows, pageTitle, pickedDay, tapSmall } from "./shell";
import { toast } from "./toast";

// The row under the pointer has a background already, so the name in it is not underlined as well.
const nameLink = `font-medium ${tapSmall}`;
/** The rows seen last, shown at once on the next visit while they are read again. Kept per workspace and person. */
const lastRows = new WeakMap<object, unknown>();
function useRows<Row>(api: object) {
  const [rows, setRows] = useState<Row[] | null>(() => (lastRows.get(api) as Row[] | undefined) ?? null);
  useEffect(() => { if (rows) lastRows.set(api, rows); }, [api, rows]);
  return [rows, setRows] as const;
}
const countHead = "min-w-36 whitespace-nowrap tabular-nums";
export const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;
export const Person = ({ id, name }: { id?: string | null; name: string }) => <span className="inline-flex items-center gap-2 whitespace-nowrap"><InitialsAvatar id={id} name={name} size="small"/>{name}</span>;
const PageName = ({ page }: { page: { id: string; title: string; icon: string | null } }) => <span data-page-name=""><PageIcon icon={page.icon}/><Link to={pagePath(page.id)} className={nameLink}>{pageTitle(page.title)}</Link></span>;

export function HomeView({ recent, pages, loading, actions, empty }: { recent: PageLink[]; pages: TreePage[]; loading: boolean; actions: ReactNode; empty: ReactNode }) {
  const updated = useMemo(() => [...pages].sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)).slice(0, 8), [pages]), byId = useMemo(() => new Map(pages.map(page => [page.id, page])), [pages]);
  const list = (title: string, rows: { id: string; title: string; icon: string | null; updatedAt?: string }[]) => rows.length > 0 && <section data-panel="" aria-label={title}>
    <PanelHeading title={title}/>
    <ul data-page-rows="">{rows.map(page => <li key={page.id}><Link to={pagePath(page.id)}><PageIcon icon={page.icon}/><span>{pageTitle(page.title)}</span><small>{page.updatedAt ? day(page.updatedAt) : pathOf(page.id, byId)}</small></Link></li>)}</ul>
  </section>;
  return <>
    <PageHeading title="Home">{pages.length > 0 && actions}</PageHeading>
    {loading ? <div data-panel=""><LoadingRows label="Loading pages"/></div> : !pages.length ? <div data-panel="">{empty}</div>
      : <div data-panels="">{list("Recently visited", recent.slice(0, 8))}{list("Recently updated", updated)}</div>}
  </>;
}

type Ages = "any" | "7" | "30" | "365" | "custom";
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const chunk = 50;

/** Everything chosen here is in the address, so Back and a reload bring the same results. */
export function SearchView({ api, members, pages, address }: { api: CollabApi; members: Workspace["members"]; pages: TreePage[]; address: string }) {
  const nav = useNav(), params = useMemo(() => new URLSearchParams(address.split("?")[1] ?? ""), [address]);
  const q = params.get("q") ?? "", owner = params.get("owner") ?? "", tag = params.get("tag") ?? "", after = params.get("after") ?? "", before = params.get("before") ?? "";
  const age = (params.get("updated") ?? (after || before ? "custom" : "any")) as Ages;
  const [typed, setTyped] = useState(q), [tags, setTags] = useState<{ tag: string }[]>([]);
  const [found, setFound] = useState<{ results: SearchResult[]; total: number } | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0), request = useRef(0);
  function choose(changes: Record<string, string>) {
    const next = new URLSearchParams(new URLSearchParams(window.location.search));
    next.delete("company");
    for (const [key, value] of Object.entries(changes)) if (value) next.set(key, value); else next.delete(key);
    nav.go(`/search${next.size ? `?${next}` : ""}`, { replace: true });
  }
  const latest = useRef(choose); latest.current = choose;
  const sent = useRef(q);
  useEffect(() => { if (typed.trim() === sent.current) return; const timer = window.setTimeout(() => { sent.current = typed.trim(); latest.current({ q: typed.trim() }); }, 220); return () => window.clearTimeout(timer); }, [typed]);
  useEffect(() => { if (q !== sent.current) { sent.current = q; setTyped(q); } }, [q]);
  useEffect(() => { const load = () => void api.tags().then(value => setTags(value.tags)).catch(() => undefined); load(); window.addEventListener(tagsChanged, load); return () => window.removeEventListener(tagsChanged, load); }, [api]);
  const from = age === "custom" ? after : age === "any" ? "" : daysAgo(Number(age));
  // A picked day means that whole day where the person is.
  const filters = { q, ownerId: owner, tag, updatedAfter: from && new Date(`${from}T00:00:00`).toISOString(), updatedBefore: age === "custom" && before ? new Date(`${before}T23:59:59.999`).toISOString() : "" };
  const key = JSON.stringify(filters), filtered = !!(q || owner || tag || from || before);
  async function load(offset: number) {
    const mine = ++request.current;
    setBusy(true); setError("");
    try { const value = await api.search(JSON.parse(key), chunk, offset); if (mine === request.current) setFound(previous => offset && previous ? { total: value.total, results: [...previous.results, ...value.results.filter(row => !previous.results.some(old => old.id === row.id))] } : value); }
    catch (failure) { if (mine === request.current) setError(errorMessage(failure)); }
    finally { if (mine === request.current) setBusy(false); }
  }
  useEffect(() => { void load(0); return () => { request.current++; }; }, [api, key, attempt]);
  const byId = useMemo(() => new Map(pages.map(page => [page.id, page])), [pages]);
  const clear = () => { setTyped(""); sent.current = ""; choose({ q: "", owner: "", tag: "", updated: "", after: "", before: "" }); };
  return <>
    <PageHeading title="Search"/>
    <div data-list-tools="">
      <SearchSelect className="md:w-40" label="Owner" noun="people" value={owner || "any"} options={[{ value: "any", label: "Any owner" }, ...members.map(member => ({ value: member.userId, label: member.name, note: member.email, picture: <InitialsAvatar id={member.userId} name={member.name} size="small"/> }))]} onChange={value => choose({ owner: value === "any" ? "" : value })}/>
      {(tags.length > 0 || tag) && <MultiSelect className="md:w-40" label="Tag" all="All tags" many="tags" options={tags.map(item => ({ value: item.tag, label: item.tag }))} value={tag ? tag.split(",") : []} onChange={value => choose({ tag: value.join(",") })}/>}
      <Select value={age} onValueChange={value => choose(value === "custom" ? { updated: "", after: daysAgo(30), before: today() } : { updated: value === "any" ? "" : value, after: "", before: "" })}>
        <SelectTrigger aria-label="Updated" className="md:w-40"><SelectValue/></SelectTrigger>
        <SelectContent><SelectItem value="any">Any date</SelectItem><SelectItem value="7">Last 7 days</SelectItem><SelectItem value="30">Last 30 days</SelectItem><SelectItem value="365">Last 12 months</SelectItem><SelectItem value="custom">Between two days</SelectItem></SelectContent>
      </Select>
      <ListSearch label="Search in titles and text" placeholder="Search in titles and text" value={typed} autoFocus onChange={setTyped}/>
    </div>
    {age === "custom" && <div className="flex flex-wrap items-center gap-2"><DatePicker label="From" value={after || daysAgo(30)} format={pickedDay} max={before || today()} onChange={value => choose({ updated: "", after: value })}/><span className="text-sm text-muted-foreground">to</span><DatePicker label="To" value={before || today()} format={pickedDay} min={after || undefined} max={today()} onChange={value => choose({ updated: "", before: value })}/></div>}
    {error && <Problem retry={() => setAttempt(value => value + 1)}>{error}</Problem>}
    <TableFrame label="Pages found"><Table aria-busy={busy}>
      <TableHeader><TableRow><TableHead data-list-count="" className={countHead} aria-live="polite">{found ? count(found.total, "page") : "Pages"}</TableHead><TableHead>Owner</TableHead><TableHead>Tags</TableHead><TableHead>Updated</TableHead></TableRow></TableHeader>
      <TableBody>{found?.results.map(page => <TableRow key={page.id}>
        <TableCell className="min-w-64 max-w-xl whitespace-normal"><PageName page={page}/>{pathOf(page.id, byId) && <p data-page-path="">{pathOf(page.id, byId)}</p>}{q && page.snippet && <p className="line-clamp-2 text-sm text-muted-foreground">{page.snippet}</p>}</TableCell>
        <TableCell><Person id={page.ownerId} name={page.ownerName}/></TableCell><TableCell>{page.tags.join(", ") || "—"}</TableCell><TableCell className="whitespace-nowrap">{day(page.updatedAt)}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
      {!found && !error && <LoadingRows label="Searching"/>}
      {found && !found.results.length && !busy && <EmptyState filtered={filtered} icon={<Search/>} title={filtered ? "No pages found" : "No pages yet"} action={filtered && <Button variant="outline" onClick={clear}>Clear filters</Button>}>{filtered ? "Try fewer or other words, or clear the filters." : "Pages you can open will be listed here."}</EmptyState>}
    </TableFrame>
    {found && found.results.length < found.total && <div className="flex flex-wrap items-center gap-3"><Button variant="outline" disabled={busy} onClick={() => void load(found.results.length)}>{busy ? "Loading…" : "Show more"}</Button><span className="text-sm text-muted-foreground" role="status">{found.results.length} of {found.total} shown</span></div>}
  </>;
}

const said: Record<Notification["kind"], (page: ReactNode) => ReactNode> = {
  mention: page => <>mentioned you on {page}</>, comment: page => <>commented on {page}</>,
  access: page => <>changed who can open {page}</>, review_due: page => <>{page} is due for review</>,
};
export function InboxView({ api, feed }: { api: CollabApi; feed: NotificationFeed }) {
  const nav = useNav(), { notifications, unread, busy, error } = useSyncExternalStore(feed.subscribe, feed.getSnapshot), [show, setShow] = useState("all"), [offset, setOffset] = useState(0);
  useEffect(() => { void feed.refresh(); }, [feed]);
  const target = (item: Notification) => `${pagePath(item.pageId!)}${item.threadId ? `?thread=${encodeURIComponent(item.threadId)}` : ""}`;
  const read = (item: Notification) => { if (!item.readAt) void feed.mutate(() => api.markNotificationRead(item.id)); };
  const again = (item: Notification) => void feed.mutate(async () => { const result = await api.retryNotificationEmail(item.id); toast(result.ok ? "Email sent." : result.emailError ?? "The email could not be sent.", { problem: !result.ok }); });
  const rows = (notifications ?? []).filter(item => show === "all" || !item.readAt);
  return <>
    <PageHeading title="Notifications">{!!unread && <Button variant="outline" disabled={busy} onClick={() => void feed.mutate(() => api.markAllNotificationsRead())}>Mark all as read</Button>}</PageHeading>
    <div data-list-tools=""><Select value={show} onValueChange={value => { setShow(value); setOffset(0); }}><SelectTrigger aria-label="Show" className="md:w-40"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="unread">Unread</SelectItem></SelectContent></Select></div>
    {error && <Problem retry={() => void feed.refresh()}>{error}</Problem>}
    <TableFrame label="Notifications"><Table>
      <TableHeader><TableRow><TableHead data-list-count="" className={countHead}>{notifications ? count(rows.length, "notification") : "Notifications"}</TableHead><TableHead>When</TableHead><TableHead className="text-right"><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
      <TableBody>{rows.slice(offset, offset + 25).map(item => <TableRow key={item.id} data-unread={!item.readAt || undefined}>
        <TableCell className="min-w-64 whitespace-normal"><span className="flex items-center gap-3"><InitialsAvatar id={item.actorId} name={item.actorName}/><span>
          {item.pageId ? <Link to={target(item)} onClick={() => read(item)} className={tapSmall}>{item.actorName && item.kind !== "review_due" && <strong>{item.actorName} </strong>}{said[item.kind](<strong>{item.pageIcon && <><PageIcon icon={item.pageIcon}/> </>}{pageTitle(item.pageTitle)}</strong>)}</Link> : <>{item.actorName} {said[item.kind](<strong>a page</strong>)}</>}
          {!item.readAt && <span data-unread-dot=""><span className="sr-only">Unread</span></span>}
          {["failed", "unavailable", "rejected", "expired"].includes(item.emailStatus) && <small className="block text-sm text-muted-foreground">The email about this was not sent.</small>}
        </span></span></TableCell>
        <TableCell className="whitespace-nowrap">{dayTime(item.createdAt)}</TableCell>
        <TableCell data-compact-actions="" className="text-right"><MoreMenu name={pageTitle(item.pageTitle)} items={[!!item.pageId && { label: "Open page", run: () => { read(item); nav.go(target(item)); } }, !item.readAt && { label: "Mark as read", run: () => read(item), disabled: busy }, (item.emailStatus === "failed" || item.emailStatus === "unavailable") && { label: "Send the email again", run: () => again(item), disabled: busy }]}/></TableCell>
      </TableRow>)}</TableBody>
    </Table>
      {!notifications && !error && <LoadingRows label="Loading notifications"/>}
      {notifications && !rows.length && <EmptyState filtered={show !== "all"} icon={<Bell/>} title={show === "all" ? "Nothing new" : "Nothing unread"} action={show !== "all" && <Button variant="outline" onClick={() => setShow("all")}>Show all</Button>}>Mentions, comments, access changes and page reviews appear here.</EmptyState>}
    </TableFrame>
    <Pager offset={offset} size={25} total={rows.length} noun="notifications" onChange={setOffset}/>
  </>;
}

export function ReviewDueView({ api, pages: tree, userId, role }: { api: CollabApi; pages: TreePage[]; userId: string; role?: "admin" | "editor" | "viewer" }) {
  const [mine, setMine] = useState("all"), [rows, setRows] = useRows<ReviewDuePage>(api), [error, setError] = useState(""), [busy, setBusy] = useState(""), [attempt, setAttempt] = useState(0), [query, setQuery] = useState(""), [offset, setOffset] = useState(0);
  useEffect(() => { let active = true; setError(""); api.reviewDue().then(value => { if (active) setRows(value.pages); }).catch(failure => { if (active) setError(errorMessage(failure)); }); return () => { active = false; }; }, [api, attempt]);
  async function mark(page: ReviewDuePage) {
    setBusy(page.id);
    try { await api.markReviewed(page.id); setRows(previous => previous?.filter(row => row.id !== page.id) ?? null); toast(`“${pageTitle(page.title)}” is marked as reviewed.`); }
    catch (failure) { toast(errorMessage(failure), { problem: true }); } finally { setBusy(""); }
  }
  const shown = (rows ?? []).filter(page => (mine === "all" || page.ownerId === userId) && matches(query, page.title, page.ownerName)), filtered = mine !== "all" || !!query;
  return <>
    <PageHeading title="Review due"/>
    <div data-list-tools=""><Select value={mine} onValueChange={value => { setMine(value); setOffset(0); }}><SelectTrigger aria-label="Owner" className="md:w-40"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="all">All owners</SelectItem><SelectItem value="mine">My pages</SelectItem></SelectContent></Select>
      <ListSearch label="Search pages due for review" placeholder="Search pages" value={query} onChange={value => { setQuery(value); setOffset(0); }}/></div>
    {error && <Problem retry={() => setAttempt(value => value + 1)}>{error}</Problem>}
    <TableFrame label="Pages due for review"><Table>
      <TableHeader><TableRow><TableHead data-list-count="" className={countHead}>{rows ? count(shown.length, "page") : "Pages"}</TableHead><TableHead>Owner</TableHead><TableHead>Due</TableHead><TableHead>Last reviewed</TableHead><TableHead className="text-right"><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
      <TableBody>{shown.slice(offset, offset + 25).map(page => <TableRow key={page.id}>
        <TableCell className="min-w-56 whitespace-normal"><PageName page={page}/></TableCell><TableCell><Person id={page.ownerId} name={page.ownerName}/></TableCell>
        <TableCell className="whitespace-nowrap">{day(page.dueAt)}</TableCell><TableCell className="whitespace-nowrap">{page.lastReviewedAt ? day(page.lastReviewedAt) : "—"}</TableCell>
        <TableCell data-compact-actions="" className="text-right">{canReviewPage(tree.find(item => item.id === page.id)?.role ?? "viewer", role, page.ownerId === userId) && <Button variant="outline" size="sm" disabled={busy === page.id} aria-label={`Mark ${pageTitle(page.title)} as reviewed`} onClick={() => void mark(page)}>Mark as reviewed</Button>}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
      {!rows && !error && <LoadingRows label="Loading pages due for review"/>}
      {rows && !shown.length && <EmptyState filtered={filtered} icon={<ClipboardCheck/>} title={filtered ? "No pages found" : "Nothing to review"} action={filtered && <Button variant="outline" onClick={() => { setMine("all"); setQuery(""); }}>Clear filters</Button>}>{filtered ? "Try other words or show all owners." : "Pages with a review date appear here once that day has come."}</EmptyState>}
    </TableFrame>
    <Pager offset={offset} size={25} total={shown.length} noun="pages" onChange={setOffset}/>
  </>;
}

export function ArchiveView({ api, version, onRestore }: { api: PagesApi; version: number; onRestore: (page: ArchivedPage) => Promise<boolean> }) {
  const [rows, setRows] = useRows<ArchivedPage>(api), [error, setError] = useState(""), [busy, setBusy] = useState(""), [attempt, setAttempt] = useState(0), [query, setQuery] = useState(""), [offset, setOffset] = useState(0);
  useEffect(() => { let active = true; setError(""); api.archived().then(value => { if (active) setRows(value.pages); }).catch(failure => { if (active) setError(errorMessage(failure)); }); return () => { active = false; }; }, [api, attempt, version]);
  async function restore(page: ArchivedPage) { setBusy(page.id); if (await onRestore(page)) setRows(previous => previous?.filter(row => row.id !== page.id) ?? null); setBusy(""); }
  const shown = (rows ?? []).filter(page => matches(query, page.title || "Untitled")), filtered = !!query;
  return <>
    <PageHeading title="Archive"/>
    <div data-list-tools=""><ListSearch label="Search archived pages" placeholder="Search pages" value={query} onChange={value => { setQuery(value); setOffset(0); }}/></div>
    {error && <Problem retry={() => setAttempt(value => value + 1)}>{error}</Problem>}
    <TableFrame label="Archived pages"><Table>
      <TableHeader><TableRow><TableHead data-list-count="" className={countHead}>{rows ? count(shown.length, "page") : "Pages"}</TableHead><TableHead>Archived</TableHead><TableHead className="text-right"><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
      <TableBody>{shown.slice(offset, offset + 25).map(page => <TableRow key={page.id}>
        <TableCell className="min-w-56 font-medium whitespace-normal"><span data-page-name=""><PageIcon icon={page.icon}/>{pageTitle(page.title)}</span></TableCell><TableCell className="whitespace-nowrap">{day(page.archivedAt)}</TableCell>
        <TableCell data-compact-actions="" className="text-right"><Button variant="outline" size="sm" disabled={busy === page.id} aria-label={`Restore ${pageTitle(page.title)}`} onClick={() => void restore(page)}>Restore</Button></TableCell>
      </TableRow>)}</TableBody>
    </Table>
      {!rows && !error && <LoadingRows label="Loading archived pages"/>}
      {rows && !shown.length && <EmptyState filtered={filtered} icon={<Archive/>} title={filtered ? "No pages found" : "The archive is empty"} action={filtered && <Button variant="outline" onClick={() => { setQuery(""); }}>Clear filters</Button>}>{filtered ? "Try other words." : "Pages you archive wait here with their subpages until you restore them."}</EmptyState>}
    </TableFrame>
    <Pager offset={offset} size={25} total={shown.length} noun="pages" onChange={setOffset}/>
  </>;
}
