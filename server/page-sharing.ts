import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Database, Transaction } from "./database.ts";
import { auditEvents, companies, groups, invitations, managedEmailJobs, memberships, pageGrants, pageInvitations, pages, user } from "./schema.ts";
import { bodyOf, fail, json } from "./http.ts";
import { notFound, pageAccess, type RouteContext } from "./access.ts";
import { recordActivity } from "./activity.ts";
import { decryptInvitationToken, encryptInvitationToken, invitationLifetime } from "./invitations.ts";
import { managedEmailLabel, processManagedEmail, stageManagedEmail } from "./managed-email.ts";
import { MailDeliveryError, type Mail, type MailProvider } from "./mail.ts";
import { affectedByGrantChange, notify } from "./notifications.ts";
import { activeMember, atLeast, effectiveRole, inWorkspace, type PageRole } from "./permissions.ts";
import { logoPath } from "./pictures.ts";
import { lockSharing } from "./sharing.ts";

// Sharing one page: with people of the workspace at once, with a new address by an invitation. Sharing only ever adds.
type Db = Database | Transaction;
type Invitation = typeof pageInvitations.$inferSelect;
type Principal = { principalType: "user" | "group"; principalId: string; role: PageRole };
export type Sender = { mail: MailProvider; origin: string; secret: string };
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const pageRoles = ["viewer", "commenter", "editor"];
const audit = (tx: Db, companyId: string, actor: string, action: string, target: string) => tx.insert(auditEvents).values({ id: randomUUID(), companyId, actor, action, target });
export const openInvitation = and(isNull(pageInvitations.usedAt), isNull(pageInvitations.cancelledAt));

/** Adds people to a page. Someone who may do as much already is left alone, so nobody loses anything. Returns who is new or may do more now. */
export async function addPeople(tx: Db, companyId: string, pageId: string, people: Principal[]) {
  const [page] = await tx.select({ inherits: pages.inherits }).from(pages).where(and(eq(pages.companyId, companyId), eq(pages.id, pageId)));
  const added: Principal[] = [];
  for (const { principalType, principalId, role } of people) {
    if (principalType === "user" && atLeast(await effectiveRole(tx, companyId, principalId, pageId), role)) continue;
    const mine = and(eq(pageGrants.companyId, companyId), eq(pageGrants.pageId, pageId), eq(pageGrants.principalType, principalType), eq(pageGrants.principalId, principalId));
    const [grant] = await tx.select({ id: pageGrants.id, role: pageGrants.role }).from(pageGrants).where(mine);
    if (grant && atLeast(grant.role, role)) continue;
    if (grant) await tx.update(pageGrants).set({ role }).where(eq(pageGrants.id, grant.id));
    else await tx.insert(pageGrants).values({ id: randomUUID(), companyId, pageId, principalType, principalId, role, additional: page.inherits });
    added.push({ principalType, principalId, role });
  }
  return added;
}

/** Whether an invitation still counts: not used or cancelled, in time, and its sender could still share the page. */
export async function invitationHolds(db: Db, invite: Invitation, now = new Date()) {
  if (invite.usedAt || invite.cancelledAt) return false;
  if (invite.invitationId) {
    const [whole] = await db.select().from(invitations).where(eq(invitations.id, invite.invitationId));
    if (!whole || whole.usedAt || whole.cancelledAt || whole.expiresAt <= now) return false;
  } else if (invite.expiresAt <= now) return false;
  const sender = await activeMember(db, invite.companyId, invite.invitedBy);
  return !!sender && sender.role !== "guest" && await effectiveRole(db, invite.companyId, invite.invitedBy, invite.pageId) === "editor";
}

export async function findPageInvitation(tx: Db, tokenHash: string) {
  const [invite] = await tx.select().from(pageInvitations).where(sql`${pageInvitations.tokenHash} = ${tokenHash} or ${pageInvitations.shareTokenHash} = ${tokenHash}`).for("update");
  return invite && !invite.invitationId && await invitationHolds(tx, invite) ? invite : null;
}

/** Gives the person what they accepted: the one page their link names, or with an invitation to the whole workspace every page that waits for their address.
 * A link to one page opens nothing else, because whoever shares that page can copy it and may not see the other ones. */
