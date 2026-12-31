import { randomBytes, randomUUID, createHash } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { APIError } from "better-auth";
import { createAuth } from "./auth.ts";
import { createManagedIdentity } from "./managed-identity.ts";
import type { IdentityPlatform } from "./identity-platform.ts";
import { createMailProvider, MailDeliveryError, type Mail, type MailProvider } from "./mail.ts";
import type { Database, Transaction } from "./database.ts";
import { companies, memberships, user, session, verification, invitations, groups, groupMembers, spaces, pages, pageGrants, auditEvents, pageInvitations, publicPageSnapshots, managedEmailJobs, account, userPreferences } from "./schema.ts";
import { managedEmailLabel, outstandingReset, passwordResetEmailKey, processManagedEmail, stageManagedEmail } from "./managed-email.ts";
import { HttpError, fail, json, field, bodyOf } from "./http.ts";
import { createPageRoutes, isRawUpload, publicPageDocument } from "./pages.ts";
import { findPageInvitation, pageOfInvitation, redeemPages } from "./page-sharing.ts";
import { effectiveRole, inWorkspace } from "./permissions.ts";
import { decryptInvitationToken, encryptInvitationToken, invitationLifetime, isWorkspaceRole } from "./invitations.ts";
import { uuidPattern } from "./access.ts";
import { preferencesOf } from "./preferences.ts";
import { logoPath, pictureRequestLimit, pictureResponse, readPicture } from "./pictures.ts";
import { createWorkspace, mayCreateWorkspace, unreadWorkspaces, workspaceOfPage, workspacesOf } from "./workspaces.ts";
import { decodePageReference } from "./page-reference.ts";
import { hashPassword, verifyPassword } from "better-auth/crypto";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
function emailField(body: Record<string, unknown>) {
  const email = field(body, "email", 3, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, "Enter a valid email address.");
  return email;
}
async function audit(tx: Transaction, companyId: string, actor: string, action: string, target: string) {
  await tx.insert(auditEvents).values({ id: randomUUID(), companyId, actor, action, target });
}
type AuditTargetReference =
  | { kind: "page" | "member" | "group" | "space" | "invitation" | "workspace" | "unknown"; id: string }
  | { kind: "group-member"; id: string; groupId: string; memberId: string };
