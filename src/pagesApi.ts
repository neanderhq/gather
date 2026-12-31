import { api, apiPathSegment, ApiError, noticeSession } from "./api.ts";
import type { ManagedEmailStatus } from "./email-status";
import { uuidPattern } from "../server/page-reference.ts";

// Typed client for the Step 2 page routes in server/pages.ts. The server decides access; these helpers only shape requests.
export type PageRole = "editor" | "commenter" | "viewer";
export type Block = Record<string, unknown>;
export type TreePage = { id: string; parentId: string | null; /** It is below a page this person can’t open. */ outside?: boolean; title: string; icon: string | null; slug: string; position: number; inherits: boolean; updatedAt: string; role: PageRole };
export type PageLink = { id: string; title: string; icon: string | null; /** Only in the list of pages opened last. */ visitedAt?: string };
/** A page on Home: its first words, and who changed it last when that is known. */
export type PageCard = { id: string; title: string; icon: string | null; updatedAt: string; words: string; changedBy: string | null; visitedAt?: string };
export type PageDetail = {
  id: string; title: string; icon: string | null; slug: string; parentId: string | null; ownerId: string;
  content: Block[]; revision: number; inherits: boolean; updatedAt: string; role: PageRole; favorite: boolean;
  tags?: string[]; review?: Review;
};
export type Review = {
  ownerId: string; ownerName: string; reviewIntervalDays: number | null; lastReviewedAt: string | null;
  lastReviewedBy: string | null; lastReviewedByName: string | null; state: "verified" | "stale" | "unreviewed"; dueAt: string | null;
};
export type Conflict = { message: string; current: { revision: number; content: Block[] }; yours: { baseRevision: number; content: Block[] } };
export type ArchivedPage = { id: string; title: string; icon: string | null; archivedAt: string };
export type PageTemplate = { id: string; name: string; description: string; title: string; icon: string };

/** What everyone with the link sees. `url` is missing for links made before they were kept. */
export type PublicPage = { published: false } | { published: true; url: string | null; publishedAt: string; current: boolean };

export const maxUploadBytes = 10 * 1024 * 1024;

export class ConflictError extends Error {
  conflict: Conflict;
  constructor(conflict: Conflict) { super(conflict.message); this.conflict = conflict; }
}

