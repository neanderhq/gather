import { and, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { Database, Transaction } from "./database.ts";
import { groupMembers, memberships, pageGrants, pages, spaces } from "./schema.ts";

// Server-side page authorization. Every query is scoped by companyId, so ids from the browser can never reach another company.
export type PageRole = "editor" | "commenter" | "viewer";
type Db = Database | Transaction;
type PageNode = { id: string; parentId: string | null; spaceId: string | null; inherits: boolean; archivedRootId: string | null };
const rank: Record<PageRole, number> = { viewer: 1, commenter: 2, editor: 3 };
export const maxDepth = 512;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What someone is in a workspace. A guest is there only for the pages shared with them; "everyone in the workspace" never means guests. */
export type Standing = "admin" | "editor" | "viewer" | "guest";
export const inWorkspace = inArray(memberships.status, ["active", "guest"]);
const higher = (left: PageRole | null, right: PageRole | null) => !left || right && rank[right] > rank[left] ? right : left;
export const atLeast = (role: PageRole | null, need: PageRole) => !!role && rank[role] >= rank[need];

function capRole(role: PageRole | null, standing: string): PageRole | null {
  return role && standing === "viewer" ? "viewer" : role;
}

export async function activeMember(db: Db, companyId: string, userId: string): Promise<{ role: Standing } | null> {
  const [membership] = await db.select({ role: memberships.role, status: memberships.status }).from(memberships)
    .where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), inWorkspace));
  return membership ? { role: membership.status === "guest" ? "guest" : membership.role } : null;
}

export type AccessPage = PageNode;
type AccessGrant = Pick<typeof pageGrants.$inferSelect, "pageId" | "spaceId" | "principalType" | "principalId" | "role" | "additional">;
// The access rule, evaluated in memory. From the page upwards: people added to a page on the way count, the nearest page with
// a list of its own decides and ends the walk, and at the top it is the workspace. The highest role wins.
export function accessReader(nodes: Map<string, PageNode>, grants: AccessGrant[]) {
  const byPage = new Map<string, AccessGrant[]>(), bySpace = new Map<string, AccessGrant[]>();
  for (const grant of grants) { const map = grant.pageId ? byPage : bySpace, key = (grant.pageId ?? grant.spaceId)!; map.set(key, [...map.get(key) ?? [], grant]); }
  return (id: string, person: { userId: string; standing: Standing; groups: Set<string> }): PageRole | null => {
    let current = nodes.get(id), role: PageRole | null = null;
    if (!current || current.archivedRootId) return null;
    if (person.standing === "admin") return "editor";
    const own = (list: AccessGrant[] = []) => { for (const grant of list) if (grant.principalType === "user" ? grant.principalId === person.userId : person.groups.has(grant.principalId)) role = higher(role, grant.role); };
    const seen = new Set<string>();
    while (current && !seen.has(current.id) && seen.size < maxDepth) {
      seen.add(current.id);
      const list = byPage.get(current.id) ?? [];
      if (!current.inherits) { own(list); return capRole(role, person.standing); }
      own(list.filter(grant => grant.additional));
      if (!current.parentId) {
        const chosen = current.spaceId ? bySpace.get(current.spaceId) ?? [] : [];
        if (person.standing !== "guest") { if (chosen.length) own(chosen); else role = "editor"; }
        return capRole(role, person.standing);
      }
      current = nodes.get(current.parentId);
    }
    // Broken or cyclic chains fail closed.
    return null;
  };
}

async function loadPage(db: Db, companyId: string, pageId: string): Promise<PageNode | null> {
  if (!uuidPattern.test(pageId)) return null;
  const [page] = await db.select({ id: pages.id, parentId: pages.parentId, spaceId: pages.spaceId, inherits: pages.inherits, archivedRootId: pages.archivedRootId })
    .from(pages).where(and(eq(pages.companyId, companyId), eq(pages.id, pageId)));
  return page ?? null;
}

// Grants on one target: user grants plus grants to the user's groups in this company; the highest role wins.
async function explicitRole(db: Db, companyId: string, userId: string, target: SQL) {
  const grants = await db.select({ principalType: pageGrants.principalType, principalId: pageGrants.principalId, role: pageGrants.role })
    .from(pageGrants).where(and(eq(pageGrants.companyId, companyId), target));
  if (!grants.length) return { hasGrants: false, role: null };
  const groupIds = new Set((await db.select({ groupId: groupMembers.groupId }).from(groupMembers)
    .where(and(eq(groupMembers.companyId, companyId), eq(groupMembers.userId, userId)))).map(row => row.groupId));
  let role: PageRole | null = null;
  for (const grant of grants) if (grant.principalType === "user" ? grant.principalId === userId : groupIds.has(grant.principalId)) role = higher(role, grant.role);
  return { hasGrants: true, role };
}

// A page at the top is open to every active member. `spaceId` is left from the former team spaces: where a page at the top
// still names one, the people and groups that space was limited to keep deciding.
async function spaceRoleFor(db: Db, companyId: string, userId: string, spaceId: string | null): Promise<PageRole | null> {
  if (!spaceId) return "editor";
  const access = await explicitRole(db, companyId, userId, eq(pageGrants.spaceId, spaceId));
  return access.hasGrants ? access.role : "editor";
}

