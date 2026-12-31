import { useRef, useState, type CSSProperties } from "react";
import { ChevronRight, Ellipsis, Lock, Plus } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { PageLink, TreePage } from "./pagesApi";
import { visiblePageTreeActions, type TreeAction } from "./pageActions";
import { Link, pagePath, useNav } from "./nav";
import { PageIcon } from "./page-icon";
import { pageTitle } from "./shell";

export type { TreeAction } from "./pageActions";
/** The pages below each page. Those at the top have no parent. */
export const top = "";
export function childrenMap(pages: TreePage[]) {
  const map = new Map<string, TreePage[]>();
  for (const page of pages) {
    const list = map.get(page.parentId ?? top);
    if (list) list.push(page); else map.set(page.parentId ?? top, [page]);
  }
  return map;
}

type TreeProps = { children: Map<string, TreePage[]>; currentId: string | null; expanded: Set<string>; busy: boolean; close: () => void; onToggle: (key: string) => void; onAction: (action: TreeAction, page: TreePage, at?: HTMLElement | null) => void };
const step = 25;
const OnlySome = () => <span data-tree-lock="" title="Only some people can open this page"><Lock aria-hidden="true"/><span className="sr-only">, only some people can open it</span></span>;

function Pages({ pages, depth, props }: { pages: TreePage[]; depth: number; props: TreeProps }) {
  const [more, setMore] = useState(step), current = pages.findIndex(page => page.id === props.currentId), shown = Math.max(more, current + 1);
  return <ul data-tree="">
    {pages.slice(0, shown).map(page => <PageItem key={page.id} page={page} siblings={pages.filter(item => !item.outside)} depth={depth} props={props}/>)}
    {pages.length > shown && <li><button type="button" data-tree-more="" style={{ paddingLeft: 32 + depth * 14 }} onClick={() => setMore(shown + step * 2)}>Show more ({pages.length - shown})</button></li>}
  </ul>;
}

/** Everything one can do with a page, behind three dots: in the side panel and on the cards of Home. */
export function PageMenu({ page, siblings, align = "start", act }: { page: TreePage; siblings: TreePage[]; align?: "start" | "end"; act: (action: TreeAction, at?: HTMLElement | null) => void }) {
  const actions = visiblePageTreeActions(page.role, useNav().guest), title = pageTitle(page.title), index = siblings.indexOf(page), button = useRef<HTMLButtonElement>(null);
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild><button ref={button} type="button" data-page-menu="" aria-label={`More actions for ${title}`} data-hint="More"><Ellipsis aria-hidden="true"/></button></DropdownMenuTrigger>
    <DropdownMenuContent align={align}>
      <DropdownMenuItem onSelect={() => act("open")}>Open</DropdownMenuItem>
      {actions.includes("share") && <DropdownMenuItem onSelect={() => act("share", button.current)}>{actions.includes("rename") ? "Share" : "Who can open it"}</DropdownMenuItem>}
      {actions.includes("subpage") && <DropdownMenuItem onSelect={() => act("subpage")}>Add a subpage</DropdownMenuItem>}
      {actions.includes("rename") && <DropdownMenuItem onSelect={() => act("rename")}>Rename</DropdownMenuItem>}
      {actions.includes("duplicate") && <DropdownMenuItem onSelect={() => act("duplicate")}>Duplicate</DropdownMenuItem>}
      {actions.includes("move") && <><DropdownMenuSeparator/>
        <DropdownMenuItem onSelect={() => act("move")}>Move to…</DropdownMenuItem>
        <DropdownMenuItem disabled={index <= 0} onSelect={() => act("up")}>Move up</DropdownMenuItem>
        <DropdownMenuItem disabled={index < 0 || index === siblings.length - 1} onSelect={() => act("down")}>Move down</DropdownMenuItem>
        <DropdownMenuSeparator/>
        <DropdownMenuItem onSelect={() => act("archive")}>Archive</DropdownMenuItem></>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

// Row buttons stay enabled while other work runs (a disabled button swallows clicks); the workspace ignores repeat creates itself.
function PageItem({ page, siblings, depth, props }: { page: TreePage; siblings: TreePage[]; depth: number; props: TreeProps }) {
  const kids = props.children.get(page.id) ?? [], open = props.expanded.has(page.id), actions = visiblePageTreeActions(page.role, useNav().guest), title = pageTitle(page.title);
  const act = (action: TreeAction, at?: HTMLElement | null) => { if (action !== "up" && action !== "down" && action !== "duplicate") props.close(); props.onAction(action, page, at); };
  return <li>
    <div data-tree-row="" data-parent={kids.length ? "" : undefined} style={{ "--indent": `${depth * 14}px` } as CSSProperties}>
      <Link to={pagePath(page.id)} data-tree-link="" aria-current={props.currentId === page.id ? "page" : undefined} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) props.close(); }}><span title={title}>{title}</span>{!page.inherits && <OnlySome/>}</Link>
      <span data-tree-sign="" aria-hidden="true"><PageIcon icon={page.icon}/></span>
      {kids.length > 0 && <button type="button" data-tree-toggle="" data-hint={open ? "Collapse" : "Expand"} aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${title}`} onClick={() => props.onToggle(page.id)}><ChevronRight aria-hidden="true"/></button>}
      <span data-tree-actions="">
        {actions.includes("subpage") && <button type="button" aria-label={`Add a subpage to ${title}`} data-hint="Add a subpage" aria-busy={props.busy || undefined} onClick={() => act("subpage")}><Plus aria-hidden="true"/></button>}
        <PageMenu page={page} siblings={siblings} act={act}/>
      </span>
    </div>
    {open && kids.length > 0 && <Pages pages={kids} depth={depth + 1} props={props}/>}
  </li>;
}

export function Favorites({ pages, currentId, close }: { pages: PageLink[]; currentId: string | null; close: () => void }) {
  if (!pages.length) return null;
  return <section aria-label="Favorites"><p data-side-caption="">Favorites</p>
    <ul data-tree="">{pages.map(page => <li key={page.id}><div data-tree-row="" data-plain=""><Link to={pagePath(page.id)} data-tree-link="" aria-current={currentId === page.id ? "page" : undefined} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) close(); }}><span title={pageTitle(page.title)}>{pageTitle(page.title)}</span></Link><span data-tree-sign="" aria-hidden="true"><PageIcon icon={page.icon}/></span></div></li>)}</ul>
  </section>;
}

/** All pages of the workspace, from the main pages down. */
export function PageTree({ onCreate, ...props }: TreeProps & { /** Missing for people who can't add a page here. */ onCreate?: () => void }) {
  const pages = props.children.get(top) ?? [];
  return <section aria-label="Pages">
    <div data-tree-head=""><p data-side-caption="">Pages</p>{onCreate && <button type="button" aria-label="New page" aria-busy={props.busy || undefined} onClick={() => { props.close(); onCreate(); }}><Plus aria-hidden="true"/></button>}</div>
    {pages.length ? <Pages pages={pages} depth={0} props={props}/> : <p data-tree-empty="">{onCreate ? "Write your first page with the plus." : "Pages shared with you appear here."}</p>}
  </section>;
}
