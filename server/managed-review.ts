import { createHmac, timingSafeEqual } from "node:crypto";
import { CreateScheduleCommand, SchedulerClient, UpdateScheduleCommand } from "@aws-sdk/client-scheduler";
import { and, asc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { notifications, pages, reviewSweepCursor } from "./schema.ts";
import { effectiveRole } from "./permissions.ts";
import { insertReviewReminder, reviewState } from "./review.ts";
import { deliverNotificationEmail } from "./notifications.ts";
import type { Database } from "./database.ts";
import type { MailProvider } from "./mail.ts";
import { processManagedEmail } from "./managed-email.ts";

export const reviewCallbackPath = "/api/internal/review-reminders";
const scheduleName = "wiki-review-reminders";
const discoveryBatchSize = 16;

export function reviewCallbackToken(secret: string, origin: string) {
  return createHmac("sha256", secret).update("wiki-review-schedule\0" + new URL(origin).origin).digest("hex");
}
export function authorizedReviewCallback(expected: string, authorization?: string) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(authorization ?? "")?.[1];
  return token !== undefined && timingSafeEqual(Buffer.from(token, "hex"), Buffer.from(expected, "hex"));
}

export async function registerReviewSchedule(token: string, settings = process.env) {
  const group = settings.AWS_SCHEDULER_GROUP;
  const role = settings.AWS_SCHEDULER_EXECUTION_ROLE_ARN;
  const target = settings.WIKI_REVIEW_FUNCTION_ARN;
  if (!settings.AWS_REGION || !group || !role || !target) throw new Error("The managed review schedule binding is incomplete.");
  const client = new SchedulerClient({ maxAttempts: 1 });
  const schedule = {
    Name: scheduleName,
    GroupName: group,
    ScheduleExpression: "rate(1 minute)",
    FlexibleTimeWindow: { Mode: "OFF" as const },
    State: "ENABLED" as const,
    Target: {
      Arn: target,
      RoleArn: role,
      Input: JSON.stringify({ token }),
      RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 300 },
    },
  };
  try {
    try {
      await client.send(new CreateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(5_000) });
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "ConflictException") throw error;
      await client.send(new UpdateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(5_000) });
    }
  } catch {
    throw new Error("Could not reconcile the managed review schedule.");
  } finally {
    client.destroy();
  }
}

const dueAsOf = (now: Date) => sql`coalesce(${pages.lastReviewedAt}, ${pages.createdAt}) + ${pages.reviewIntervalDays} * interval '24 hours' <= ${now.toISOString()}::timestamptz`;

export async function processReviewBatch(db: Database, mail: MailProvider, origin: string, now = new Date()) {
  const discovery = await db.transaction(async tx => {
    const [cursor] = await tx.select().from(reviewSweepCursor)
      .where(eq(reviewSweepCursor.id, 1)).for("update", { skipLocked: true });
    if (!cursor) return { more: false, created: 0 };
    const due = await tx.select({
      id: pages.id, companyId: pages.companyId, ownerId: pages.ownerId, lastReviewedAt: pages.lastReviewedAt,
      createdAt: pages.createdAt, reviewIntervalDays: pages.reviewIntervalDays,
    }).from(pages).where(and(
      isNull(pages.archivedAt), dueAsOf(now), cursor.lastPageId ? gt(pages.id, cursor.lastPageId) : undefined,
    )).orderBy(asc(pages.id)).limit(discoveryBatchSize + 1);
    const batch = due.slice(0, discoveryBatchSize);
    let created = 0;
    for (const page of batch) {
      if (await effectiveRole(tx, page.companyId, page.ownerId, page.id)) {
        created += await insertReviewReminder(tx, page, reviewState(page, now).dueAt!);
      }
    }
    const more = due.length > batch.length;
    await tx.update(reviewSweepCursor).set({ lastPageId: more ? batch.at(-1)!.id : null }).where(eq(reviewSweepCursor.id, 1));
    return { more, created };
  });

  // Start one delivery at a time. Keep callback-budget expirations pending, with
  // the existing stable Resend key. A later periodic callback or user action
  // can retry it; Neander SES must supply equivalent recovery before cutover.
  const cutoff = new Date(now.getTime() - 60_000);
  const pending = await db.select({ companyId: notifications.companyId, id: notifications.id, recipientId: notifications.recipientId })
    .from(notifications).innerJoin(pages, and(eq(pages.companyId, notifications.companyId), eq(pages.id, notifications.pageId),
      eq(pages.ownerId, notifications.recipientId)))
    .where(and(eq(notifications.kind, "review_due"), eq(notifications.emailStatus, "pending"),
      mail.managed ? eq(notifications.emailAttempts, 0) : undefined,
      or(isNull(notifications.emailAttemptedAt), lt(notifications.emailAttemptedAt, cutoff)), isNull(pages.archivedAt), dueAsOf(now)))
    .orderBy(asc(notifications.createdAt), asc(notifications.id)).limit(2);
  const [first] = pending;
  if (first) await deliverNotificationEmail(db, mail, origin, first.companyId, first.id, first.recipientId, now, AbortSignal.timeout(6_000));
  const reconciled = mail.managed && await processManagedEmail(db, mail.managed, now);
  return { created: discovery.created, more: discovery.more || pending.length > 1 || Boolean(reconciled) };
}
