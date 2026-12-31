import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { commentMessages, commentReactions, commentThreads, companies, groupMembers, notifications, pages, user, managedEmailJobs } from "./schema.ts";
import { managedEmailLabel, processManagedEmail, stageManagedEmail } from "./managed-email.ts";
import { json } from "./http.ts";
import { effectiveRole, visibleRoles, type PageRole } from "./permissions.ts";
import { memberNames, notFound, uuidPattern, type Db, type RouteContext } from "./access.ts";
import { createReviewDueNotifications, duePages } from "./review.ts";
import { MailDeliveryError, MailUnavailableError, type MailProvider } from "./mail.ts";
import { wantsEmail } from "./preferences.ts";

// In-app notifications. A notification is only created for someone who can view the page at that moment, and the
// list only ever shows notifications whose page the recipient can still view. Others are hidden, titles included.
type Kind = "mention" | "comment" | "access" | "review_due";

// Notifies each recipient (never the actor) who is an active member and can at least view the page. Returns who was notified.
export async function notify(db: Db, companyId: string, input: { recipients: Iterable<string>; kind: Kind; pageId: string; actorId: string | null; threadId?: string }) {
  const notified: string[] = [];
  for (const recipientId of new Set(input.recipients)) {
    if (recipientId === input.actorId || !await effectiveRole(db, companyId, recipientId, input.pageId)) continue;
    await db.insert(notifications).values({ id: randomUUID(), companyId, recipientId, kind: input.kind, pageId: input.pageId, actorId: input.actorId, threadId: input.threadId ?? null,
      emailStatus: input.kind === "mention" ? "pending" : "not_applicable" });
    notified.push(recipientId);
  }
  return notified;
}

type Grant = { principalType: "user" | "group"; principalId: string; role: PageRole };
// Users whose grant on a page was added, removed or changed. Group grants expand to the group's current members.
export async function affectedByGrantChange(db: Db, companyId: string, before: Grant[], after: Grant[]) {
  const key = (grant: Grant) => `${grant.principalType}:${grant.principalId}`;
  const old = new Map(before.map(grant => [key(grant), grant])), next = new Map(after.map(grant => [key(grant), grant]));
  const changed = [...new Set([...old.keys(), ...next.keys()])].filter(id => old.get(id)?.role !== next.get(id)?.role).map(id => (old.get(id) ?? next.get(id))!);
  const users = new Set(changed.filter(grant => grant.principalType === "user").map(grant => grant.principalId));
  const groupIds = changed.filter(grant => grant.principalType === "group").map(grant => grant.principalId);
  if (groupIds.length) {
    const rows = await db.select({ userId: groupMembers.userId }).from(groupMembers).where(and(eq(groupMembers.companyId, companyId), inArray(groupMembers.groupId, groupIds)));
    for (const row of rows) users.add(row.userId);
  }
  return users;
}

// A request can refresh its user's due reminders before the next scheduled run.
// Both paths deduplicate reminders by page, due date and permitted owner.
export async function reviewDueNotifications(db: Db, companyId: string, userId: string, now = new Date()): Promise<number> {
  return createReviewDueNotifications(db, companyId, userId, now);
}

// The caller's notifications on pages they can still view. Anything else is left out without revealing it.
async function visibleNotifications(db: Db, companyId: string, userId: string) {
  await reviewDueNotifications(db, companyId, userId);
  const rows = await db.select().from(notifications).where(and(eq(notifications.companyId, companyId), eq(notifications.recipientId, userId)))
    .orderBy(desc(notifications.createdAt));
  const roles = await visibleRoles(db, companyId, userId);
  return rows.filter(row => !row.pageId || roles.has(row.pageId));
}

// Reactions to the caller's own comments, one line for each comment. They are not stored a second time: a reaction that is
// taken back takes its line along. There is never an email about them.
async function reactionNotices(db: Db, companyId: string, userId: string) {
  const rows = await db.select({ messageId: commentReactions.messageId, userId: commentReactions.userId, emoji: commentReactions.emoji, createdAt: commentReactions.createdAt, seenAt: commentReactions.seenAt, threadId: commentThreads.id, pageId: commentThreads.pageId })
    .from(commentReactions).innerJoin(commentMessages, and(eq(commentMessages.companyId, commentReactions.companyId), eq(commentMessages.id, commentReactions.messageId)))
    .innerJoin(commentThreads, and(eq(commentThreads.companyId, commentMessages.companyId), eq(commentThreads.id, commentMessages.threadId)))
    .where(and(eq(commentReactions.companyId, companyId), eq(commentMessages.authorId, userId), isNull(commentMessages.deletedAt), ne(commentReactions.userId, userId))).orderBy(desc(commentReactions.createdAt));
  if (!rows.length) return [];
  const roles = await visibleRoles(db, companyId, userId), comments = new Map<string, typeof rows>();
  for (const row of rows) if (roles.has(row.pageId)) comments.set(row.messageId, [...comments.get(row.messageId) ?? [], row]);
  return [...comments].map(([messageId, all]) => {
    // With something new, the line tells only that.
    const fresh = all.filter(row => !row.seenAt), told = fresh.length ? fresh : all;
    return { id: messageId, messageId, threadId: told[0].threadId, pageId: told[0].pageId, people: [...new Set(told.map(row => row.userId))], emojis: [...new Set(told.map(row => row.emoji))], createdAt: told[0].createdAt, readAt: fresh.length ? null : all[0].seenAt };
  });
}
const seen = (db: Db, companyId: string, messageIds: string[]) => db.update(commentReactions).set({ seenAt: new Date() })
  .where(and(eq(commentReactions.companyId, companyId), inArray(commentReactions.messageId, messageIds), isNull(commentReactions.seenAt)));

