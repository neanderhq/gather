import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, like, lte } from "drizzle-orm";
import type { Database, Transaction } from "./database.ts";
import { decryptInvitationToken, encryptInvitationToken } from "./invitations.ts";
import { managedEmailJobs, invitations, memberships, pageInvitations, notifications, pages, user, verification } from "./schema.ts";
import { effectiveRole, inWorkspace } from "./permissions.ts";
import { reviewState } from "./review.ts";
import { wantsEmail } from "./preferences.ts";
import { EmailApiError, type EmailReceipt, type ManagedEmailApi } from "./managed-email-api.ts";
import { invitationHolds } from "./page-sharing.ts";
import { formattedEmail, type Mail, type MailProvider } from "./mail.ts";

type Job = typeof managedEmailJobs.$inferSelect;
type State = Job["status"];
const dueStates: State[] = ["pending", "submitting", "queued", "uncertain"];
const minute = 60_000;
const hour = 60 * minute;

export function managedEmailLabel(state: State) {
  return state === "submitting" ? "uncertain" : state;
}

export function passwordResetEmailKey(token: string) {
  return "wiki-reset-" + createHash("sha256").update(token).digest("hex");
}

export function createManagedMail(api: ManagedEmailApi, secret: string): MailProvider {
  return {
    kind: "delivery",
    managed: { api, secret: secret + "\0managed-email" },
    async send() { throw new Error("Managed email must be saved with the application action before submitting."); },
  };
}

export async function stageManagedEmail(db: Database | Transaction, secret: string, key: string, subjectRef: string, mail: Mail, expiresAt: Date, now = new Date()) {
  const body = JSON.stringify({ to: mail.to, ...formattedEmail(mail) });
  const [saved] = await db.insert(managedEmailJobs).values({
    key, kind: mail.kind, subjectRef, payload: encryptInvitationToken(JSON.stringify({ body, to: mail.to, url: mail.url }), secret),
    expiresAt: new Date(Math.min(expiresAt.getTime(), now.getTime() + hour)), nextAt: now,
  }).onConflictDoNothing().returning({ status: managedEmailJobs.status });
  if (saved) return saved;
  const [existing] = await db.select({ status: managedEmailJobs.status }).from(managedEmailJobs).where(eq(managedEmailJobs.key, key));
  return existing;
}

export async function outstandingReset(db: Transaction, actorId: string, now: Date) {
  // A repeated press within a minute is the same request. After that the person really wants another email.
  const tokens = await db.select({ identifier: verification.identifier }).from(verification).where(and(
    eq(verification.value, actorId), like(verification.identifier, "reset-password:%"), gt(verification.expiresAt, now),
    gt(verification.createdAt, new Date(now.getTime() - minute)),
  ));
  const keys = tokens.map(row => passwordResetEmailKey(row.identifier.slice("reset-password:".length)));
  if (!keys.length) return;
  const [existing] = await db.select({ key: managedEmailJobs.key }).from(managedEmailJobs).where(and(
    eq(managedEmailJobs.kind, "password-reset"), eq(managedEmailJobs.subjectRef, actorId),
    inArray(managedEmailJobs.key, keys), inArray(managedEmailJobs.status, [...dueStates, "accepted"]),
  )).limit(1);
  return existing?.key;
}

// People who are in a workspace, or are invited (back) to one, can set a new password.
async function mayRecover(db: Database | Transaction, userId: string, email: string, now: Date) {
  const [member] = await db.select({ id: memberships.userId }).from(memberships).where(and(eq(memberships.userId, userId), inWorkspace)).limit(1);
  if (member) return true;
  const [invite] = await db.select({ id: invitations.id }).from(invitations)
    .where(and(eq(invitations.email, email), isNull(invitations.usedAt), isNull(invitations.cancelledAt), gt(invitations.expiresAt, now))).limit(1);
  if (invite) return true;
  const [page] = await db.select({ id: pageInvitations.id }).from(pageInvitations)
    .where(and(eq(pageInvitations.email, email), isNull(pageInvitations.usedAt), isNull(pageInvitations.cancelledAt), gt(pageInvitations.expiresAt, now))).limit(1);
  return Boolean(page);
}

