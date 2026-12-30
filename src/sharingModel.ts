import type { Workspace } from "./api.ts";
import type { Grant, PageRole } from "./pagesApi.ts";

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

export function emptyGrantMessage(kind: "page" | "space") {
  return kind === "page" ? "Nobody is chosen yet, so only admins can open this page. You may not be able to open it yourself any more." : "Nobody is chosen, so everyone in the workspace can open this space.";
}
