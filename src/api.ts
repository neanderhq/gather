import type { ManagedEmailStatus } from "./email-status";
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}
// Identifiers occupy one path segment, never a route, query or fragment.
export function apiPathSegment(value: string): string {
  if (value === "." || value === "..") throw new ApiError("Invalid resource identifier.", 400);
  return encodeURIComponent(value);
}
export async function api<Type>(path: string, method = "GET", body?: unknown): Promise<Type> {
  let response: Response;
  try { response = await fetch(path, { method, credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new ApiError("Could not reach the workspace server. Please try again.", 0); }
  let data: any;
  try { data = await response.json(); }
  catch { throw new ApiError("The workspace server returned an unexpected response. Please try again.", response.status); }
  noticeSession(response.status, path);
  if (!response.ok) throw new ApiError(data.message || "The request could not be completed.", response.status);
  return data as Type;
}
export const sessionEnded = "wiki-session-ended", sessionRestored = "wiki-session-restored", accessRefused = "wiki-access-refused";
// Any answer that says "not signed in" asks for the password on the spot, over the page the person is on.
export function noticeSession(status: number, path: string) {
  if (status === 401 && (path.startsWith("/api/companies/") || path.startsWith("/api/me/")) && typeof window !== "undefined") window.dispatchEvent(new Event(sessionEnded));
  // "Not found" can also mean that this person was removed from the workspace a moment ago. The app asks and moves on when it is so.
  if ((status === 403 || status === 404) && path.startsWith("/api/companies/") && typeof window !== "undefined") window.dispatchEvent(new Event(accessRefused));
}
/** The server's answer to someone whose last workspace is gone. */
export const noWorkspaceLeft = (error: unknown) => error instanceof ApiError && error.status === 403 && /access has been deactivated/.test(error.message);
export type WorkspaceRole = "admin" | "editor" | "viewer";
export type Identity = {
  user: { id: string; name: string; email: string; picture: string | null };
  preferences: { mentionEmail: boolean; reviewEmail: boolean };
  lastCompanyId: string | null;
  companies: { companyId: string; name: string; role: WorkspaceRole; logo: string | null }[];
  canCreateWorkspace: boolean;
};
/** The address of someone's picture, or nothing when their initials stand in. */
export const pictureUrl = (companyId: string, member: { userId: string; picture?: string | null }) => member.picture ? `/api/companies/${apiPathSegment(companyId)}/members/${apiPathSegment(member.userId)}/picture/${member.picture}` : undefined;
/** A chosen picture as text for the request. */
export async function pictureText(file: Blob | null): Promise<string | null> {
  if (!file) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
}
export type Member = { userId: string; name: string; email: string; role: WorkspaceRole; status: "active" | "deactivated"; joinedAt: string; picture: string | null };
export type Workspace = {
  company: { companyId: string; name: string };
  membership: { role: WorkspaceRole };
  members: Member[];
  groups: { id: string; name: string }[];
  groupMembers: { groupId: string; userId: string }[];
  spaces: { id: string; name: string; createdBy: string; createdAt: string; archivedAt: string | null; restricted: boolean }[];
  invitations: { id: string; email: string; expiresAt: string; usedAt: string | null; role: WorkspaceRole; emailStatus?: ManagedEmailStatus }[];
};