export function pagesApi(companyId: string) {
  const base = `/api/companies/${apiPathSegment(companyId)}`;
  return {
    companyId,
    tree: () => api<{ pages: TreePage[] }>(`${base}/pages`),
    favorites: () => api<{ pages: PageLink[] }>(`${base}/favorites`),
    recent: () => api<{ pages: PageLink[] }>(`${base}/recent`),
    home: () => api<{ visited: PageCard[]; updated: PageCard[] }>(`${base}/home`),
    archived: () => api<{ pages: ArchivedPage[] }>(`${base}/pages/archived`),
    page(reference: string) {
      if (!reference) return Promise.reject(new ApiError("Page not found.", 404));
      const segment = apiPathSegment(reference);
      const path = uuidPattern.test(reference) ? segment : `by-slug/${segment}`;
      return api<{ page: PageDetail; breadcrumbs: { id: string; title: string; icon: string | null }[] }>(`${base}/pages/${path}`);
    },
    publicSnapshotStatus: (id: string) => api<PublicPage>(`${base}/pages/${apiPathSegment(id)}/public-snapshot`),
    publishSnapshot: (id: string, newLink = false) => api<{ published: true; url: string }>(`${base}/pages/${apiPathSegment(id)}/public-snapshot`, "POST", { newLink }),
    updateSnapshot: (id: string) => api<{ ok: true }>(`${base}/pages/${apiPathSegment(id)}/public-snapshot`, "PUT", {}),
    revokeSnapshot: (id: string) => api<{ ok: true; published: false }>(`${base}/pages/${apiPathSegment(id)}/public-snapshot`, "DELETE", {}),
    templates: () => api<{ templates: PageTemplate[] }>(`${base}/templates`),
    create: (body: { title?: string; parentId?: string | null; icon?: string | null; templateId?: string }) => api<{ id: string; slug: string }>(`${base}/pages`, "POST", body),
    importMarkdown: (parentId: string | null, files: { path: string; content: string }[]) => api<{ imported: number; pages: { id: string; title: string; path: string }[] }>(`${base}/pages/import-markdown`, "POST", { parentId, files }),
    async exportMarkdown(id: string) {
      let response: Response;
      try { response = await fetch(`${base}/pages/${apiPathSegment(id)}/export-markdown`, { credentials: "same-origin" }); }
      catch { throw new ApiError("Could not reach the workspace server. Please try again.", 0); }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        noticeSession(response.status, base);
        throw new ApiError(data.message || "Markdown export failed.", response.status);
      }
      return response.blob();
    },
    rename: (id: string, title: string) => api<{ ok: true; title: string }>(`${base}/pages/${apiPathSegment(id)}`, "PATCH", { title }),
    setIcon: (id: string, icon: string | null) => api<{ ok: true; icon: string | null }>(`${base}/pages/${apiPathSegment(id)}`, "PATCH", { icon }),
    duplicate: (id: string) => api<{ id: string; count: number }>(`${base}/pages/${apiPathSegment(id)}/duplicate`, "POST", {}),
    access: (id: string) => api<AccessSummary>(`${base}/pages/${apiPathSegment(id)}/grants`),
    saveAccess: (id: string, body: { inherits: boolean; grants: Grant[]; confirmSelfLockout: boolean; /** The `sign` of what was on the screen. */ seen?: string }) => api<{ ok: true }>(`${base}/pages/${apiPathSegment(id)}/grants`, "PUT", body),
    accessImpact: (id: string, body: { inherits: boolean; grants: Grant[] }) => api<AccessImpact>(`${base}/pages/${apiPathSegment(id)}/grants-impact`, "POST", body),
    share: (id: string, body: { people: Pick<Grant, "principalType" | "principalId">[]; emails: string[]; role: PageRole }) => api<{ added: Pick<Grant, "principalType" | "principalId">[]; invited: Sent[] }>(`${base}/pages/${apiPathSegment(id)}/share`, "POST", body),
    /** Admins only: a member of the workspace who starts with this page. */
    inviteMember: (pageId: string, email: string, role: "viewer" | "editor") => api<{ id: string; sent: boolean }>(`${base}/invitations`, "POST", { email, role, pageId }),
    /** What can be done with an open invitation. One to the whole workspace has its own address, for admins. */
    invitation(pageId: string, { id, workspaceInvitationId }: Pick<Invited, "id" | "workspaceInvitationId">) {
      const path = workspaceInvitationId ? `${base}/invitations/${apiPathSegment(workspaceInvitationId)}` : `${base}/pages/${apiPathSegment(pageId)}/share/${apiPathSegment(id)}`;
      return { setRole: (role: PageRole) => api(path, "PATCH", { role }), cancel: () => api(path, "DELETE", {}), resend: () => api<{ sent?: boolean }>(`${path}/resend`, "POST", {}), link: () => api<{ url: string }>(`${path}/link`, "POST", {}) };
    },
    moveImpact: (id: string, body: { parentId: string | null }) => api<AccessImpact>(`${base}/pages/${apiPathSegment(id)}/move-impact`, "POST", body),
    move: (id: string, body: { parentId: string | null; beforeId?: string; accessAcknowledgement?: string }) => api<{ ok: true }>(`${base}/pages/${apiPathSegment(id)}/move`, "POST", body),
    discard: (id: string) => api<{ gone: boolean }>(`${base}/pages/${apiPathSegment(id)}`, "DELETE", {}),
    archive: (id: string) => api<{ ok: true }>(`${base}/pages/${apiPathSegment(id)}/archive`, "POST", {}),
    restore: (id: string) => api<{ id: string }>(`${base}/pages/${apiPathSegment(id)}/restore`, "POST", {}),
    favorite: (id: string, on: boolean) => api<{ ok: true }>(`${base}/favorites/${apiPathSegment(id)}`, on ? "PUT" : "DELETE", {}),
    // Autosave: a 409 becomes a ConflictError carrying both versions so the editor never overwrites silently.
    async save(id: string, content: Block[], baseRevision: number) {
      const response = await fetch(`${base}/pages/${apiPathSegment(id)}/content`, { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content, baseRevision }) })
        .catch(() => { throw new ApiError("You seem to be offline. Your changes are kept here.", 0); });
      const data = await response.json().catch(() => ({}));
      noticeSession(response.status, base);
      if (response.status === 409 && data.current) throw new ConflictError(data as Conflict);
      if (!response.ok) throw new ApiError(data.message || "Your changes could not be saved.", response.status);
      return data as { revision: number; content: Block[] };
    },
    // Uploads go to the authorized attachment route; the returned URL only works for people who can view the page.
    async upload(id: string, file: File) {
      if (file.size > maxUploadBytes) throw new ApiError("This file is too large. Files can be up to 10 MB.", 413);
      if (!file.size) throw new ApiError("This file is empty.", 400);
      const response = await fetch(`${base}/pages/${apiPathSegment(id)}/attachments`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) }, body: file })
        .catch(() => { throw new ApiError("The file could not be uploaded. Check your connection and try again.", 0); });
      const data = await response.json().catch(() => ({}));
      noticeSession(response.status, base);
      if (!response.ok) throw new ApiError(data.message || "The file could not be uploaded.", response.status);
      return data as { id: string; url: string; filename: string; mimeType: string; size: number };
    },
  };
}
export type PagesApi = ReturnType<typeof pagesApi>;
export type Grant = { principalType: "user" | "group"; principalId: string; role: PageRole; name?: string; guest?: boolean };
type Affected = { id: string; name: string; guest: boolean };
/** Who would be able to open the page, and who no longer. */
export type AccessImpact = { changed: boolean; token: string; gains: Affected[]; loses: Affected[]; differs: Affected[] };
export type Sent = { id: string; email: string; sent: boolean };
export type Invited = { id: string; email: string; role: PageRole; workspaceInvitationId: string | null; open: boolean; emailStatus?: ManagedEmailStatus };
export type AccessSummary = {
  workspaceRole?: "admin" | "editor" | "viewer" | "guest";
  inherits: boolean; role: PageRole | null; canManage: boolean; grants: Grant[]; sign?: string; /** Open invitations, for people who can change the access. */ invited?: Invited[];
  inherited?: { source: string; grants: Grant[]; /** Added to a page above, and so on this one. */ extra?: Grant[]; entriesVisible: boolean; workspaceAccess: boolean };
};
/** `at` is what was pressed: the window opens there. */
export type SharingTarget = { id: string; name: string; at?: HTMLElement | null };
