import { useState } from "react";
import { ChevronRight, Ellipsis, FileText, Lock, Plus } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { PageLink, TreePage } from "./pagesApi";
import { visiblePageTreeActions, type TreeAction } from "./pageActions";
import { Link, pagePath } from "./nav";
import { pageTitle } from "./shell";

export type { TreeAction } from "./pageActions";
export type SpaceRef = { id: string | null; name: string; restricted?: boolean };
// Children are keyed by parent id; top-level pages by "space:<id>" ("space:" is the company space).
export const rootKey = (spaceId: string | null) => `space:${spaceId ?? ""}`;
export function childrenMap(pages: TreePage[]) {
  const map = new Map<string, TreePage[]>();
  for (const page of pages) {
    const key = page.parentId ?? rootKey(page.spaceId);
    const list = map.get(key);
    if (list) list.push(page); else map.set(key, [page]);
  }
  return map;
}

type TreeProps = { children: Map<string, TreePage[]>; currentId: string | null; expanded: Set<string>; busy: boolean; canCreate: boolean; close: () => void; onToggle: (key: string) => void; onAction: (action: TreeAction, page: TreePage) => void };
const step = 25;
const OnlySome = ({ what }: { what: string }) => <span data-tree-lock="" title={`Only some people can open this ${what}`}><Lock aria-hidden="true"/><span className="sr-only">, only some people can open it</span></span>;

function Pages({ pages, depth, props }: { pages: TreePage[]; depth: number; props: TreeProps }) {
  const [more, setMore] = useState(step), current = pages.findIndex(page => page.id === props.currentId), shown = Math.max(more, current + 1);
  return <ul data-tree="">
    {pages.slice(0, shown).map((page, index) => <PageItem key={page.id} page={page} siblings={pages} index={index} depth={depth} props={props}/>)}
    {pages.length > shown && <li><button type="button" data-tree-more="" style={{ paddingLeft: 32 + depth * 14 }} onClick={() => setMore(shown + step * 2)}>Show more ({pages.length - shown})</button></li>}
  </ul>;
}

// Row buttons stay enabled while other work runs (a disabled button swallows clicks); the workspace ignores repeat creates itself.
function PageItem({ page, siblings, index, depth, props }: { page: TreePage; siblings: TreePage[]; index: number; depth: number; props: TreeProps }) {
  const kids = props.children.get(page.id) ?? [], open = props.expanded.has(page.id), actions = visiblePageTreeActions(page.role), title = pageTitle(page.title);
  const act = (action: TreeAction) => { if (action !== "up" && action !== "down" && action !== "duplicate") props.close(); props.onAction(action, page); };
  return <li>
    <div data-tree-row="">
      <Link to={pagePath(page.id)} data-tree-link="" style={{ paddingLeft: 32 + depth * 14 }} aria-current={props.currentId === page.id ? "page" : undefined} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) props.close(); }}><span title={title}>{title}</span>{!page.inherits && <OnlySome what="page"/>}</Link>
      {kids.length ? <button type="button" data-tree-toggle="" style={{ left: 6 + depth * 14 }} aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${title}`} onClick={() => props.onToggle(page.id)}><ChevronRight aria-hidden="true"/></button>
        : <span data-tree-toggle="" style={{ left: 6 + depth * 14 }} aria-hidden="true"><FileText/></span>}
      <span data-tree-actions="">
        {actions.includes("subpage") && <button type="button" aria-label={`Add a subpage to ${title}`} title="Add a subpage" aria-busy={props.busy || undefined} onClick={() => act("subpage")}><Plus aria-hidden="true"/></button>}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild><button type="button" aria-label={`More actions for ${title}`} title="More actions"><Ellipsis aria-hidden="true"/></button></DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={() => act("open")}>Open</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => act("share")}>{actions.includes("rename") ? "Share" : "Who can open it"}</DropdownMenuItem>
            {actions.includes("subpage") && <DropdownMenuItem onSelect={() => act("subpage")}>Add a subpage</DropdownMenuItem>}
            {actions.includes("rename") && <DropdownMenuItem onSelect={() => act("rename")}>Rename</DropdownMenuItem>}
            {actions.includes("duplicate") && <DropdownMenuItem onSelect={() => act("duplicate")}>Duplicate</DropdownMenuItem>}
            {actions.includes("move") && <><DropdownMenuSeparator/>
              <DropdownMenuItem onSelect={() => act("move")}>Move to…</DropdownMenuItem>
              <DropdownMenuItem disabled={index === 0} onSelect={() => act("up")}>Move up</DropdownMenuItem>
              <DropdownMenuItem disabled={index === siblings.length - 1} onSelect={() => act("down")}>Move down</DropdownMenuItem>
              <DropdownMenuSeparator/>
              <DropdownMenuItem onSelect={() => act("archive")}>Archive</DropdownMenuItem></>}
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </div>
    {open && kids.length > 0 && <Pages pages={kids} depth={depth + 1} props={props}/>}
  </li>;
}

export function Favorites({ pages, currentId, close }: { pages: PageLink[]; currentId: string | null; close: () => void }) {
  if (!pages.length) return null;
  return <section aria-label="Favorites"><p data-side-caption="">Favorites</p>
    <ul data-tree="">{pages.map(page => <li key={page.id}><div data-tree-row="" data-plain=""><Link to={pagePath(page.id)} data-tree-link="" style={{ paddingLeft: 32 }} aria-current={currentId === page.id ? "page" : undefined} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) close(); }}><span title={pageTitle(page.title)}>{pageTitle(page.title)}</span></Link><span data-tree-toggle="" style={{ left: 6 }} aria-hidden="true"><FileText/></span></div></li>)}</ul>
  </section>;
}

export function SpaceTree({ space, onCreate, onPermissions, onManage, ...props }: TreeProps & { space: SpaceRef; onCreate: (spaceId: string | null) => void; onPermissions: () => void; onManage?: () => void }) {
  const key = rootKey(space.id), pages = props.children.get(key) ?? [], open = !props.expanded.has(`collapsed:${key}`);
  return <section aria-label={space.name}>
    <div data-tree-row="" data-space="">
      <button type="button" data-tree-link="" aria-expanded={open} onClick={() => props.onToggle(`collapsed:${key}`)}><span title={space.name}>{space.name}</span>{space.restricted && <OnlySome what="space"/>}<ChevronRight aria-hidden="true"/></button>
      <span data-tree-actions="">
        {props.canCreate && <button type="button" aria-label={`New page in ${space.name}`} title="New page" aria-busy={props.busy || undefined} onClick={() => { props.close(); onCreate(space.id); }}><Plus aria-hidden="true"/></button>}
        {space.id && <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild><button type="button" aria-label={`More actions for ${space.name}`} title="More actions"><Ellipsis aria-hidden="true"/></button></DropdownMenuTrigger>
          <DropdownMenuContent align="start"><DropdownMenuItem onSelect={() => { props.close(); onPermissions(); }}>Who can open it</DropdownMenuItem>{onManage && <DropdownMenuItem onSelect={() => { props.close(); onManage(); }}>Manage spaces</DropdownMenuItem>}</DropdownMenuContent>
        </DropdownMenu>}
      </span>
    </div>
    {open && (pages.length ? <Pages pages={pages} depth={0} props={props}/> : <p data-tree-empty="">No pages yet</p>)}
  </section>;
}