export async function redeemPages(tx: Db, companyId: string, person: { id: string; email: string }, accepted: { page: string } | { workspace: string }) {
  const waiting = await tx.select().from(pageInvitations).where(and(eq(pageInvitations.companyId, companyId), eq(pageInvitations.email, person.email.toLowerCase()), openInvitation, "page" in accepted ? eq(pageInvitations.id, accepted.page) : undefined)).orderBy(asc(pageInvitations.createdAt)).for("update");
  for (const invite of waiting) {
    if (invite.invitationId) {
      // It only counts while its sender could share the page.
      if (!("workspace" in accepted) || invite.invitationId !== accepted.workspace || await effectiveRole(tx, companyId, invite.invitedBy, invite.pageId) !== "editor") continue;
    } else if (!await invitationHolds(tx, invite)) continue;
    await addPeople(tx, companyId, invite.pageId, [{ principalType: "user", principalId: person.id, role: invite.role }]);
    await tx.update(pageInvitations).set({ usedAt: new Date() }).where(eq(pageInvitations.id, invite.id));
    await audit(tx, companyId, person.id, "page.invitation_accepted", invite.pageId);
  }
}

/** What the person who opens an invitation, and its email, is told about the page. */
export async function pageOfInvitation(db: Db, invite: Pick<Invitation, "companyId" | "pageId" | "invitedBy">) {
  const [row] = await db.select({ id: pages.id, title: pages.title, inviter: user.name }).from(pages).innerJoin(user, eq(user.id, invite.invitedBy)).where(and(eq(pages.companyId, invite.companyId), eq(pages.id, invite.pageId)));
  return row ?? null;
}

/** The link to copy. The one in the first email keeps working next to it. */
async function shareUrl(tx: Db, invite: Invitation, { origin, secret }: Sender) {
  let token: string;
  try {
    if (!invite.shareTokenHash || !invite.shareTokenCiphertext) throw new Error("Invitation link is unavailable.");
    token = decryptInvitationToken(invite.shareTokenCiphertext, secret);
  } catch {
    token = randomBytes(32).toString("hex");
    await tx.update(pageInvitations).set({ shareTokenHash: hash(token), shareTokenCiphertext: encryptInvitationToken(token, secret) }).where(eq(pageInvitations.id, invite.id));
  }
  return `${origin}/invite#token=${token}`;
}

type Letter = { id: string; mail: Mail; job?: string };
async function letter(tx: Db, invite: Invitation, sender: Sender): Promise<Letter> {
  const [company] = await tx.select({ name: companies.name, logoKey: companies.logoKey }).from(companies).where(eq(companies.companyId, invite.companyId));
  const page = await pageOfInvitation(tx, invite);
  const mail: Mail = { to: invite.email, kind: "invitation", company: company.name, url: await shareUrl(tx, invite, sender), ...(company.logoKey ? { logo: sender.origin + logoPath(company.logoKey) } : {}),
    pageTitle: page?.title || "Untitled", inviter: page?.inviter, pageRole: invite.role };
  if (!sender.mail.managed) return { id: invite.id, mail };
  const jobs = await tx.select({ key: managedEmailJobs.key, status: managedEmailJobs.status }).from(managedEmailJobs).where(and(eq(managedEmailJobs.kind, "invitation"), eq(managedEmailJobs.subjectRef, invite.id))).orderBy(asc(managedEmailJobs.expiresAt));
  const last = jobs.at(-1);
  // An email that is on its way already is not sent a second time.
  if (last && (last.status === "pending" || last.status === "submitting")) return { id: invite.id, mail, job: last.key };
  const job = `wiki-page-invite-${invite.id}-${jobs.length + 1}`;
  await stageManagedEmail(tx, sender.mail.managed.secret, job, invite.id, mail, invite.expiresAt);
  return { id: invite.id, mail, job };
}
/** Sends after everything is saved: an email that fails leaves the invitation, and the window offers its link. */
async function deliver(db: Database, { id, mail, job }: Letter, sender: Sender) {
  try {
    if (!sender.mail.managed || !job) { await sender.mail.send(mail); return { id, email: mail.to, sent: true }; }
    await processManagedEmail(db, sender.mail.managed, new Date(), job);
    const [row] = await db.select({ status: managedEmailJobs.status }).from(managedEmailJobs).where(eq(managedEmailJobs.key, job));
    return { id, email: mail.to, sent: !!row && !["rejected", "expired"].includes(row.status) };
  } catch (error) {
    if (!(error instanceof MailDeliveryError)) console.error("An invitation email could not be sent.");
    return { id, email: mail.to, sent: false };
  }
}