async function permitted(db: Database | Transaction, job: Job, to: string, url: string, now: Date) {
  if (job.kind === "invitation") {
    const [page] = await db.select().from(pageInvitations).where(eq(pageInvitations.id, job.subjectRef));
    if (page) return page.email === to && await invitationHolds(db, page, now);
    const [row] = await db.select().from(invitations).where(eq(invitations.id, job.subjectRef));
    if (!row || row.email !== to || row.usedAt || row.cancelledAt || row.expiresAt <= now) return false;
    const [admin] = await db.select({ id: memberships.userId }).from(memberships).where(and(
      eq(memberships.companyId, row.companyId), eq(memberships.userId, row.invitedBy),
      eq(memberships.status, "active"), eq(memberships.role, "admin"),
    ));
    return Boolean(admin);
  }
  if (job.kind === "password-reset") {
    const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
    if (!token) return false;
    const [row] = await db.select({ id: user.id }).from(verification)
      .innerJoin(user, and(eq(verification.value, user.id), eq(user.email, to)))
      .where(and(eq(verification.identifier, "reset-password:" + token), eq(user.id, job.subjectRef), gt(verification.expiresAt, now))).limit(1);
    return Boolean(row) && await mayRecover(db, job.subjectRef, to, now);
  }
  const [row] = await db.select({
    companyId: notifications.companyId, recipientId: notifications.recipientId,
    pageId: pages.id, archivedAt: pages.archivedAt, email: user.email, dedupeKey: notifications.dedupeKey,
    createdAt: pages.createdAt, lastReviewedAt: pages.lastReviewedAt, reviewIntervalDays: pages.reviewIntervalDays,
  }).from(notifications)
    .innerJoin(user, eq(user.id, notifications.recipientId))
    .innerJoin(pages, and(eq(pages.id, notifications.pageId), eq(pages.companyId, notifications.companyId)))
    .where(eq(notifications.id, job.subjectRef));
  if (!row || row.archivedAt || row.email !== to || !await effectiveRole(db, row.companyId, row.recipientId, row.pageId)) return false;
  if (!await wantsEmail(db, row.recipientId, job.kind === "review-reminder" ? "review" : "mention")) return false;
  if (job.kind !== "review-reminder") return true;
  const review = reviewState(row, now);
  return review.due && row.dedupeKey === `review_due:${row.pageId}:${review.dueAt!.toISOString()}`;
}

export async function processManagedEmail(db: Database | Transaction, managed: NonNullable<MailProvider["managed"]>, now = new Date(), key?: string) {
  const nextAt = new Date(now.getTime() + minute);
  const job = await db.transaction(async tx => {
    const [row] = await tx.select().from(managedEmailJobs).where(and(
      key ? eq(managedEmailJobs.key, key) : undefined, lte(managedEmailJobs.nextAt, now),
      inArray(managedEmailJobs.status, dueStates),
    )).orderBy(asc(managedEmailJobs.nextAt), asc(managedEmailJobs.key)).limit(1).for("update", { skipLocked: true });
    if (!row) return;
    await tx.update(managedEmailJobs).set({ nextAt, status: row.status === "pending" ? "submitting" : row.status }).where(eq(managedEmailJobs.key, row.key));
    return row;
  });
  if (!job) return false;
  const update = (values: Partial<typeof managedEmailJobs.$inferInsert>) => db.update(managedEmailJobs).set(values)
    .where(and(eq(managedEmailJobs.key, job.key), eq(managedEmailJobs.nextAt, nextAt)));
  try {
    const signal = AbortSignal.timeout(6_000);
    let receipt: EmailReceipt | null = job.status === "pending" ? null : await managed.api.request("GET", job.key, undefined, signal);
    if (!receipt && (job.status === "pending" || job.status === "submitting") && job.payload && job.expiresAt > now) {
      const { body, to, url } = JSON.parse(decryptInvitationToken(job.payload, managed.secret)) as { body: string; to: string; url: string };
      if (await permitted(db, job, to, url, now)) receipt = await managed.api.request("POST", job.key, body, signal);
    }
    if (!receipt) {
      // An earlier submission may still be visible later. Do not turn its missing receipt into a new job.
      await update(job.status === "pending"
        ? { status: "expired", payload: null }
        : { status: job.status === "queued" ? "queued" : "uncertain", payload: null, nextAt: new Date(now.getTime() + 10 * minute) });
      return true;
    }
    await update({
      status: receipt.status, payload: null,
      providerMessageId: receipt.status === "accepted" ? receipt.provider_message_id : null,
      errorCode: receipt.status === "rejected" ? receipt.error_code : null,
      retryAt: receipt.status === "uncertain" && receipt.retry_at ? new Date(receipt.retry_at * 1000) : null,
      ...(receipt.status === "uncertain" && job.expiresAt <= now ? { nextAt: new Date(now.getTime() + 10 * minute) } : {}),
    });
    return true;
  } catch (error) {
    if (error instanceof EmailApiError && error.status === 409) {
      await update({ status: "uncertain", payload: null, errorCode: "request_conflict", nextAt: new Date("9999-01-01T00:00:00Z") });
      return true;
    }
    if (job.expiresAt <= now) await update({ payload: null, nextAt: new Date(now.getTime() + 10 * minute) });
    return true;
  }
}
