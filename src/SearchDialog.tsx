import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { FileText, ListFilter, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { CollabApi, SearchResult } from "./collabApi";
import { Problem } from "./controls";
import { Link, pagePath, useNav } from "./nav";
import type { PageLink, PagesApi, TreePage } from "./pagesApi";
import type { SpaceRef } from "./PageTree";
import { day, EmptyState, errorMessage, LoadingRows, pageTitle, tapIcon } from "./shell";

const most = 20, recentCount = 8;
const time = (value: string) => new Date(value).toDateString() === new Date().toDateString() ? new Date(value).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : day(value);

/** The words of the search, marked where they stand in a text. */
function Marked({ text, query }: { text: string; query: string }): ReactNode {
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].sort((left, right) => right.length - left.length);
  if (!words.length) return text;
  const parts = text.split(new RegExp(`(${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi"));
  return parts.map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part);
}

/** Search over the current workspace, in a window over the page: the pages opened last, and results while typing. */
export function SearchDialog({ api, pagesApi, spaces, pages, recent, close }: { api: CollabApi; pagesApi: PagesApi; spaces: SpaceRef[]; pages: TreePage[]; recent: PageLink[]; close: () => void }) {
  const nav = useNav(), [typed, setTyped] = useState(""), query = typed.replace(/\s+/g, " ").trim();
  const [visited, setVisited] = useState(recent), [found, setFound] = useState<{ query: string; results: SearchResult[]; total: number } | null>(null), [error, setError] = useState(""), [attempt, setAttempt] = useState(0), [chosen, setChosen] = useState<number | null>(null), [asked, setAsked] = useState(recent.length > 0);
  const request = useRef(0), waiting = useRef(false), field = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(pages.map(page => [page.id, page])), [pages]);
  const place = (id: string, spaceId: string | null, spaceName?: string | null) => {
    const above: string[] = [];
    for (let next = byId.get(byId.get(id)?.parentId ?? ""); next && above.length < 20; next = byId.get(next.parentId ?? "")) above.unshift(pageTitle(next.title));
    return [spaceName ?? spaces.find(space => space.id === spaceId)?.name ?? spaces[0]?.name, ...above].filter(Boolean).join(" / ");
  };
  // Asked again each time the window opens, so a page this person may no longer open is not offered.
  useEffect(() => { let on = true; pagesApi.recent().then(value => { if (on) setVisited(value.pages); }).catch(() => undefined).finally(() => { if (on) setAsked(true); }); return () => { on = false; }; }, [pagesApi]);
  useEffect(() => {
    const mine = ++request.current;
    setError("");
    if (!query) { setFound(null); return; }
    const timer = window.setTimeout(() => {
      api.search({ q: query }, most).then(value => { if (mine === request.current) { setFound({ query, results: value.results, total: value.total }); setChosen(null); } })
        .catch(failure => { if (mine === request.current) { waiting.current = false; setError(errorMessage(failure)); } });
    }, attempt ? 0 : 180);
    return () => window.clearTimeout(timer);
  }, [api, query, attempt]);
  // Enter pressed before the answer was there opens the first result as soon as it is.
  useEffect(() => { if (waiting.current && found?.query === query) { waiting.current = false; if (found.results.length) open(0, false); } }, [found]);
  const all = `/search${query ? `?q=${encodeURIComponent(query)}` : ""}`;
  const rows = query ? (found?.results ?? []).map(page => ({ id: page.id, title: page.title, place: place(page.id, page.spaceId, page.spaceName), when: page.updatedAt, text: page.snippet }))
    : visited.slice(0, recentCount).map(page => ({ id: page.id, title: page.title, place: place(page.id, page.spaceId), when: page.visitedAt, text: "" }));
  const targets = [...(error && query ? [] : rows.map(row => pagePath(row.id))), all];
  // The first page is ready for Enter. Without one, nothing is chosen until an arrow key is pressed.
  const active = chosen ?? (targets.length > 1 ? 0 : -1);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [active]);
  function open(index: number, newTab: boolean) {
    const target = targets[index];
    if (!target) return;
    if (newTab) { window.open(nav.href(target), "_blank", "noopener"); return; }
    close(); nav.go(target);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setChosen(event.key === "ArrowDown" ? (active + 1) % targets.length : (Math.max(active, 0) + targets.length - 1) % targets.length); }
    else if (event.key === "Enter") {
      event.preventDefault();
      if (query && !error && found?.query !== query) waiting.current = !(event.metaKey || event.ctrlKey);
      else open(active, event.metaKey || event.ctrlKey);
    }
  }
  const option = (index: number) => ({ id: `search-option-${index}`, role: "option", tabIndex: -1, "aria-selected": index === active, onMouseMove: () => { if (index !== active) setChosen(index); } });
  return <Dialog open onOpenChange={value => { if (!value) close(); }}>
    <DialogContent data-search-window="" data-motion="dialog" showCloseButton={false} onOpenAutoFocus={event => { event.preventDefault(); field.current?.focus(); }}>
      <DialogTitle className="sr-only">Search</DialogTitle><DialogDescription className="sr-only">Search the titles and the text of all pages you can open in this workspace.</DialogDescription>
      <div data-search-head=""><Search aria-hidden="true"/>
        <input ref={field} type="text" role="combobox" enterKeyHint="search" aria-label="Search pages" aria-expanded="true" aria-controls="search-options" aria-activedescendant={active < 0 ? undefined : `search-option-${active}`} aria-autocomplete="list" autoComplete="off" autoCorrect="off" spellCheck={false}
          placeholder="Search pages" maxLength={200} value={typed} onKeyDown={onKeyDown} onChange={event => { waiting.current = false; setTyped(event.target.value); setChosen(null); setAttempt(0); }}/>
        <Button type="button" variant="ghost" size="icon-sm" className={tapIcon} aria-label="Close search" onClick={close}><X aria-hidden="true"/></Button>
      </div>
      <div ref={list} data-search-body="" id="search-options" role="listbox" aria-label={query ? "Pages found" : "Recent pages"} aria-busy={!!query && !error && found?.query !== query}>
        {!query && rows.length > 0 && <p data-search-caption="" role="presentation">Recent</p>}
        {error && query ? <Problem retry={() => setAttempt(value => value + 1)}>{error}</Problem>
          : rows.map((row, index) => <Link key={row.id} to={pagePath(row.id)} data-search-row="" {...option(index)} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) close(); }}>
            <FileText aria-hidden="true"/>
            <span data-search-words=""><span data-search-title=""><Marked text={pageTitle(row.title)} query={query}/></span>{row.text && <span data-search-text=""><Marked text={row.text} query={query}/></span>}<small>{row.place}</small></span>
            {row.when && <time dateTime={row.when}>{time(row.when)}</time>}
          </Link>)}
        {!query && !rows.length && !asked && <LoadingRows rows={4} label="Loading recent pages"/>}
        {!query && !rows.length && asked && <EmptyState icon={<FileText/>} title="No recent pages yet">Pages you open are listed here, so you can come back to them quickly.</EmptyState>}
        {query && !error && !found && <LoadingRows rows={4} label="Searching"/>}
        {query && !error && found && !rows.length && <EmptyState filtered icon={<Search/>} title="No pages found">Nothing matches “{found.query}”. Try fewer or other words.</EmptyState>}
      </div>
      <div data-search-foot=""><Link to={all} data-search-row="" {...option(targets.length - 1)} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) close(); }}>
        <ListFilter aria-hidden="true"/><span data-search-words="">{query && found && !error ? `Show all ${found.total === 1 ? "results" : `${found.total} results`} with filters` : "Search with filters"}</span>
      </Link></div>
      <span role="status" className="sr-only">{query && found?.query === query ? `${found.total} ${found.total === 1 ? "page" : "pages"} found` : ""}</span>
    </DialogContent>
  </Dialog>;
}