// The same walk as accessReader for one page, ignoring archive state. Broken or cyclic chains fail closed.
async function treeRole(db: Db, companyId: string, userId: string, pageId: string, standing: Standing): Promise<PageRole | null> {
  const seen = new Set<string>();
  let current = await loadPage(db, companyId, pageId), role: PageRole | null = null;
  while (current) {
    if (seen.has(current.id) || seen.size >= maxDepth) return null;
    seen.add(current.id);
    role = higher(role, (await explicitRole(db, companyId, userId, current.inherits ? and(eq(pageGrants.pageId, current.id), eq(pageGrants.additional, true))! : eq(pageGrants.pageId, current.id))).role);
    if (!current.inherits) return role;
    if (!current.parentId) return standing === "guest" ? role : higher(role, await spaceRoleFor(db, companyId, userId, current.spaceId));
    current = await loadPage(db, companyId, current.parentId);
  }
  return null;
}

// Archived pages give no access at all; use canRestore for the trash.
export async function effectiveRole(db: Db, companyId: string, userId: string, pageId: string): Promise<PageRole | null> {
  const membership = await activeMember(db, companyId, userId);
  if (!membership) return null;
  const page = await loadPage(db, companyId, pageId);
  if (!page || page.archivedRootId) return null;
  if (membership.role === "admin") return "editor";
  return capRole(await treeRole(db, companyId, userId, page.id, membership.role), membership.role);
}

// Restoring an archived page needs editor access at the page that was archived (the root of the archived subtree).
export async function canRestore(db: Db, companyId: string, userId: string, pageId: string): Promise<boolean> {
  const membership = await activeMember(db, companyId, userId);
  if (!membership || membership.role === "guest") return false;
  const page = await loadPage(db, companyId, pageId);
  if (!page?.archivedRootId) return false;
  if (membership.role === "admin") return true;
  return capRole(await treeRole(db, companyId, userId, page.archivedRootId, membership.role), membership.role) === "editor";
}

// True when making newParentId the parent of pageId would put the page under itself or one of its descendants.
// Broken or overly deep chains also count as loops so callers fail closed.
export async function wouldCreateLoop(db: Db, companyId: string, pageId: string, newParentId: string | null): Promise<boolean> {
  const seen = new Set<string>();
  let ancestor = newParentId ? await loadPage(db, companyId, newParentId) : null;
  if (newParentId && !ancestor) return true;
  while (ancestor) {
    if (ancestor.id === pageId || seen.has(ancestor.id) || seen.size >= maxDepth) return true;
    seen.add(ancestor.id);
    if (!ancestor.parentId) return false;
    ancestor = await loadPage(db, companyId, ancestor.parentId);
    if (!ancestor) return true;
  }
  return false;
}

export async function spaceRole(db: Db, companyId: string, userId: string, spaceId: string | null): Promise<PageRole | null> {
  const membership = await activeMember(db, companyId, userId);
  if (!membership || membership.role === "guest") return null;
  if (spaceId) {
    const [space] = await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.companyId, companyId), eq(spaces.id, spaceId), isNull(spaces.archivedAt)));
    if (!space) return null;
  }
  return membership.role === "admin" ? "editor" : capRole(await spaceRoleFor(db, companyId, userId, spaceId), membership.role);
}

// Batch form of effectiveRole for lists (sidebar, favorites, recents, duplicate): same rules, evaluated in memory
// from one read of the company's pages and grants. Only active pages the user can at least view are returned.
export async function visibleRoles(db: Db, companyId: string, userId: string): Promise<Map<string, PageRole>> {
  const roles = new Map<string, PageRole>();
  const membership = await activeMember(db, companyId, userId);
  if (!membership) return roles;
  const nodes = await db.select({ id: pages.id, parentId: pages.parentId, spaceId: pages.spaceId, inherits: pages.inherits, archivedRootId: pages.archivedRootId })
    .from(pages).where(eq(pages.companyId, companyId));
  const grants = await db.select().from(pageGrants).where(eq(pageGrants.companyId, companyId));
  const groupIds = new Set((await db.select({ groupId: groupMembers.groupId }).from(groupMembers)
    .where(and(eq(groupMembers.companyId, companyId), eq(groupMembers.userId, userId)))).map(row => row.groupId));
  const roleOf = accessReader(new Map(nodes.map(node => [node.id, node])), grants), person = { userId, standing: membership.role, groups: groupIds };
  for (const node of nodes) { const role = roleOf(node.id, person); if (role) roles.set(node.id, role); }
  return roles;
}

export type MoveCheck = { ok: true } | { ok: false; reason: string };

// Moving needs editor access to the page and to the destination, which must be in the same company and not inside the page itself.
// A move only changes the parent: the page keeps its own explicit settings and restricted descendants stay restricted.
export async function canMove(db: Db, companyId: string, userId: string, pageId: string, target: { parentId: string | null; spaceId: string | null }): Promise<MoveCheck> {
  const page = await loadPage(db, companyId, pageId);
  if (!page || page.archivedRootId) return { ok: false, reason: "Page not found." };
  if (await effectiveRole(db, companyId, userId, pageId) !== "editor") return { ok: false, reason: "You need edit access to move this page." };
  if (!target.parentId) {
    return await spaceRole(db, companyId, userId, target.spaceId) === "editor" ? { ok: true } : { ok: false, reason: "You need edit access to the place you move it to." };
  }
  if (target.parentId === pageId) return { ok: false, reason: "A page cannot be moved into itself." };
  const parent = await loadPage(db, companyId, target.parentId);
  if (!parent || parent.archivedRootId) return { ok: false, reason: "Destination page not found." };
  if (await wouldCreateLoop(db, companyId, pageId, parent.id)) return { ok: false, reason: "A page cannot be moved into one of its own subpages." };
  if (await effectiveRole(db, companyId, userId, parent.id) !== "editor") return { ok: false, reason: "You need edit access to the destination page." };
  return { ok: true };
}
