import type { Workspace } from "./api.ts";
import type { AccessSummary, Grant, PageRole } from "./pagesApi.ts";

export const grantLabel = (role: PageRole | string | null | undefined) => role === "editor" ? "Can edit" : role === "commenter" ? "Can comment" : role === "viewer" ? "Can read" : "No access";

export function sharingPrincipals(members: Workspace["members"], groups: Workspace["groups"]) {
  return [
    ...members.filter(member => member.status === "active").map(member => ({ key: `user:${member.userId}`, type: "user" as const, id: member.userId, name: member.name, note: `${member.email}${member.role === "admin" ? " · Admin, can always edit" : member.role === "viewer" ? " · Viewer, can only read" : ""}` })),
    ...groups.map(group => ({ key: `group:${group.id}`, type: "group" as const, id: group.id, name: group.name, note: "Group" })),
  ];
}

export function availablePrincipals(principals: ReturnType<typeof sharingPrincipals>, grants: Grant[]) {
  return principals.filter(entry => !grants.some(grant => grant.principalType === entry.type && grant.principalId === entry.id));
}

export function moveNeedsReview(impact: { changed: boolean; token: string }, preview: { token: string } | null, acknowledged: boolean) {
  return impact.changed && (!acknowledged || preview?.token !== impact.token);
}

export const emptyGrantMessage = "Nobody is chosen yet, so only admins can open this page. You may not be able to open it yourself any more.";

/** Whether what is chosen differs from what is saved. The order of the people doesn't matter. */
export function accessChanged(saved: { inherits: boolean; grants: Grant[] }, inherits: boolean, grants: Grant[]) {
  const sign = (list: Grant[]) => list.map(grant => `${grant.principalType}:${grant.principalId}:${grant.role}`).sort().join();
  return saved.inherits !== inherits || !inherits && sign(saved.grants) !== sign(grants);
}

/** What a page without its own list follows: the page it is in, or the whole workspace at the top. */
export const inheritLabel = (summary: AccessSummary, above: string | null) => above ? `Same as ${above}` : summary.inherited && !summary.inherited.workspaceAccess ? "The people chosen for it earlier" : "Everyone in the workspace";