function auditTargetReference(action: string, target: string): AuditTargetReference {
  if (action.startsWith("page.")) return { kind: "page", id: target.split(/->|:/, 1)[0] };
  if (action === "attachment.uploaded") return { kind: "page", id: target.split(":", 1)[0] };
  if (action.startsWith("membership.")) return { kind: "member", id: target.split(":", 1)[0] };
  if (action === "invitation.accepted") return { kind: "member", id: target.split(":", 1)[0] };
  if (action.startsWith("group.member_")) {
    const [groupId, memberId] = target.split(":");
    if (!groupId || !memberId) return { kind: "unknown", id: target };
    return { kind: "group-member", id: `${groupId}:${memberId}`, groupId, memberId };
  }
  if (action.startsWith("group.")) return { kind: "group", id: target.split(":", 1)[0] };
  if (action.startsWith("company.")) return { kind: "workspace", id: target };
  if (action.startsWith("space.")) return { kind: "space", id: target };
  if (action.startsWith("invitation.")) return { kind: "invitation", id: target };
  return { kind: "unknown", id: target };
}
async function auditTargetLabels(db: Database, companyId: string, events: { action: string; target: string }[]) {
  const references = events.map(event => auditTargetReference(event.action, event.target));
  const idsByKind = (kind: string) => [...new Set(references.filter(reference => reference.kind === kind).map(reference => reference.id))];
  const groupMemberReferences = references.filter(reference => reference.kind === "group-member");
  const pageIds = idsByKind("page").filter(id => uuidPattern.test(id));
  const memberIds = idsByKind("member").concat(groupMemberReferences.map(reference => reference.memberId));
  const groupIds = idsByKind("group").concat(groupMemberReferences.map(reference => reference.groupId));
  const [workspace] = await db.select({ name: companies.name }).from(companies).where(eq(companies.companyId, companyId));
  const workspaceName = workspace?.name;
  const [pageRows, memberRows, groupRows, spaceRows, invitationRows] = await Promise.all([
    pageIds.length ? db.select({ id: pages.id, title: pages.title }).from(pages).where(and(eq(pages.companyId, companyId), inArray(pages.id, pageIds))) : [],
    memberIds.length ? db.select({ id: user.id, name: user.name, email: user.email }).from(memberships).innerJoin(user, eq(user.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), inArray(memberships.userId, memberIds))) : [],
    groupIds.length ? db.select({ id: groups.id, name: groups.name }).from(groups).where(and(eq(groups.companyId, companyId), inArray(groups.id, groupIds))) : [],
    idsByKind("space").length ? db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(and(eq(spaces.companyId, companyId), inArray(spaces.id, idsByKind("space")))) : [],
    idsByKind("invitation").length ? db.select({ id: invitations.id, email: invitations.email }).from(invitations).where(and(eq(invitations.companyId, companyId), inArray(invitations.id, idsByKind("invitation")))) : [],
  ]);
  const pagesById = new Map(pageRows.map(row => [row.id, row.title || "Untitled page"]));
  const membersById = new Map(memberRows.map(row => [row.id, row.name || row.email]));
  const groupsById = new Map(groupRows.map(row => [row.id, row.name]));
  const spacesById = new Map(spaceRows.map(row => [row.id, row.name]));
  const invitationsById = new Map(invitationRows.map(row => [row.id, row.email]));
  return events.map(event => {
    const reference = auditTargetReference(event.action, event.target);
    const targetLabel = reference.kind === "page" ? pagesById.get(reference.id)
      : reference.kind === "member" ? membersById.get(reference.id)
      // A removed group is gone, so the entry keeps the name it had.
      : reference.kind === "group" ? groupsById.get(reference.id) ?? (event.target.split(":").slice(1).join(":") || undefined)
      : reference.kind === "workspace" ? workspaceName
      : reference.kind === "space" ? spacesById.get(reference.id)
      : reference.kind === "invitation" ? invitationsById.get(reference.id)
      : reference.kind === "group-member" ? [groupsById.get(reference.groupId), membersById.get(reference.memberId)].filter(Boolean).join(" · ") || undefined
      : undefined;
    return { ...event, targetLabel: targetLabel ?? null };
  });
}
async function validInvitation(tx: Transaction, token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return fail(400, "This invitation is invalid, expired or already used.");
  const tokenHash = hash(token), matches = or(eq(invitations.tokenHash, tokenHash), eq(invitations.shareTokenHash, tokenHash));
  // The workspace is locked before the invitation, in the same order as sharing, cancelling and removing people do it.
  const [at] = await tx.select({ companyId: invitations.companyId }).from(invitations).where(matches);
  const [atPage] = at ? [at] : await tx.select({ companyId: pageInvitations.companyId }).from(pageInvitations).where(or(eq(pageInvitations.tokenHash, tokenHash), eq(pageInvitations.shareTokenHash, tokenHash)));
  if (atPage) await lockCompany(tx, atPage.companyId);
  const [invite] = await tx.select().from(invitations).where(matches).for("update");
  if (!invite) {
    // One for a single page, or a few: the person becomes a guest.
    const page = await findPageInvitation(tx, tokenHash);
    return page ? { kind: "page" as const, invite: page } : fail(400, "This invitation is invalid, expired or already used.");
  }
  if (invite.usedAt || invite.cancelledAt || invite.expiresAt <= new Date()) return fail(400, "This invitation is invalid, expired or already used.");
  return { kind: "workspace" as const, invite };
}
// Takes one entry off a list of people. A former team space without any entry would be open to everyone, so its last one passes to an administrator.
async function dropGrant(tx: Transaction, grant: typeof pageGrants.$inferSelect, heir: { principalType: "user"; principalId: string }) {
  const others = grant.spaceId ? await tx.select({ id: pageGrants.id }).from(pageGrants).where(and(eq(pageGrants.companyId, grant.companyId), eq(pageGrants.spaceId, grant.spaceId), ne(pageGrants.id, grant.id))).limit(1) : [];
  if (grant.spaceId && !others.length) await tx.update(pageGrants).set({ ...heir, role: "editor" }).where(eq(pageGrants.id, grant.id));
  else await tx.delete(pageGrants).where(eq(pageGrants.id, grant.id));
}
// Joins (or comes back to) the workspace the invitation is for. A returning person starts from the new invitation alone:
// access given to them by name before they left is dropped, while everything they wrote keeps their name.
async function acceptInvitation(tx: Transaction, actor: { id: string; email: string }, token: string, signingIn = false) {
  const found = await validInvitation(tx, token), { companyId, invitedBy, email } = found.invite;
  if (actor.email.toLowerCase() !== email) fail(403, "Sign in with the exact email address this invitation was sent to.");
  await lockCompany(tx, companyId);
  return joinWith(tx, actor, found, invitedBy, signingIn);
}
async function joinWith(tx: Transaction, actor: { id: string; email: string }, found: Awaited<ReturnType<typeof validInvitation>>, invitedBy: string, signingIn: boolean) {
  const { companyId } = found.invite, guest = found.kind === "page";
  // As a guest the role says nothing. It is the lowest one, so it could never give more than the pages.
  const role = found.kind === "page" ? "viewer" as const : found.invite.role, status = guest ? "guest" as const : "active" as const;
  const mine = and(eq(memberships.companyId, companyId), eq(memberships.userId, actor.id));
  const [existing] = await tx.select().from(memberships).where(mine);
  const page = found.kind === "page" ? found.invite.pageId : (await tx.select({ id: pageInvitations.pageId }).from(pageInvitations).where(and(eq(pageInvitations.invitationId, found.invite.id), isNull(pageInvitations.usedAt), isNull(pageInvitations.cancelledAt))).limit(1))[0]?.id;
  const result = { companyId, ...page ? { pageId: page } : {} };
  if (existing?.status === "active" && !guest) return signingIn ? result : fail(409, "You already belong to this workspace.");
  if (existing?.status === "deactivated") {
    // Whoever shares a page is not always an administrator.
    const [admin] = await tx.select({ id: memberships.userId }).from(memberships).where(and(eq(memberships.companyId, companyId), eq(memberships.role, "admin"), eq(memberships.status, "active"))).orderBy(sql`${memberships.userId} = ${invitedBy} desc`, memberships.userId).limit(1);
    const former = await tx.select().from(pageGrants).where(and(eq(pageGrants.companyId, companyId), eq(pageGrants.principalType, "user"), eq(pageGrants.principalId, actor.id)));
    for (const grant of former) {
      await dropGrant(tx, grant, { principalType: "user", principalId: admin?.id ?? invitedBy });
    }
    await tx.delete(groupMembers).where(and(eq(groupMembers.companyId, companyId), eq(groupMembers.userId, actor.id)));
  }
  // A member stays a member and a guest a guest when another page is shared with them. A guest who joins the workspace keeps their pages.
  const joins = !existing || existing.status === "deactivated" || !guest;
  if (!existing) await tx.insert(memberships).values({ companyId, userId: actor.id, role, status });
  else if (joins) await tx.update(memberships).set({ role, status }).where(mine);
  // The link to a page can be copied by everyone who shares it, so it does not prove that the address is theirs.
  if (!guest) await tx.update(user).set({ emailVerified: true }).where(eq(user.id, actor.id));
  if (found.kind === "workspace") {
    await tx.update(invitations).set({ usedAt: new Date() }).where(eq(invitations.id, found.invite.id));
    await audit(tx, companyId, actor.id, "invitation.accepted", actor.id);
  }
  if (joins) await audit(tx, companyId, actor.id, guest ? "membership.guest_joined" : existing ? "membership.reactivated" : "membership.created", `${actor.id}:${guest ? "guest" : role}`);
  await redeemPages(tx, companyId, actor, found.kind === "workspace" ? { workspace: found.invite.id } : { page: found.invite.id });
  return result;
}
async function lockCompany(tx: Transaction, companyId: string) {
  const [company] = await tx.select().from(companies).where(eq(companies.companyId, companyId)).for("update");
  return company ?? fail(403, "You do not have access to this workspace.");
}
/** For what guests may do as well. Everything else asks for an active membership. */
async function anyMembership(db: Database | Transaction, companyId: string, userId: string) {
  const [membership] = await db.select().from(memberships).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), inWorkspace));
  return membership ?? fail(403, "You do not have access to this workspace.");
}
async function activeMembership(db: Database | Transaction, companyId: string, userId: string, admin = false) {
  const [membership] = await db.select().from(memberships).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.status, "active")));
  if (!membership || (admin && membership.role !== "admin")) return fail(403, admin ? "Only workspace administrators can do this." : "You do not have access to this workspace.");
  return membership;
}