/** Open invitations of a page, for the people who can share it. */
export async function invitedTo(db: Db, companyId: string, pageId: string) {
  const rows = await db.select().from(pageInvitations).where(and(eq(pageInvitations.companyId, companyId), eq(pageInvitations.pageId, pageId), openInvitation)).orderBy(asc(pageInvitations.createdAt), asc(pageInvitations.email));
  return Promise.all(rows.map(async row => {
    const [job] = await db.select({ status: managedEmailJobs.status }).from(managedEmailJobs).where(and(eq(managedEmailJobs.kind, "invitation"), eq(managedEmailJobs.subjectRef, row.invitationId ?? row.id))).orderBy(sql`${managedEmailJobs.expiresAt} desc`).limit(1);
    return { id: row.id, email: row.email, role: row.role, workspaceInvitationId: row.invitationId, open: await invitationHolds(db, row), ...(job ? { emailStatus: managedEmailLabel(job.status) } : {}) };
  }));
}

const roleOf = (value: unknown) => typeof value === "string" && pageRoles.includes(value) ? value as PageRole : fail(400, "Choose Viewer, Commenter or Editor.");
export function shareEmail(value: unknown) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 && emailPattern.test(email) ? email : fail(400, `“${String(value).slice(0, 80)}” is not a valid email address.`);
}
const dailyInvitations = 200;
async function checkDailyInvitations(tx: Db, userId: string) {
  const [{ today }] = await tx.select({ today: sql<number>`count(*)::int` }).from(auditEvents).where(and(eq(auditEvents.actor, userId), inArray(auditEvents.action, ["page.invited", "page.invitation_sent_again"]), gt(auditEvents.timestamp, new Date(Date.now() - 86_400_000))));
  if (today >= dailyInvitations) fail(429, `One person can send ${dailyInvitations} invitations a day. Please go on tomorrow.`);
}

