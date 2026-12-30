import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Database, Transaction } from "./database.ts";
import { companies, groupMembers, memberships, pageGrants, pages, user } from "./schema.ts";
import { accessReader, inWorkspace, type AccessPage, type PageRole } from "./permissions.ts";

type Db = Database | Transaction;

export async function lockSharing(db: Db, companyId: string) {
  await db.select({ companyId: companies.companyId }).from(companies).where(eq(companies.companyId, companyId)).for("update");
}

export type AccessChange = { parentId: string | null; spaceId: string | null } | { inherits: boolean; grants: { principalType: "user" | "group"; principalId: string; role: PageRole }[] };
export type Affected = { id: string; name: string; guest: boolean };

/** Who can open the page and the pages inside it before and after a change: a move, or another choice of people. */
export async function accessImpact(db: Db, companyId: string, pageId: string, change: AccessChange) {
  const nodes: AccessPage[] = await db.select({ id: pages.id, parentId: pages.parentId, spaceId: pages.spaceId, inherits: pages.inherits, archivedRootId: pages.archivedRootId }).from(pages).where(eq(pages.companyId, companyId));
  const grants = await db.select().from(pageGrants).where(eq(pageGrants.companyId, companyId));
  const members = await db.select({ userId: memberships.userId, role: memberships.role, status: memberships.status, name: user.name }).from(memberships).innerJoin(user, eq(user.id, memberships.userId))
    .where(and(eq(memberships.companyId, companyId), inWorkspace));
  const links = await db.select().from(groupMembers).where(eq(groupMembers.companyId, companyId));
  const affected = new Set([pageId]);
  for (let previous = 0; previous !== affected.size;) {
    previous = affected.size;
    for (const node of nodes) if (node.parentId && affected.has(node.parentId)) affected.add(node.id);
  }
  const moving = "parentId" in change;
  const changed = nodes.map(node => moving
    ? affected.has(node.id) ? { ...node, spaceId: change.spaceId, ...node.id === pageId ? { parentId: change.parentId } : {} } : node
    : node.id === pageId ? { ...node, inherits: change.inherits } : node);
  const given = moving ? grants : [...grants.filter(grant => grant.pageId !== pageId), ...change.grants.map(grant => ({ ...grant, pageId, spaceId: null, additional: change.inherits }))];
  const map = (list: AccessPage[]) => new Map(list.map(node => [node.id, node]));
  const before = accessReader(map(nodes), grants), after = accessReader(map(changed), given);
  const people = members.sort((left, right) => left.userId < right.userId ? -1 : 1).map(member => ({ userId: member.userId, name: member.name, standing: member.status === "guest" ? "guest" as const : member.role, groups: new Set(links.filter(link => link.userId === member.userId).map(link => link.groupId)) }));
  const audience = [...affected].sort().flatMap(id => people.map(person => [id, person.userId, before(id, person), after(id, person)] as const));
  const token = createHash("sha256").update(JSON.stringify({ companyId, pageId, target: moving ? { parentId: change.parentId, spaceId: change.spaceId } : null, audience })).digest("hex");
  // One entry for each person: losing a page counts before getting one, and both before another role.
  const gains: Affected[] = [], loses: Affected[] = [], differs: Affected[] = [];
  for (const { userId, name, standing } of people) {
    const mine = audience.filter(([, id, was, is]) => id === userId && was !== is);
    if (mine.length) (mine.some(([, , , is]) => !is) ? loses : mine.some(([, , was]) => !was) ? gains : differs).push({ id: userId, name, guest: standing === "guest" });
  }
  return { changed: gains.length + loses.length + differs.length > 0, token, gains, loses, differs };
}