export function createApp(options: { db: Database; origin: string; secret: string; environment?: string; mailProvider?: MailProvider; uploadDir?: string; attachmentStorage?: "database" | "filesystem"; identityPlatform?: IdentityPlatform }) {
  const environment = options.environment ?? process.env.NODE_ENV ?? "development";
  const origin = new URL(options.origin).origin;
  if (environment === "production" && (!origin.startsWith("https://") || options.secret.length < 32)) throw new Error("Production requires HTTPS APP_URL and a strong BETTER_AUTH_SECRET (32+ characters).");
  const mail = createMailProvider(environment, options.mailProvider);
  const authOptions = { origin, secret: options.secret, mail, production: environment === "production" };
  const db = options.db;
  const auth = createAuth(db, authOptions);
  const managedIdentity = options.identityPlatform && createManagedIdentity(db, options.identityPlatform, options.secret);
  const limits = new Map<string, { count: number; until: number }>();
  let pending: Promise<unknown> = Promise.resolve();
  const pageRoutes = createPageRoutes(db, options.uploadDir ?? process.env.UPLOAD_DIR ?? ".data/uploads", mail, origin, options.attachmentStorage === "database" || (options.attachmentStorage !== "filesystem" && environment === "production"), options.secret);
  async function auditDeniedMutation(request: Request) {
    if (request.headers.get("origin") !== origin) return;
    const match = new URL(request.url).pathname.match(/^\/api\/companies\/([^/]+)\/(pages|members)\/([^/]+)(?:\/(grants|public-snapshot|archive|restore))?$/);
    if (!match) return;
    const [, companyId, resource, target, operation] = match;
    if (resource === "pages" && !uuidPattern.test(target)) return;
    const action = operation === "grants" && request.method === "PUT" ? "page.grants_changed"
      : resource === "pages" && operation === "public-snapshot" && ["POST", "PUT", "DELETE"].includes(request.method) ? `page.public_snapshot_${request.method === "POST" ? "published" : request.method === "PUT" ? "updated" : "revoked"}`
      : resource === "pages" && (operation === "archive" || operation === "restore") && request.method === "POST" ? `page.${operation === "archive" ? "archived" : "restored"}`
      : resource === "members" && !operation && request.method === "PATCH" ? "membership.changed" : null;
    if (!action) return;
    const current = await auth.api.getSession({ headers: request.headers });
    if (!current) return;
    const [member] = await db.select({ userId: memberships.userId }).from(memberships)
      .where(and(eq(memberships.companyId, companyId), eq(memberships.userId, current.user.id), inWorkspace));
    if (member) await db.transaction(tx => audit(tx, companyId, current.user.id, `${action}.denied`, target));
  }

  async function identity(request: Request) {
    const value = await auth.api.getSession({ headers: request.headers });
    if (!value) return fail(401, "Please sign in to continue.");
    const [active] = await db.select().from(memberships).where(and(eq(memberships.userId, value.user.id), inWorkspace)).limit(1);
    if (!active) return fail(403, "Your workspace access has been deactivated. Contact an administrator.");
    if (managedIdentity) await managedIdentity.authorizeSession(value.user, true);
    return value.user;
  }

  async function issueManagedSession(userId: string, epoch: string, request: Request, before?: (tx: Transaction) => Promise<unknown>) {
    if (!managedIdentity) return fail(401, "Invalid email or password.");
    return db.transaction(async tx => {
      await before?.(tx);
      await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
      await managedIdentity.checkSessionIssue(tx, userId, epoch);
      return createAuth(tx, authOptions, userId).api.issueWikiSession({ headers: request.headers, asResponse: true });
    });
  }

  async function route(request: Request, clientIp: string): Promise<Response> {
    const path = new URL(request.url).pathname;
    const method = request.method;
    if (method !== "GET") {
      if (request.headers.get("origin") !== origin) fail(403, "Request origin is not allowed.");
      if (!isRawUpload(method, path) && !request.headers.get("content-type")?.startsWith("application/json")) fail(415, "Expected application/json.");
    }
    if (method === "POST" && (path === "/api/register" || path.startsWith("/api/auth/") || path === "/api/invitations/preview" || path === "/api/me/password" || path === "/api/companies")) {
      const now = Date.now();
      for (const [key, limit] of limits) if (limit.until < now) limits.delete(key);
      const key = `${clientIp}:${path}`;
      const limit = limits.get(key) ?? { count: 0, until: now + 60_000 };
      limit.count += 1; limits.set(key, limit);
      if (limit.count > (path === "/api/register" || path === "/api/companies" ? 10 : 30)) fail(429, "Too many attempts. Please wait a minute and try again.");
    }
    if (path.startsWith("/api/auth/")) {
      const allowed = ["/api/auth/sign-in/email", "/api/auth/sign-out", "/api/auth/request-password-reset", "/api/auth/reset-password"];
      if (method !== "POST" || !allowed.includes(path)) fail(404, "Not found.");
      if (managedIdentity && path === "/api/auth/sign-in/email") {
        const body = await bodyOf(request);
        if (typeof body.password !== "string" || body.password.length > 128) return fail(401, "Invalid email or password.");
        const [actor] = await db.select().from(user).where(eq(user.email, emailField(body)));
        if (!actor) return fail(401, "Invalid email or password.");
        const inviteToken = body.inviteToken === undefined ? undefined : field(body, "inviteToken", 64, 64);
        const epoch = await managedIdentity.signIn(actor, body.password);
        return issueManagedSession(actor.id, epoch, request, async tx => { if (inviteToken) await acceptInvitation(tx, actor, inviteToken, true); });
      }
      if (managedIdentity && path === "/api/auth/reset-password") {
        const body = await bodyOf(request);
        if (typeof body.token !== "string" || body.token.length > 128) return fail(400, "Invalid or expired reset token.");
        if (typeof body.newPassword !== "string" || body.newPassword.length < 12 || body.newPassword.length > 128) return fail(400, "Password must be 12–128 characters.");
        await managedIdentity.reset(body.token, body.newPassword);
        return json({ status: true });
      }
      if (path === "/api/auth/request-password-reset" && mail.kind === "unavailable") fail(503, "Email delivery is unavailable.");
      if (path === "/api/auth/request-password-reset" && environment === "production" && mail.kind !== "delivery") fail(503, "Email delivery is unavailable in production.");
      if (mail.managed && path === "/api/auth/request-password-reset") {
        const managed = mail.managed;
        const email = emailField(await bodyOf(request.clone()));
        const [actor] = await db.select().from(user).where(eq(user.email, email));
        if (actor && managedIdentity) await managedIdentity.prepareRecovery(actor);
        let job: string | undefined;
        const response = await db.transaction(async tx => {
          if (actor) {
            await tx.select({ id: user.id }).from(user).where(eq(user.id, actor.id)).for("update");
            job = await outstandingReset(tx, actor.id, new Date());
          }
          if (job) return json({ status: true, message: "If an account exists, a reset link will be sent." });
          const deferred: MailProvider = {
            kind: "delivery",
            async send(message) {
              if (!actor) return;
              const token = new URLSearchParams(new URL(message.url).hash.slice(1)).get("token");
              if (!token) throw new Error("Password reset did not provide a token.");
              const [row] = await tx.select({ expiry: verification.expiresAt }).from(verification).where(and(
                eq(verification.identifier, "reset-password:" + token), eq(verification.value, actor.id),
              ));
              if (!row) throw new Error("Password reset did not save its token.");
              job = passwordResetEmailKey(token);
              await stageManagedEmail(tx, managed.secret, job, actor.id, message, row.expiry);
            },
          };
          const result = await createAuth(tx, { ...authOptions, mail: deferred }).handler(request);
          if (!result.ok) fail(result.status >= 500 ? 502 : result.status, "Could not request a password reset.");
          return json({ status: true, message: "If an account exists, a reset link will be sent." });
        });
        if (job) await processManagedEmail(db, managed, new Date(), job).catch(() => {});
        return response;
      }
      if (managedIdentity && path === "/api/auth/request-password-reset") {
        const body = await bodyOf(request.clone());
        const [actor] = await db.select().from(user).where(eq(user.email, emailField(body)));
        if (actor) await managedIdentity.prepareRecovery(actor);
      }
      const response = await db.transaction(async tx => {
        if (path === "/api/auth/sign-in/email" || path === "/api/auth/reset-password") {
          const body = await bodyOf(request.clone());
          if (path === "/api/auth/sign-in/email" && typeof body.email === "string") {
            // Undone with the rest of this transaction when the password turns out to be wrong.
            if (body.inviteToken !== undefined) {
              const [actor] = await tx.select().from(user).where(eq(user.email, body.email.trim().toLowerCase()));
              if (!actor) return fail(401, "Invalid email or password.");
              await acceptInvitation(tx, actor, field(body, "inviteToken", 64, 64), true);
            }
            await tx.select({ id: user.id }).from(user).where(eq(user.email, body.email.trim().toLowerCase())).for("update");
          } else if (path === "/api/auth/reset-password" && typeof body.token === "string") {
            const [reset] = await tx.select().from(verification).where(eq(verification.identifier, `reset-password:${body.token}`)).for("update");
            if (reset) await tx.select({ id: user.id }).from(user).where(eq(user.id, reset.value)).for("update");
          }
          if (path === "/api/auth/reset-password" && typeof body.token !== "string") fail(400, "A reset token is required in the form body.");
        }
        const txAuth = createAuth(tx, authOptions);
        const result = await txAuth.handler(request);
        if (!result.ok) {
          const error = await result.json() as { message?: string };
          if (path === "/api/auth/request-password-reset" && result.status >= 500) fail(502, "Password reset email could not be delivered. Please retry.");
          fail(result.status, error.message || "Authentication failed.");
        }
        return result;
      });
      if (path === "/api/auth/sign-in/email" && response.ok) {
        const data = await response.json() as { user: unknown };
        return new Response(JSON.stringify({ user: data.user }), { status: response.status, headers: response.headers });
      }
      return response;
    }
    if (path.startsWith("/api/public/pages/")) {
      const match = path.match(/^\/api\/public\/pages\/([a-f0-9]{64})$/);
      if (method !== "GET" || !match) return fail(404, "Page not found.");
      const [snapshot] = await db.select({ title: publicPageSnapshots.title, slug: publicPageSnapshots.slug,
        icon: publicPageSnapshots.icon, content: publicPageSnapshots.content, revision: publicPageSnapshots.revision }).from(publicPageSnapshots)
        .where(eq(publicPageSnapshots.tokenHash, hash(match[1]))).limit(1);
      if (!snapshot) return fail(404, "Page not found.");
      return json({ page: snapshot });
    }
    const publicLogo = path.match(/^\/public\/logo\/([a-f0-9]{64})$/);
    if (publicLogo && method === "GET") {
      const [company] = await db.select({ logo: companies.logoBase64 }).from(companies).where(eq(companies.logoKey, publicLogo[1])).limit(1);
      return pictureResponse(company?.logo, "public");
    }
    const publicPage = path.match(/^\/public\/([a-f0-9]{64})$/);
    if (publicPage) {
      if (method !== "GET") return fail(404, "Page not found.");
      const [snapshot] = await db.select({ title: publicPageSnapshots.title, icon: publicPageSnapshots.icon, content: publicPageSnapshots.content }).from(publicPageSnapshots)
        .where(eq(publicPageSnapshots.tokenHash, hash(publicPage[1]))).limit(1);
      if (!snapshot) return fail(404, "Page not found.");
      return new Response(publicPageDocument(snapshot.title, snapshot.content, snapshot.icon), { headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-scripts",
      } });
    }
    if (path === "/api/invitations/preview" && method === "POST") {
      const body = await bodyOf(request);
      const result = await db.transaction(async tx => {
        const { kind, invite } = await validInvitation(tx, field(body, "token", 64, 64));
        const company = await lockCompany(tx, invite.companyId);
        const [waiting] = kind === "page" ? [invite] : await tx.select().from(pageInvitations).where(and(eq(pageInvitations.invitationId, invite.id), isNull(pageInvitations.usedAt), isNull(pageInvitations.cancelledAt))).limit(1);
        const page = waiting ? await pageOfInvitation(tx, waiting) : null, about = { kind, email: invite.email, companyName: company.name, companyId: invite.companyId, role: invite.role, logo: logoPath(company.logoKey), page };
        // Whoever shares a page can copy this link, so it does not tell whether the address has an account.
        if (kind === "page" || page) return about;
        const [account] = await tx.select({ id: user.id }).from(user).where(eq(user.email, invite.email));
        return { ...about, hasAccount: !!account };
      });
      return json(result);
    }
    if (path === "/api/register" && method === "POST") {
      const body = await bodyOf(request);
      const email = emailField(body);
      const name = field(body, "name", 2, 80);
      const password = body.password;
      if (typeof password !== "string" || password.length < 12 || password.length > 128) fail(400, "Password must be 12–128 characters.");
      const inviteToken = body.inviteToken === undefined ? undefined : field(body, "inviteToken", 64, 64);
      const companyName = inviteToken ? undefined : field(body, "companyName", 2, 80);
      async function registrationInvitation(tx: Transaction) {
        const found = inviteToken ? await validInvitation(tx, inviteToken) : undefined;
        if (found && found.invite.email !== email) fail(403, "Use the exact email address this invitation was sent to.");
        return found;
      }
      async function registerWorkspace(tx: Transaction, managedUserId?: string) {
        const found = await registrationInvitation(tx);
        if (found) await lockCompany(tx, found.invite.companyId);
        const [existingUser] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email));
        if (existingUser) fail(409, "An account with this email already exists. Sign in instead.");
        let userId: string;
        if (managedUserId) {
          userId = managedUserId;
          await tx.insert(user).values({ id: userId, email, name });
        } else {
          const result = await createAuth(tx, authOptions).api.signUpEmail({ body: { email, name, password: password as string } });
          userId = result.user.id;
        }
        if (found) { await joinWith(tx, { id: userId, email }, found, found.invite.invitedBy, false); return; }
        const companyId = randomUUID();
        await tx.insert(companies).values({ companyId, name: companyName! });
        await tx.insert(memberships).values({ companyId, userId, role: "admin", status: "active" });
        await audit(tx, companyId, userId, "company.created", userId);
        await audit(tx, companyId, userId, "membership.created", `${userId}:admin`);
      }
      let response: Response;
      if (managedIdentity) {
        const enrolled = await managedIdentity.register({ email, name, password: password as string, inviteToken, companyName },
          async tx => ({ verified: (await registrationInvitation(tx))?.kind === "workspace" }), registerWorkspace);
        response = await issueManagedSession(enrolled.userId, enrolled.epoch, request);
      } else {
        await db.transaction(tx => registerWorkspace(tx));
        response = await db.transaction(async tx => {
          await tx.select({ id: user.id }).from(user).where(eq(user.email, email)).for("update");
          return createAuth(tx, authOptions).api.signInEmail({ body: { email, password: password as string }, headers: request.headers, asResponse: true });
        });
      }
      return new Response(JSON.stringify({ ok: response.ok }), { status: response.status, headers: response.headers });
    }
    if (path === "/api/me" && method === "GET") {
      const current = await identity(request);
      const available = await workspacesOf(db, current.id);
      const { mentionEmail, reviewEmail, lastCompanyId, pictureKey } = await preferencesOf(db, current.id);
      return json({ user: { id: current.id, name: current.name, email: current.email, picture: pictureKey }, preferences: { mentionEmail, reviewEmail }, lastCompanyId,
        companies: available, canCreateWorkspace: mayCreateWorkspace(available.map(company => company.role)) });
    }
    if (path === "/api/me" && method === "PATCH") {
      const current = await identity(request);
      const body = await bodyOf(request);
      const choices: Partial<typeof userPreferences.$inferInsert> = {};
      for (const key of ["mentionEmail", "reviewEmail"] as const) if (body[key] !== undefined) choices[key] = typeof body[key] === "boolean" ? body[key] : fail(400, "Choose on or off.");
      if (body.lastCompanyId !== undefined) choices.lastCompanyId = (await anyMembership(db, field(body, "lastCompanyId"), current.id)).companyId;
      if (body.name !== undefined) await db.update(user).set({ name: field(body, "name", 2, 80), updatedAt: new Date() }).where(eq(user.id, current.id));
      if (Object.keys(choices).length) await db.insert(userPreferences).values({ userId: current.id, ...choices }).onConflictDoUpdate({ target: userPreferences.userId, set: choices });
      return json({ ok: true });
    }
    if (path === "/api/me/unread" && method === "GET") return json({ companies: await unreadWorkspaces(db, (await identity(request)).id) });
    const pageLink = path.match(/^\/api\/me\/pages\/([^/]+)$/);
    if (pageLink && method === "GET") {
      const current = await identity(request), reference = decodePageReference(pageLink[1]);
      const companyId = reference ? await workspaceOfPage(db, current.id, reference) : null;
      return companyId ? json({ companyId }) : fail(404, "Page not found.");
    }
    if (path === "/api/companies" && method === "POST") {
      const current = await identity(request), body = await bodyOf(request, pictureRequestLimit);
      return json(await createWorkspace(db, current.id, { requestId: body.requestId, name: field(body, "name", 2, 80), logo: body.logo }));
    }
    if (path === "/api/me/picture" && method === "PUT") {
      const current = await identity(request);
      const picture = readPicture((await bodyOf(request, pictureRequestLimit)).picture);
      const values = { pictureKey: picture.key, pictureBase64: picture.base64 };
      await db.insert(userPreferences).values({ userId: current.id, ...values }).onConflictDoUpdate({ target: userPreferences.userId, set: values });
      return json({ picture: picture.key });
    }
    if (path === "/api/me/password" && method === "POST") {
      const current = await identity(request);
      const body = await bodyOf(request);
      const before = body.currentPassword, next = body.newPassword;
      if (typeof before !== "string" || !before || before.length > 128) return fail(400, "Enter your current password.");
      if (typeof next !== "string" || next.length < 12 || next.length > 128) return fail(400, "Password must be 12–128 characters.");
      if (before === next) return fail(400, "Choose a password that is different from the current one.");
      const [actor] = await db.select().from(user).where(eq(user.id, current.id));
      let response: Response;
      if (managedIdentity) response = await issueManagedSession(actor.id, await managedIdentity.change(actor, before, next), request);
      else response = await db.transaction(async tx => {
        await tx.select({ id: user.id }).from(user).where(eq(user.id, actor.id)).for("update");
        const [credential] = await tx.select().from(account).where(and(eq(account.userId, actor.id), eq(account.providerId, "credential"))).for("update");
        if (!credential?.password || !await verifyPassword({ hash: credential.password, password: before })) return fail(400, "This is not your current password.");
        await tx.update(account).set({ password: await hashPassword(next), updatedAt: new Date() }).where(eq(account.id, credential.id));
        await tx.delete(session).where(eq(session.userId, actor.id));
        return createAuth(tx, authOptions).api.signInEmail({ body: { email: actor.email, password: next }, headers: request.headers, asResponse: true });
      });
      return new Response(JSON.stringify({ ok: response.ok }), { status: response.status, headers: response.headers });
    }
    if (path === "/api/invitations/accept" && method === "POST") {
      const current = await identity(request);
      const body = await bodyOf(request);
      const result = await db.transaction(tx => acceptInvitation(tx, current, field(body, "token", 64, 64)));
      return json(result);
    }
    const match = path.match(/^\/api\/companies\/([^/]+)(?:\/(.*))?$/);
    if (!match) return fail(404, "Not found.");
    const current = await identity(request);
    const companyId = match[1];
    const resource = match[2] ?? "";
    if (resource === "audit-log") {
      await activeMembership(db, companyId, current.id, true);
      if (method !== "GET") return fail(404, "Not found.");
      const params = new URL(request.url).searchParams;
      const parsePageParam = (key: string, fallback: number, min: number, max: number) => {
        const value = params.get(key);
        if (value === null) return fallback;
        if (!/^\d+$/.test(value)) return fail(400, `Invalid ${key}.`);
        const parsed = Number(value);
        if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return fail(400, `Invalid ${key}.`);
        return parsed;
      };
      const limit = parsePageParam("limit", 25, 1, 100);
      const offset = parsePageParam("offset", 0, 0, 100_000);
      const [events, total] = await Promise.all([
        db.select({ id: auditEvents.id, actorId: auditEvents.actor, actorName: user.name, action: auditEvents.action, target: auditEvents.target, timestamp: auditEvents.timestamp })
          .from(auditEvents).innerJoin(user, eq(user.id, auditEvents.actor)).where(eq(auditEvents.companyId, companyId))
          .orderBy(desc(auditEvents.timestamp), desc(auditEvents.id)).limit(limit).offset(offset),
        db.$count(auditEvents, eq(auditEvents.companyId, companyId)),
      ]);
      return json({ events: await auditTargetLabels(db, companyId, events), total, limit, offset });
    }
    const pictureMatch = resource.match(/^members\/([^/]+)\/picture\/([a-f0-9]{64})$/);
    if (pictureMatch && method === "GET") {
      const { status } = await anyMembership(db, companyId, current.id);
      if (status === "guest" && pictureMatch[1] !== current.id) return fail(404, "Picture not found.");
      const [row] = await db.select({ picture: userPreferences.pictureBase64 }).from(userPreferences)
        .innerJoin(memberships, and(eq(memberships.userId, userPreferences.userId), eq(memberships.companyId, companyId)))
        .where(and(eq(userPreferences.userId, pictureMatch[1]), eq(userPreferences.pictureKey, pictureMatch[2])));
      return pictureResponse(row?.picture, "private");
    }
    const pageResponse = await pageRoutes(request, method, companyId, resource, current.id);
    if (pageResponse) return pageResponse;
    if (!resource && method === "GET") {
      const membership = await anyMembership(db, companyId, current.id), guest = membership.status === "guest";
      const [company] = await db.select({ companyId: companies.companyId, name: companies.name, createdAt: companies.createdAt }).from(companies).where(eq(companies.companyId, companyId));
      const members = await db.select({ userId: user.id, name: user.name, email: user.email, role: memberships.role, status: memberships.status, joinedAt: memberships.createdAt, picture: userPreferences.pictureKey }).from(memberships)
        .innerJoin(user, eq(user.id, memberships.userId)).leftJoin(userPreferences, eq(userPreferences.userId, memberships.userId)).where(and(eq(memberships.companyId, companyId), guest ? eq(memberships.userId, current.id) : undefined));
      // A guest is told nothing about who else is here.
      if (guest) return json({ company: { companyId, name: company.name }, membership: { ...membership, role: "guest" }, members, groups: [], groupMembers: [], invitations: [] });
      const groupList = await db.select().from(groups).where(eq(groups.companyId, companyId));
      const groupMemberList = await db.select().from(groupMembers).where(eq(groupMembers.companyId, companyId));
      const invitationRows = membership.role === "admin" ? await db.select({
        id: invitations.id, email: invitations.email, expiresAt: invitations.expiresAt, usedAt: invitations.usedAt, role: invitations.role,
      }).from(invitations).where(and(eq(invitations.companyId, companyId), isNull(invitations.cancelledAt))).orderBy(desc(invitations.createdAt)) : [];
      // One invitation can have been emailed more than once; the last email is the one that counts.
      const emailJobs = invitationRows.length ? await db.select({ id: managedEmailJobs.subjectRef, status: managedEmailJobs.status }).from(managedEmailJobs)
        .where(and(eq(managedEmailJobs.kind, "invitation"), inArray(managedEmailJobs.subjectRef, invitationRows.map(row => row.id)))).orderBy(managedEmailJobs.expiresAt) : [];
      const emailStatus = new Map(emailJobs.map(job => [job.id, managedEmailLabel(job.status)]));
      const invitationList = invitationRows.map(row => ({ ...row, emailStatus: emailStatus.get(row.id) }));
      return json({ company, membership, members, groups: groupList, groupMembers: groupMemberList, invitations: invitationList });
    }
    if (resource === "logo" && method === "PUT") {
      const picture = readPicture((await bodyOf(request, pictureRequestLimit)).picture);
      await db.transaction(async tx => {
        await lockCompany(tx, companyId);
        await activeMembership(tx, companyId, current.id, true);
        await tx.update(companies).set({ logoKey: picture.key, logoBase64: picture.base64 }).where(eq(companies.companyId, companyId));
        await audit(tx, companyId, current.id, picture.key ? "company.logo_changed" : "company.logo_removed", companyId);
      });
      return json({ logo: logoPath(picture.key) });
    }
    if (!["POST", "PATCH", "DELETE"].includes(method)) return fail(404, "Not found.");
    const body = await bodyOf(request);
    let emailJob: string | undefined, sent = true;
    const result = await db.transaction(async tx => {
      const company = await lockCompany(tx, companyId);
      await activeMembership(tx, companyId, current.id, true);
      const logo = company.logoKey ? { logo: origin + logoPath(company.logoKey) } : {};
      if (!resource && method === "PATCH") {
        const name = field(body, "name", 2, 80);
        if (name !== company.name) {
          await tx.update(companies).set({ name }).where(eq(companies.companyId, companyId));
          await audit(tx, companyId, current.id, "company.renamed", companyId);
        }
        return { ok: true };
      }
      // The link an administrator can copy or send again. The one in the first email keeps working next to it.
      const shareUrl = async (invite: typeof invitations.$inferSelect) => {
        let token: string;
        try {
          if (!invite.shareTokenHash || !invite.shareTokenCiphertext) throw new Error("Invitation link is unavailable.");
          token = decryptInvitationToken(invite.shareTokenCiphertext, options.secret);
        } catch {
          token = randomBytes(32).toString("hex");
          await tx.update(invitations).set({ shareTokenHash: hash(token), shareTokenCiphertext: encryptInvitationToken(token, options.secret) }).where(eq(invitations.id, invite.id));
        }
        return `${origin}/invite#token=${token}`;
      };
      const inviteMatch = resource.match(/^invitations\/([^/]+)(?:\/(link|resend))?$/);
      if (inviteMatch) {
        const [, id, operation] = inviteMatch;
        const [invite] = await tx.select().from(invitations).where(and(eq(invitations.companyId, companyId), eq(invitations.id, id))).for("update");
        const expired = !!invite && invite.expiresAt <= new Date();
        if (!invite || invite.usedAt || invite.cancelledAt || (operation === "link" && expired)) return fail(404, "Pending invitation not found.");
        if (operation === "link" && method === "POST") return { url: await shareUrl(invite) };
        if (!operation && method === "PATCH") {
          if (!isWorkspaceRole(body.role)) return fail(400, "Choose Admin, Editor or Viewer.");
          if (body.role !== invite.role) {
            await tx.update(invitations).set({ role: body.role }).where(eq(invitations.id, id));
            await audit(tx, companyId, current.id, "invitation.role_changed", id);
          }
          return { ok: true };
        }
        if (!operation && method === "DELETE") {
          await tx.update(invitations).set({ cancelledAt: new Date() }).where(eq(invitations.id, id));
          await tx.update(pageInvitations).set({ cancelledAt: new Date() }).where(and(eq(pageInvitations.invitationId, id), isNull(pageInvitations.usedAt), isNull(pageInvitations.cancelledAt)));
          await audit(tx, companyId, current.id, "invitation.cancelled", id);
          return { ok: true };
        }
        if (operation === "resend" && method === "POST") {
          const sent = await tx.select({ key: managedEmailJobs.key, status: managedEmailJobs.status }).from(managedEmailJobs)
            .where(and(eq(managedEmailJobs.kind, "invitation"), eq(managedEmailJobs.subjectRef, id))).orderBy(managedEmailJobs.expiresAt);
          const last = sent.at(-1);
          if (last && !expired && (last.status === "pending" || last.status === "submitting")) { emailJob = last.key; return { ok: true, emailRequested: true }; }
          const expiresAt = new Date(Date.now() + invitationLifetime);
          await tx.update(invitations).set({ expiresAt, invitedBy: current.id }).where(eq(invitations.id, id));
          const message = { to: invite.email, kind: "invitation", company: company.name, url: await shareUrl(invite), ...logo } as const;
          if (mail.managed) {
            emailJob = `wiki-invite-${id}-${sent.length + 1}`;
            await stageManagedEmail(tx, mail.managed.secret, emailJob, id, message, expiresAt);
          } else await mail.send(message);
          await audit(tx, companyId, current.id, "invitation.sent_again", id);
          return { ok: true, ...(mail.managed ? { emailRequested: true } : {}) };
        }
        return fail(404, "Not found.");
      }
      if (resource === "invitations" && method === "POST") {
        const email = emailField(body);
        const role = body.role === undefined ? "editor" : isWorkspaceRole(body.role) ? body.role : fail(400, "Choose Admin, Editor or Viewer.");
        const [existing] = await tx.select({ name: user.name }).from(memberships).innerJoin(user, eq(memberships.userId, user.id))
          .where(and(eq(memberships.companyId, companyId), eq(user.email, email), eq(memberships.status, "active")));
        if (existing) fail(409, `${existing.name} is already a member of this workspace.`);
        const open = and(eq(invitations.companyId, companyId), eq(invitations.email, email), isNull(invitations.usedAt), isNull(invitations.cancelledAt));
        const [guest] = await tx.select({ name: user.name }).from(memberships).innerJoin(user, eq(memberships.userId, user.id))
          .where(and(eq(memberships.companyId, companyId), eq(user.email, email), eq(memberships.status, "guest")));
        if (guest) fail(409, `${guest.name} is a guest already. Make them a member in Settings, under Members.`);
        // From the Share window: the page the person starts with.
        const pageId = body.pageId === undefined ? undefined : field(body, "pageId", 36, 36), pageRole = role === "viewer" ? "viewer" as const : "editor" as const;
        if (pageId && await effectiveRole(tx, companyId, current.id, uuidPattern.test(pageId) ? pageId : randomUUID()) !== "editor") return fail(404, "Page not found.");
        if (mail.managed && !pageId) {
          const [previous] = await tx.select({ key: managedEmailJobs.key }).from(invitations)
            .innerJoin(managedEmailJobs, and(eq(managedEmailJobs.subjectRef, invitations.id), eq(managedEmailJobs.kind, "invitation")))
            .where(and(open, eq(invitations.invitedBy, current.id), eq(invitations.role, role), gt(invitations.expiresAt, new Date()),
              inArray(managedEmailJobs.status, ["pending", "submitting", "queued", "accepted", "uncertain"])))
            .limit(1);
          if (previous) {
            emailJob = previous.key;
            return { ok: true, emailRequested: true };
          }
        }
        // One person has one invitation: a new one replaces what was sent before, so an old role cannot be used by accident.
        const replaced = await tx.update(invitations).set({ cancelledAt: new Date() }).where(open).returning({ id: invitations.id });
        for (const old of replaced) {
          await audit(tx, companyId, current.id, "invitation.cancelled", old.id);
        }
        const token = randomBytes(32).toString("hex");
        const id = randomUUID();
        const expiresAt = new Date(Date.now() + invitationLifetime);
        await tx.insert(invitations).values({ id, companyId, email, tokenHash: hash(token), role, invitedBy: current.id, expiresAt });
        // Pages that waited for the earlier invitation wait for this one now.
        const waits = and(isNull(pageInvitations.usedAt), isNull(pageInvitations.cancelledAt));
        if (replaced.length) await tx.update(pageInvitations).set({ invitationId: id }).where(and(inArray(pageInvitations.invitationId, replaced.map(old => old.id)), waits));
        let about: Pick<Mail, "pageTitle" | "inviter" | "pageRole" | "joins"> = {};
        if (pageId) {
          const values = { role: pageRole, invitationId: id, invitedBy: current.id, expiresAt };
          const updated = await tx.update(pageInvitations).set(values).where(and(eq(pageInvitations.companyId, companyId), eq(pageInvitations.pageId, pageId), eq(pageInvitations.email, email), waits)).returning({ id: pageInvitations.id });
          if (!updated.length) await tx.insert(pageInvitations).values({ id: randomUUID(), companyId, pageId, email, ...values });
          const page = await pageOfInvitation(tx, { companyId, pageId, invitedBy: current.id });
          about = { pageTitle: page?.title || "Untitled", inviter: page?.inviter, pageRole, joins: role === "admin" ? "Admin" : role === "viewer" ? "Viewer" : "Editor" };
        }
        const message = { to: email, kind: "invitation", company: company.name, url: `${origin}/invite#token=${token}`, ...logo, ...about } as const;
        if (mail.managed) {
          emailJob = "wiki-invite-" + id;
          await stageManagedEmail(tx, mail.managed.secret, emailJob, id, message, expiresAt);
        } else if (pageId) {
          // The Share window offers the link when the email fails, so the invitation stays.
          sent = await mail.send(message).then(() => true, () => false);
        } else await mail.send(message);
        await audit(tx, companyId, current.id, "invitation.created", id);
        return { ok: true, ...(pageId ? { id, sent } : {}), ...(mail.managed ? { emailRequested: true } : {}) };
      }
      const memberMatch = resource.match(/^members\/([^/]+)$/);
      if (memberMatch && method === "PATCH") {
        const userId = memberMatch[1];
        const [target] = await tx.select().from(memberships).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId))).for("update");
        if (!target) return fail(404, "Member not found in this workspace.");
        if (target.status === "guest") {
          if (body.status === "active" && isWorkspaceRole(body.role)) {
            await tx.update(memberships).set({ status: "active", role: body.role }).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId)));
            await audit(tx, companyId, current.id, "membership.guest_became_member", `${userId}:${body.role}`);
            return { ok: true };
          }
          if (body.status !== "deactivated" || body.role !== undefined) return fail(400, "Make this guest a member with a role, or remove them.");
          await tx.delete(pageGrants).where(and(eq(pageGrants.companyId, companyId), eq(pageGrants.principalType, "user"), eq(pageGrants.principalId, userId)));
        } else if (target.status !== "active") fail(409, "This membership is already deactivated.");
        if (body.role !== undefined && body.status !== undefined) fail(400, "Change role or status separately.");
        if (body.role !== undefined && !isWorkspaceRole(body.role)) fail(400, "Choose Admin, Editor or Viewer.");
        if (body.status !== undefined && body.status !== "deactivated") fail(400, "Only deactivation is supported.");
        if (body.role === undefined && body.status === undefined) fail(400, "Choose a role change or deactivation.");
        if (target.role === "admin" && (body.role !== undefined && body.role !== "admin" || body.status === "deactivated")) {
          const admins = await tx.select().from(memberships).where(and(eq(memberships.companyId, companyId), eq(memberships.role, "admin"), eq(memberships.status, "active")));
          if (admins.length <= 1) fail(409, "Keep at least one active administrator. Promote another member first.");
        }
        if (body.status === "deactivated") {
          const [{ email }] = await tx.select({ email: user.email }).from(user).where(eq(user.id, userId)).for("update");
          // Other invitations that still wait for them would let them back in.
          await tx.update(invitations).set({ cancelledAt: new Date() }).where(and(eq(invitations.companyId, companyId), eq(invitations.email, email.toLowerCase()), isNull(invitations.usedAt), isNull(invitations.cancelledAt)));
          await tx.update(pageInvitations).set({ cancelledAt: new Date() }).where(and(eq(pageInvitations.companyId, companyId), eq(pageInvitations.email, email.toLowerCase()), isNull(pageInvitations.usedAt), isNull(pageInvitations.cancelledAt)));
          await tx.update(memberships).set({ status: "deactivated" }).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId)));
          // Every request asks for the membership again, so this workspace is closed at once. Someone who is in another one stays signed in there.
          const [elsewhere] = await tx.select({ companyId: memberships.companyId }).from(memberships).where(and(eq(memberships.userId, userId), inWorkspace)).limit(1);
          if (!elsewhere) await tx.delete(session).where(eq(session.userId, userId));
          await tx.delete(groupMembers).where(and(eq(groupMembers.companyId, companyId), eq(groupMembers.userId, userId)));
          await audit(tx, companyId, current.id, target.status === "guest" ? "membership.guest_removed" : "membership.deactivated", userId);
        } else if (body.role !== target.role) {
          await tx.update(memberships).set({ role: body.role as "admin" | "editor" | "viewer" }).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId)));
          await audit(tx, companyId, current.id, "membership.role_changed", `${userId}:${target.role}->${body.role}`);
        }
        return { ok: true };
      }
      if (resource === "groups" && method === "POST") {
        const id = randomUUID();
        const name = field(body, "name", 2, 80);
        await tx.insert(groups).values({ id, companyId, name });
        await audit(tx, companyId, current.id, "group.created", id);
        return { id };
      }
      const [, renameId] = resource.match(/^groups\/([^/]+)$/) ?? [];
      if (renameId) {
        const id = renameId, here = and(eq(groups.companyId, companyId), eq(groups.id, id));
        const [group] = await tx.select({ name: groups.name }).from(groups).where(here).for("update");
        if (!group) return fail(404, "This group is not in your workspace.");
        if (method === "PATCH") {
          const name = field(body, "name", 2, 80);
          if (name !== group.name) {
            await tx.update(groups).set({ name }).where(here);
            await audit(tx, companyId, current.id, "group.renamed", id);
          }
          return { ok: true };
        }
        if (method === "DELETE") {
          for (const grant of await tx.select().from(pageGrants).where(and(eq(pageGrants.companyId, companyId), eq(pageGrants.principalType, "group"), eq(pageGrants.principalId, id)))) {
            await dropGrant(tx, grant, { principalType: "user", principalId: current.id });
          }
          await tx.delete(groupMembers).where(and(eq(groupMembers.companyId, companyId), eq(groupMembers.groupId, id)));
          await tx.delete(groups).where(here);
          await audit(tx, companyId, current.id, "group.removed", `${id}:${group.name}`);
          return { ok: true };
        }
        return fail(404, "Not found.");
      }
      const groupMatch = resource.match(/^groups\/([^/]+)\/members\/([^/]+)$/);
      if (groupMatch && (method === "POST" || method === "DELETE")) {
        const groupId = groupMatch[1], userId = groupMatch[2];
        const [group] = await tx.select().from(groups).where(and(eq(groups.companyId, companyId), eq(groups.id, groupId)));
        if (!group) fail(404, "Group not found in this workspace.");
        await activeMembership(tx, companyId, userId);
        if (method === "POST") await tx.insert(groupMembers).values({ companyId, groupId, userId }).onConflictDoNothing();
        else await tx.delete(groupMembers).where(and(eq(groupMembers.companyId, companyId), eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
        await audit(tx, companyId, current.id, method === "POST" ? "group.member_added" : "group.member_removed", `${groupId}:${userId}`);
        return { ok: true };
      }
      return fail(404, "Not found.");
    });
    if (emailJob && mail.managed) await processManagedEmail(db, mail.managed, new Date(), emailJob).catch(() => {});
    if (emailJob && resource === "invitations" && body.pageId) {
      const [job] = await db.select({ status: managedEmailJobs.status }).from(managedEmailJobs).where(eq(managedEmailJobs.key, emailJob));
      return json({ ...result, sent: !!job && !["rejected", "expired"].includes(job.status) });
    }
    return json(result);
  }

  async function handle(request: Request, clientIp = "local"): Promise<Response> {
    const run = pending.then(async () => {
      let response: Response;
      try { response = await route(request, clientIp); }
      catch (error) {
        if (error instanceof HttpError) response = json({ message: error.message }, error.status);
        else if (error instanceof MailDeliveryError) response = json({ message: error.message }, error.status);
        else if (error instanceof APIError) response = json({ message: error.body?.message ?? "Authentication failed." }, error.statusCode);
        else {
          const code = (error as { code?: string; cause?: { code?: string } })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;
          if (code === "23505") response = json({ message: "This name or account already exists." }, 409);
          else { console.error("Request failed. No request data or credentials were logged."); response = json({ message: "Something went wrong. Please try again." }, 500); }
        }
      }
      if ([403, 404, 409].includes(response.status)) await auditDeniedMutation(request);
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store"); headers.set("Referrer-Policy", "no-referrer"); headers.set("X-Content-Type-Options", "nosniff");
      return new Response(response.body, { status: response.status, headers });
    });
    pending = run.catch(() => undefined);
    return run;
  }
  return { handle };
}