const notificationKey = (id: string) => "wiki-notification-" + id;

async function notificationEmailStatus(db: Db, row: Pick<typeof notifications.$inferSelect, "id" | "emailStatus" | "emailError" | "emailAttempts">, managed: boolean) {
  if (managed) {
    const [job] = await db.select({ status: managedEmailJobs.status }).from(managedEmailJobs).where(eq(managedEmailJobs.key, notificationKey(row.id)));
    if (job) return { emailStatus: managedEmailLabel(job.status), emailError: null };
    if (row.emailAttempts > 0 && !["sent", "not_applicable"].includes(row.emailStatus)) {
      return { emailStatus: "uncertain" as const, emailError: "This email was attempted before the managed mail upgrade. Its acceptance cannot be confirmed." };
    }
  }
  return { emailStatus: row.emailStatus, emailError: row.emailError };
}

export async function deliverNotificationEmail(db: Db, mail: MailProvider, origin: string, companyId: string, id: string, recipientId: string, now = new Date(), signal?: AbortSignal) {
  if (mail.managed) {
    const managed = mail.managed;
    const row = await db.transaction(async tx => {
      const [notice] = await tx.select().from(notifications).where(and(
        eq(notifications.companyId, companyId), eq(notifications.id, id), eq(notifications.recipientId, recipientId),
      )).for("update");
      if (!notice) return notFound("Notification");
      if (notice.emailStatus !== "pending" || notice.emailAttempts > 0 || !notice.pageId) return notice;
      if (!await effectiveRole(tx, companyId, recipientId, notice.pageId) || !await wantsEmail(tx, recipientId, notice.kind === "mention" ? "mention" : "review")) {
        await tx.update(notifications).set({ emailStatus: "not_applicable" }).where(eq(notifications.id, id));
        return { ...notice, emailStatus: "not_applicable" as const };
      }
      const [details] = await tx.select({ email: user.email, pageTitle: pages.title, companyName: companies.name }).from(pages)
        .innerJoin(companies, eq(companies.companyId, pages.companyId))
        .innerJoin(user, eq(user.id, recipientId))
        .where(and(eq(pages.companyId, companyId), eq(pages.id, notice.pageId)));
      if (!details) return notice;
      await stageManagedEmail(tx, managed.secret, notificationKey(id), id, {
        to: details.email, company: details.companyName, pageTitle: details.pageTitle || "Untitled",
        kind: notice.kind === "mention" ? "mention" : "review-reminder",
        url: `${origin}/p/${notice.pageId}?company=${encodeURIComponent(companyId)}`,
      }, new Date(now.getTime() + 60 * 60_000), now);
      await tx.update(notifications).set({ emailStatus: "sending" }).where(eq(notifications.id, id));
      return notice;
    });
    return notificationEmailStatus(db, row, true);
  }
  const staleBefore = new Date(now.getTime() - 5 * 60_000);
  const [claimed] = await db.update(notifications).set({ emailStatus: "sending", emailError: null, emailAttempts: sql`${notifications.emailAttempts} + 1`, emailAttemptedAt: now,
    emailLegacyText: sql`coalesce(${notifications.emailLegacyText}, ${notifications.emailAttempts} > 0)` })
    .where(and(eq(notifications.companyId, companyId), eq(notifications.id, id), eq(notifications.recipientId, recipientId),
      or(inArray(notifications.emailStatus, ["pending", "failed", "unavailable"]), and(eq(notifications.emailStatus, "sending"), lt(notifications.emailAttemptedAt, staleBefore)))))
    .returning({ id: notifications.id, kind: notifications.kind, pageId: notifications.pageId, attempts: notifications.emailAttempts, createdAt: notifications.createdAt, legacy: notifications.emailLegacyText });
  if (!claimed) return db.select({ emailStatus: notifications.emailStatus, emailError: notifications.emailError }).from(notifications)
    .where(and(eq(notifications.companyId, companyId), eq(notifications.id, id), eq(notifications.recipientId, recipientId))).then(rows => rows[0] ?? notFound("Notification"));
  try {
    if (!await effectiveRole(db, companyId, recipientId, claimed.pageId!) || !await wantsEmail(db, recipientId, claimed.kind === "mention" ? "mention" : "review")) {
      await db.update(notifications).set({ emailStatus: "not_applicable", emailError: null }).where(and(eq(notifications.companyId, companyId), eq(notifications.id, id)));
      return { emailStatus: "not_applicable" as const, emailError: null };
    }
    const [details] = await db.select({ email: user.email, pageTitle: pages.title, companyName: companies.name }).from(notifications)
      .innerJoin(user, eq(user.id, notifications.recipientId)).leftJoin(pages, and(eq(pages.companyId, notifications.companyId), eq(pages.id, notifications.pageId)))
      .innerJoin(companies, eq(companies.companyId, notifications.companyId))
      .where(and(eq(notifications.companyId, companyId), eq(notifications.id, id), eq(notifications.recipientId, recipientId)));
    if (!details || !claimed.pageId) throw new Error("The notification page is no longer available.");
    await mail.send({ to: details.email, kind: claimed.kind === "mention" ? "mention" : "review-reminder", company: details.companyName,
      pageTitle: details.pageTitle ?? "Untitled", url: `${origin}/p/${claimed.pageId}?company=${encodeURIComponent(companyId)}`, idempotencyKey: notificationKey(id),
      ...(claimed.legacy ? { legacyTextOnly: true } : {}) }, signal ? { signal } : undefined);
    await db.update(notifications).set({ emailStatus: "sent", emailError: null }).where(and(eq(notifications.companyId, companyId), eq(notifications.id, id)));
    return { emailStatus: "sent" as const, emailError: null };
  } catch (error) {
    const unavailable = error instanceof MailUnavailableError;
    const retryBudget = signal?.aborted && mail.stableAttemptKeys && claimed.attempts < 3 &&
      now.getTime() - claimed.createdAt.getTime() < 23 * 60 * 60_000;
    const emailStatus = retryBudget ? "pending" : unavailable ? "unavailable" : "failed";
    const emailError = emailStatus === "pending" ? null
      : error instanceof MailDeliveryError ? error.message.slice(0, 500) : "Email could not be delivered. Please retry.";
    await db.update(notifications).set({ emailStatus, emailError }).where(and(eq(notifications.companyId, companyId), eq(notifications.id, id)));
    return { emailStatus, emailError };
  }
}

