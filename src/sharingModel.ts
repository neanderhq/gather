import type { Workspace } from "./api.ts";
import type { AccessImpact, AccessSummary, Grant, PageRole } from "./pagesApi.ts";

export const grantLabel = (role: PageRole | string | null | undefined) => role === "editor" ? "Editor" : role === "commenter" ? "Commenter" : role === "viewer" ? "Viewer" : "No access";

export function sharingPrincipals(members: Workspace["members"], groups: Workspace["groups"]) {
  return [
    ...members.filter(member => member.status !== "deactivated").map(member => ({ key: `user:${member.userId}`, type: "user" as const, id: member.userId, name: member.name, email: member.email, note: `${member.email}${member.status === "guest" ? " · Guest" : member.role === "admin" ? " · Admin, can always edit" : member.role === "viewer" ? " · Viewer, can only read" : ""}` })),
    ...groups.map(group => ({ key: `group:${group.id}`, type: "group" as const, id: group.id, name: group.name, email: "", note: "Group" })),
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
  return saved.inherits !== inherits || sign(saved.grants) !== sign(grants);
}

/** Who stays on the list when the choice above it changes: with everyone let in again, only those who would not get in otherwise. */
export const keptGrants = (saved: { inherits: boolean; grants: Grant[] }, grants: Grant[], inherits: boolean) => inherits ? grants.filter(grant => grant.guest || saved.inherits && saved.grants.some(own => own.principalType === grant.principalType && own.principalId === grant.principalId)) : grants;

const names = (people: { name: string }[]) => people.length > 4 ? `${people.slice(0, 3).map(person => person.name).join(", ")} and ${people.length - 3} others` : people.map(person => person.name).join(", ").replace(/, ([^,]*)$/, " and $1");
/** In words: who gets in and who does not any more. */
export function impactWords({ gains, loses, differs }: Pick<AccessImpact, "gains" | "loses" | "differs">) {
  const one = (people: unknown[], single: string, several: string) => people.length === 1 ? single : several;
  return [
    gains.length && `${names(gains)} will be able to open it.`,
    loses.length && `${names(loses)} ${one(loses, "loses", "lose")} access.`,
    differs.length && `What ${names(differs)} may do changes.`,
  ].filter(Boolean).join(" ");
}

const address = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export type Chosen = { key: string; name: string; /** A new address when missing. */ person?: { type: "user" | "group"; id: string } };
/** Full addresses in what was typed or pasted become entries. The rest stays in the field. */
export function takeAddresses(typed: string, principals: ReturnType<typeof sharingPrincipals>, chosen: Chosen[], all = false) {
  const parts = typed.split(/[\s,;]+/), rest: string[] = [], next = [...chosen];
  parts.forEach((part, index) => {
    const email = part.replace(/^<|>$/g, "").toLowerCase();
    if (!address.test(email) || !all && index === parts.length - 1) { if (part) rest.push(part); return; }
    const known = principals.find(entry => entry.type === "user" && entry.email.toLowerCase() === email), entry: Chosen = known ? { key: known.key, name: known.name, person: { type: known.type, id: known.id } } : { key: email, name: email };
    if (!next.some(item => item.key === entry.key)) next.push(entry);
  });
  // Words of a name are kept as they were typed.
  return { chosen: next, rest: next.length === chosen.length ? typed : rest.join(" ") };
}

/** What a page without its own list follows: the page it is in, or the whole workspace at the top. */
export const inheritLabel = (summary: AccessSummary, above: string | null) => above ? `Same as ${above}` : summary.inherited && !summary.inherited.workspaceAccess ? "The people chosen for it earlier" : "Everyone in the workspace";
