import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Database } from "./database.ts";
import { auditEvents, companies, memberships, notifications, pages, user } from "./schema.ts";
import { fail } from "./http.ts";
import { uuidPattern } from "./access.ts";
import { effectiveRole, inWorkspace, visibleRoles, type Standing } from "./permissions.ts";
import { logoPath, readPicture } from "./pictures.ts";
import { preferencesOf } from "./preferences.ts";

// Everything about belonging to several workspaces. One person's workspaces are always read from their active memberships.
export const maxCreatedWorkspaces = 20, maxCreatedPerHour = 5;

/** Who may add a workspace: every member of one, whatever their role there. Somebody who is only a guest may not. This is the only place that decides it. */
export const mayCreateWorkspace = (roles: readonly string[]) => roles.some(role => role !== "guest");

const activeOf = (userId: string) => and(eq(memberships.userId, userId), inWorkspace);

const standing = sql<Standing>`case when ${memberships.status} = 'guest' then 'guest' else ${memberships.role} end`;

export async function workspacesOf(db: Database, userId: string) {
  const rows = await db.select({ companyId: companies.companyId, name: companies.name, logoKey: companies.logoKey, role: standing }).from(memberships)
    .innerJoin(companies, eq(companies.companyId, memberships.companyId)).where(activeOf(userId)).orderBy(memberships.createdAt, companies.companyId);
  return rows.map(({ logoKey, ...company }) => ({ ...company, logo: logoPath(logoKey) }));
}

/** Adds a workspace with this person as its admin. The same `requestId` sent twice, after a lost answer, makes one workspace. */
export async function createWorkspace(db: Database, userId: string, input: { requestId: unknown; name: string; logo: unknown }) {
  if (typeof input.requestId !== "string" || !uuidPattern.test(input.requestId)) return fail(400, "Reload the page and try again.");
  // Made from the person and their request, so nobody can choose the id of a workspace or ask whether one exists.
  const digest = createHash("sha256").update(`${userId}:${input.requestId.toLowerCase()}`).digest("hex");
  const companyId = [digest.slice(0, 8), digest.slice(8, 12), `5${digest.slice(13, 16)}`, `8${digest.slice(17, 20)}`, digest.slice(20, 32)].join("-");
  const logo = readPicture(input.logo ?? null);
  return db.transaction(async tx => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const mine = await tx.select({ companyId: memberships.companyId, role: standing, name: companies.name }).from(memberships)
      .innerJoin(companies, eq(companies.companyId, memberships.companyId)).where(activeOf(userId));
    if (mine.some(item => item.companyId === companyId)) return { companyId };
    if (!mayCreateWorkspace(mine.map(item => item.role))) return fail(403, "Guests can’t create a workspace. Ask to be added to one as a member first.");
    if (mine.some(item => item.name.trim().toLowerCase() === input.name.toLowerCase())) return fail(409, `You already have a workspace called “${input.name}”. Choose another name.`);
    const created = and(eq(auditEvents.actor, userId), eq(auditEvents.action, "company.created"));
    if (await tx.$count(auditEvents, and(created, gt(auditEvents.timestamp, new Date(Date.now() - 3_600_000)))) >= maxCreatedPerHour) return fail(429, `You can create up to ${maxCreatedPerHour} workspaces in an hour. Please try again later.`);
    if (await tx.$count(auditEvents, created) >= maxCreatedWorkspaces) return fail(409, `One person can create up to ${maxCreatedWorkspaces} workspaces.`);
    await tx.insert(companies).values({ companyId, name: input.name, logoKey: logo.key, logoBase64: logo.base64 });
    await tx.insert(memberships).values({ companyId, userId, role: "admin", status: "active" });
    for (const [action, target] of [["company.created", userId], ["membership.created", `${userId}:admin`]]) await tx.insert(auditEvents).values({ id: randomUUID(), companyId, actor: userId, action, target });
    return { companyId };
  });
}

/** Which of this person's workspaces have something unread on a page they can still open. */
export async function unreadWorkspaces(db: Database, userId: string) {
  const rows = await db.selectDistinct({ companyId: notifications.companyId, pageId: notifications.pageId }).from(notifications)
    .innerJoin(memberships, and(eq(memberships.companyId, notifications.companyId), activeOf(userId)))
    .where(and(eq(notifications.recipientId, userId), isNull(notifications.readAt)));
  const unread: string[] = [];
  for (const companyId of new Set(rows.map(row => row.companyId))) {
    const roles = await visibleRoles(db, companyId, userId);
    if (rows.some(row => row.companyId === companyId && (!row.pageId || roles.has(row.pageId)))) unread.push(companyId);
  }
  return unread;
}

/** The workspace a page link without a workspace belongs to, as long as this person can open the page there. The last used one comes first. */
export async function workspaceOfPage(db: Database, userId: string, reference: string) {
  const { lastCompanyId } = await preferencesOf(db, userId);
  const rows = await db.select({ companyId: pages.companyId, id: pages.id }).from(pages)
    .innerJoin(memberships, and(eq(memberships.companyId, pages.companyId), activeOf(userId)))
    .where(uuidPattern.test(reference) ? eq(pages.id, reference) : eq(pages.slug, reference)).orderBy(memberships.createdAt);
  rows.sort((left, right) => Number(right.companyId === lastCompanyId) - Number(left.companyId === lastCompanyId));
  for (const row of rows) if (await effectiveRole(db, row.companyId, userId, row.id)) return row.companyId;
  return null;
}