export async function sweepReviewDueReminders(db: Db, mail: MailProvider, origin: string, clock: () => Date = () => new Date()) {
  const now = clock();
  const workspaces = await db.select({ companyId: companies.companyId }).from(companies);
  let created = 0;
  for (const { companyId } of workspaces) {
    const due = await duePages(db, companyId, undefined, now);
    const owners = new Map<string, string[]>();
    for (const { page } of due) owners.set(page.ownerId, [...(owners.get(page.ownerId) ?? []), page.id]);
    for (const [ownerId, pageIds] of owners) {
      created += await createReviewDueNotifications(db, companyId, ownerId, now);
      const pending = await db.select({ id: notifications.id, recipientId: notifications.recipientId }).from(notifications)
        .where(and(eq(notifications.companyId, companyId), eq(notifications.recipientId, ownerId), eq(notifications.kind, "review_due"),
          eq(notifications.emailStatus, "pending"), inArray(notifications.pageId, pageIds)));
      for (const notification of pending) await deliverNotificationEmail(db, mail, origin, companyId, notification.id, notification.recipientId, now);
    }
  }
  return created;
}

export async function deliverPendingNotificationEmails(db: Db, mail: MailProvider, origin: string, companyId: string, recipientId?: string) {
  const pending = await db.select({ id: notifications.id, recipientId: notifications.recipientId }).from(notifications)
    .where(and(eq(notifications.companyId, companyId), eq(notifications.emailStatus, "pending"),
      mail.managed ? eq(notifications.emailAttempts, 0) : undefined, recipientId ? eq(notifications.recipientId, recipientId) : undefined))
    .orderBy(notifications.createdAt).limit(100);
  for (const notification of pending) await deliverNotificationEmail(db, mail, origin, companyId, notification.id, notification.recipientId);
}