// POST pages/:id/share { people: [{ principalType, principalId }], emails: [], role }
async function share({ db, request, companyId, userId }: RouteContext, pageId: string, sender: Sender) {
  const body = await bodyOf(request), role = roleOf(body.role);
  const people = Array.isArray(body.people) ? body.people : [], emails = [...new Set((Array.isArray(body.emails) ? body.emails : []).map(shareEmail))];
  if (!people.length && !emails.length) fail(400, "Enter a name or an email address.");
  if (people.length > 50 || emails.length > 20) fail(400, "Share with up to 50 people and 20 new addresses at once.");
  const done = await db.transaction(async tx => {
    await lockSharing(tx, companyId);
    await pageAccess(tx, companyId, userId, pageId, "editor");
    const chosen: Principal[] = [], letters: Letter[] = [];
    for (const item of people) {
      const { principalType, principalId } = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      if ((principalType !== "user" && principalType !== "group") || typeof principalId !== "string") return fail(400, "Choose people and groups of this workspace.");
      chosen.push({ principalType, principalId, role });
    }
    for (const email of emails) {
      const [here] = await tx.select({ id: user.id }).from(memberships).innerJoin(user, eq(user.id, memberships.userId)).where(and(eq(memberships.companyId, companyId), eq(user.email, email), inWorkspace));
      if (here) {
        chosen.push({ principalType: "user", principalId: here.id, role });
        // They are in already, so nothing has to be accepted any more.
        await tx.update(pageInvitations).set({ usedAt: new Date() }).where(and(eq(pageInvitations.companyId, companyId), eq(pageInvitations.pageId, pageId), eq(pageInvitations.email, email), isNull(pageInvitations.invitationId), openInvitation));
        continue;
      }
      const expiresAt = new Date(Date.now() + invitationLifetime);
      const [waiting] = await tx.select().from(pageInvitations).where(and(eq(pageInvitations.companyId, companyId), eq(pageInvitations.pageId, pageId), eq(pageInvitations.email, email), openInvitation)).for("update");
      // Someone who waits for the whole workspace is not made a guest instead.
      if (waiting?.invitationId && await invitationHolds(tx, waiting)) { await tx.update(pageInvitations).set({ role }).where(eq(pageInvitations.id, waiting.id)); continue; }
      await checkDailyInvitations(tx, userId);
      const values = { role, invitedBy: userId, expiresAt, invitationId: null };
      const [invite] = waiting ? await tx.update(pageInvitations).set(values).where(eq(pageInvitations.id, waiting.id)).returning()
        : await tx.insert(pageInvitations).values({ id: randomUUID(), companyId, pageId, email, ...values }).returning();
      letters.push(await letter(tx, invite, sender));
      await audit(tx, companyId, userId, "page.invited", `${pageId}:${email}`);
    }
    for (const person of chosen) if (person.principalType === "user" ? !await activeMember(tx, companyId, person.principalId) : !(await tx.select({ id: groups.id }).from(groups).where(and(eq(groups.companyId, companyId), eq(groups.id, person.principalId)))).length) return fail(400, "Choose people and groups of this workspace.");
    const added = await addPeople(tx, companyId, pageId, chosen);
    if (added.length) {
      await audit(tx, companyId, userId, "page.grants_changed", pageId);
      await notify(tx, companyId, { recipients: await affectedByGrantChange(tx, companyId, [], added), kind: "access", pageId, actorId: userId });
    }
    if (added.length || letters.length) await recordActivity(tx, companyId, pageId, userId, "access_changed");
    return { letters, added: added.map(({ principalType, principalId }) => ({ principalType, principalId })) };
  });
  const invited = [];
  for (const item of done.letters) invited.push(await deliver(db, item, sender));
  return json({ added: done.added, invited });
}
// Everything under pages/:id/share: POST shares; share/:invitation takes PATCH { role }, DELETE, POST …/resend and POST …/link.
export async function shareRoute(context: RouteContext, pageId: string, sender: Sender) {
  const { db, request, method, companyId, userId, parts } = context, [, , , id, operation] = parts;
  if (parts.length === 3 && method === "POST") return share(context, pageId, sender);
  if (!id || parts.length > 5) return notFound();
  const body = await bodyOf(request);
  const result = await db.transaction(async tx => {
    await lockSharing(tx, companyId);
    await pageAccess(tx, companyId, userId, pageId, "editor");
    const [invite] = await tx.select().from(pageInvitations).where(and(eq(pageInvitations.companyId, companyId), eq(pageInvitations.pageId, pageId), eq(pageInvitations.id, id), openInvitation)).for("update");
    // An invitation to the workspace belongs to the admins, under Settings.
    if (!invite || invite.invitationId) return notFound("Invitation");
    const change = (values: Partial<Invitation>) => tx.update(pageInvitations).set(values).where(eq(pageInvitations.id, id)).returning();
    if (!operation && method === "PATCH") { await change({ role: roleOf(body.role) }); await audit(tx, companyId, userId, "page.invitation_changed", pageId); return { ok: true }; }
    if (!operation && method === "DELETE") { await change({ cancelledAt: new Date() }); await audit(tx, companyId, userId, "page.invitation_cancelled", pageId); return { ok: true }; }
    if (operation === "link" && method === "POST") return await invitationHolds(tx, invite) ? { url: await shareUrl(tx, invite, sender) } : fail(409, "This invitation is not valid any more. Send it again first.");
    if (operation === "resend" && method === "POST") {
      await checkDailyInvitations(tx, userId);
      const [again] = await change({ invitedBy: userId, expiresAt: new Date(Date.now() + invitationLifetime) });
      await audit(tx, companyId, userId, "page.invitation_sent_again", pageId);
      return { letter: await letter(tx, again, sender) };
    }
    return notFound();
  });
  return json("letter" in result && result.letter ? await deliver(db, result.letter, sender) : result);
}