// GET notifications, GET notifications/unread-count, POST notifications/read-all, POST notifications/:id/read
export async function notificationRoute({ db, method, companyId, userId, parts }: RouteContext, mail: MailProvider, origin: string) {
  if (parts.length === 1 && method === "GET") {
    await reviewDueNotifications(db, companyId, userId);
    await deliverPendingNotificationEmails(db, mail, origin, companyId, userId);
    const all = await visibleNotifications(db, companyId, userId);
    const reactions = await reactionNotices(db, companyId, userId);
    const newest = [...all, ...reactions].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime()).slice(0, 100);
    const pageIds = [...new Set(newest.map(row => row.pageId).filter((id): id is string => !!id))];
    const about = new Map(pageIds.length ? (await db.select({ id: pages.id, title: pages.title, icon: pages.icon }).from(pages)
      .where(and(eq(pages.companyId, companyId), inArray(pages.id, pageIds)))).map(row => [row.id, row]) : []);
    const names = await memberNames(db, companyId), called = (id: string | null) => id ? names.get(id) ?? "Former member" : null;
    // The comment it is about was written together with the notification, so both carry the same time.
    const threadIds = [...new Set(newest.flatMap(row => row.threadId ?? []))];
    const messages = new Map((threadIds.length ? await db.select({ id: commentMessages.id, threadId: commentMessages.threadId, createdAt: commentMessages.createdAt }).from(commentMessages)
      .where(and(eq(commentMessages.companyId, companyId), inArray(commentMessages.threadId, threadIds))) : []).map(row => [`${row.threadId} ${row.createdAt.getTime()}`, row.id]));
    const where = (pageId: string | null) => ({ pageId, pageTitle: pageId ? about.get(pageId)?.title ?? "" : null, pageIcon: about.get(pageId ?? "")?.icon ?? null });
    return json({
      notifications: await Promise.all(newest.map(async row => "emojis" in row ? { id: row.id, kind: "reaction", ...where(row.pageId), threadId: row.threadId, messageId: row.messageId,
        actorId: row.people[0], actorName: called(row.people[0]), others: row.people.length - 1, emojis: row.emojis.slice(0, 6), createdAt: row.createdAt, readAt: row.readAt, emailStatus: "not_applicable", emailError: null } : { id: row.id, kind: row.kind, ...where(row.pageId), threadId: row.threadId, messageId: messages.get(`${row.threadId} ${row.createdAt.getTime()}`) ?? null,
        actorId: row.actorId, actorName: called(row.actorId), createdAt: row.createdAt, readAt: row.readAt,
        ...await notificationEmailStatus(db, row, Boolean(mail.managed)) })),
      unread: [...all, ...reactions].filter(row => !row.readAt).length,
    });
  }
  if (parts.length === 2 && parts[1] === "unread-count" && method === "GET") {
    await reviewDueNotifications(db, companyId, userId);
    await deliverPendingNotificationEmails(db, mail, origin, companyId, userId);
    return json({ unread: [...await visibleNotifications(db, companyId, userId), ...await reactionNotices(db, companyId, userId)].filter(row => !row.readAt).length });
  }
  if (parts.length === 3 && parts[2] === "retry-email" && method === "POST") {
    const id = parts[1];
    if (!uuidPattern.test(id)) return notFound("Notification");
    await visibleNotifications(db, companyId, userId).then(rows => rows.find(row => row.id === id) ?? notFound("Notification"));
    const result = await deliverNotificationEmail(db, mail, origin, companyId, id, userId);
    if (mail.managed) {
      await processManagedEmail(db, mail.managed, new Date(), notificationKey(id));
      const [row] = await db.select().from(notifications).where(eq(notifications.id, id));
      const status = await notificationEmailStatus(db, row, true);
      return json({ ok: status.emailStatus === "accepted" || status.emailStatus === "sent", ...status });
    }
    return json({ ok: result.emailStatus === "sent", emailStatus: result.emailStatus, emailError: result.emailError });
  }
  if (parts.length === 2 && parts[1] === "read-all" && method === "POST") {
    const ids = (await visibleNotifications(db, companyId, userId)).filter(row => !row.readAt).map(row => row.id);
    if (ids.length) await db.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.companyId, companyId), eq(notifications.recipientId, userId), inArray(notifications.id, ids)));
    const reacted = (await reactionNotices(db, companyId, userId)).filter(row => !row.readAt).map(row => row.id);
    if (reacted.length) await seen(db, companyId, reacted);
    return json({ ok: true, unread: 0 });
  }
  if (parts.length === 3 && parts[2] === "read" && method === "POST") {
    const id = parts[1];
    if (!uuidPattern.test(id)) return notFound("Notification");
    if ((await reactionNotices(db, companyId, userId)).some(row => row.id === id)) { await seen(db, companyId, [id]); return json({ ok: true }); }
    const visible = (await visibleNotifications(db, companyId, userId)).find(row => row.id === id) ?? notFound("Notification");
    if (!visible.readAt) await db.update(notifications).set({ readAt: new Date() })
      .where(and(eq(notifications.companyId, companyId), eq(notifications.recipientId, userId), eq(notifications.id, id), isNull(notifications.readAt)));
    return json({ ok: true });
  }
  return notFound("Notification");
}
