import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { and, eq } from "drizzle-orm";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/database.ts";
import { createManagedEmailApi, type EmailReceipt } from "../server/managed-email-api.ts";
import { createManagedMail, processManagedEmail } from "../server/managed-email.ts";
import { deliverNotificationEmail } from "../server/notifications.ts";
import { invitations, managedEmailJobs, memberships, notifications, pages, verification } from "../server/schema.ts";

test("managed mail persists the action and formatted request, preserves restricted legacy attempts, and reconciles through restart", async t => {
  const previousKey = process.env.AWS_ACCESS_KEY_ID, previousSecret = process.env.AWS_SECRET_ACCESS_KEY;
  process.env.AWS_ACCESS_KEY_ID = "gather-fictional-key";
  process.env.AWS_SECRET_ACCESS_KEY = "gather-fictional-secret";
  t.after(() => {
    if (previousKey === undefined) delete process.env.AWS_ACCESS_KEY_ID; else process.env.AWS_ACCESS_KEY_ID = previousKey;
    if (previousSecret === undefined) delete process.env.AWS_SECRET_ACCESS_KEY; else process.env.AWS_SECRET_ACCESS_KEY = previousSecret;
  });
  const store = await openDatabase("memory://");
  t.after(() => store.close());
  const { db } = store;
  const origin = "https://gather.example.test";
  const secret = "fixture-only-gather-managed-email-secret";
  const password = "Fictional Gather password 42!";
  const endpoint = "https://receipt-api.example.test/test";
  const calls: Array<{method: string; key: string; bytes?: string}> = [];
  const ledger = new Map<string, { bytes: string; receipt: EmailReceipt }>();
  let fault: "before" | "after" | null = "after";
  const transport = createManagedEmailApi(endpoint, "ap-south-1", async (input, init) => {
    const url = new URL(String(input));
    const method = String(init?.method);
    const headers = new Headers(init?.headers);
    assert.equal(url.origin, new URL(endpoint).origin);
    assert.match(headers.get("authorization") ?? "", /Credential=gather-fictional-key\/\d{8}\/ap-south-1\/execute-api\/aws4_request/);
    const key = method === "POST" ? headers.get("idempotency-key")! : decodeURIComponent(url.pathname.split("/").at(-1)!);
    assert.equal(url.pathname, method === "POST" ? "/test/v1/send" : "/test/v1/send/" + key);
    const previous = ledger.get(key);
    const bytes = method === "POST" ? String(init?.body) : undefined;
    calls.push({ method, key, bytes });
    if (!bytes) return previous ? Response.json(previous.receipt) : new Response(null, { status: 404 });
    const [claimed] = await db.select().from(managedEmailJobs).where(eq(managedEmailJobs.key, key));
    assert.equal(claimed.status, "submitting");
    assert.ok(claimed.payload && !claimed.payload.includes("@example.test"), "the persisted body is encrypted");
    if (previous) return previous.bytes === bytes ? Response.json(previous.receipt) : new Response(null, { status: 409 });
    if (fault === "before") { fault = null; throw new Error("fixture drops before enqueue"); }
    ledger.set(key, { bytes, receipt: { status: "queued" } });
    if (fault === "after") { fault = null; throw new Error("fixture loses enqueue response"); }
    return Response.json({ status: "queued" }, { status: 202 });
  });
  const mail = createManagedMail(transport, secret);
  const freshApp = () => createApp({ db, origin, secret, environment: "test", mailProvider: mail });
  let app = freshApp();
  function client() {
    const cookies = new Map<string, string>();
    return async (path: string, method = "GET", body?: unknown) => {
      const response = await app.handle(new Request(origin + path, {
        method, headers: { origin, "content-type": "application/json", cookie: [...cookies.values()].join("; ") },
        body: method !== "GET" ? JSON.stringify(body ?? {}) : undefined,
      }));
      for (const set of response.headers.getSetCookie()) {
        const cookie = set.split(";")[0];
        cookies.set(cookie.split("=")[0], cookie);
      }
      return { status: response.status, body: await response.json() };
    };
  }
  const admin = client(), editor = client(), guest = client();
  assert.equal((await admin("/api/register", "POST", { name: "Dana Marsh", email: "admin@example.test", password, companyName: "Gather Team" })).status, 200);
  const adminMe = (await admin("/api/me")).body;
  const companyId = adminMe.companies[0].companyId, base = "/api/companies/" + companyId;
  const inviteData = { email: "editor@example.test", role: "editor" };
  assert.equal((await admin(base + "/invitations", "POST", inviteData)).status, 200);
  const inviteKey = calls[0].key;
  const invitePayload = JSON.parse(ledger.get(inviteKey)!.bytes);
  assert.equal(invitePayload.to, inviteData.email);
  assert.match(invitePayload.html, /Accept invitation/);
  const [inviteJob] = await db.select().from(managedEmailJobs).where(eq(managedEmailJobs.key, inviteKey));
  assert.equal(inviteJob.status, "submitting");
  assert.equal((await db.select().from(invitations)).length, 1);
  app = freshApp();
  assert.equal((await admin(base + "/invitations", "POST", inviteData)).status, 200);
  assert.equal(calls.length, 1);
  const retryAt = new Date(inviteJob.nextAt.getTime() + 1);
  await Promise.all([processManagedEmail(db, mail.managed!, retryAt, inviteKey), processManagedEmail(db, mail.managed!, retryAt, inviteKey)]);
  assert.deepEqual(calls.map(call => call.method), ["POST", "GET"]);
  ledger.get(inviteKey)!.receipt = { status: "accepted", provider_message_id: "fixture-only-accepted" };
  await processManagedEmail(db, mail.managed!, new Date(retryAt.getTime() + 60_001), inviteKey);
  const [accepted] = await db.select().from(managedEmailJobs).where(eq(managedEmailJobs.key, inviteKey));
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.providerMessageId, "fixture-only-accepted");
  assert.equal(accepted.payload, null);
  const inviteToken = new URLSearchParams(new URL(invitePayload.text.split(" ").at(-1)).hash.slice(1)).get("token");
  assert.equal((await editor("/api/register", "POST", { name: "Ellis Reed", email: inviteData.email, password, inviteToken })).status, 200);
  const editorId = (await editor("/api/me")).body.user.id;

  assert.equal((await guest("/api/auth/request-password-reset", "POST", { email: "absent@example.test" })).status, 200);
  fault = "before";
  assert.equal((await guest("/api/auth/request-password-reset", "POST", { email: inviteData.email })).status, 200);
  const resetCall = calls.at(-1)!;
  const [earlyReset] = await db.select().from(managedEmailJobs).where(eq(managedEmailJobs.key, resetCall.key));
  assert.equal(earlyReset.status, "submitting");
  assert.equal((await guest("/api/auth/request-password-reset", "POST", { email: inviteData.email })).status, 200);
  assert.equal(calls.at(-1), resetCall);
  await processManagedEmail(db, mail.managed!, new Date(earlyReset.nextAt.getTime() + 1), resetCall.key);
  assert.equal(calls.at(-1)!.bytes, resetCall.bytes);
  assert.equal(calls.at(-2)!.method, "GET");
  const resetPayload = JSON.parse(resetCall.bytes!);
  assert.match(resetPayload.html, /Reset password/);
  const resetToken = new URLSearchParams(new URL(resetPayload.text.split(" ").at(-1)).hash.slice(1)).get("token");
  const [resetRow] = await db.select().from(verification).where(eq(verification.identifier, "reset-password:" + resetToken));
  assert.equal(resetRow.value, editorId);
  assert.ok(resetRow.expiresAt.getTime() - Date.now() <= 30 * 60_000);
  assert.equal((await guest("/api/auth/reset-password", "POST", { token: resetToken, newPassword: password + " changed" })).status, 200);
  assert.equal((await editor("/api/me")).status, 401);

  const pageId = (await admin(base + "/pages", "POST", { title: "A private page" })).body.id;
  const oldId = randomUUID(), newId = randomUUID(), blockedId = randomUUID(), completedId = randomUUID(), rejectedId = randomUUID();
  const seed = { companyId, recipientId: editorId, kind: "mention" as const, pageId };
  await db.insert(notifications).values([
    { ...seed, id: oldId, emailStatus: "failed", emailAttempts: 1 },
    { ...seed, id: completedId, emailStatus: "sent", emailAttempts: 1 },
    { ...seed, id: newId, emailStatus: "pending" },
    { ...seed, id: rejectedId, emailStatus: "pending" },
    { ...seed, id: blockedId, emailStatus: "pending" },
  ]);
  assert.equal((await deliverNotificationEmail(db, mail, origin, companyId, oldId, editorId)).emailStatus, "uncertain");
  assert.equal((await deliverNotificationEmail(db, mail, origin, companyId, completedId, editorId)).emailStatus, "sent");
  assert.equal((await deliverNotificationEmail(db, mail, origin, companyId, newId, editorId)).emailStatus, "pending");
  const key = "wiki-notification-" + newId;
  await processManagedEmail(db, mail.managed!, new Date(), key);
  const [queued] = await db.select().from(managedEmailJobs).where(eq(managedEmailJobs.key, key));
  assert.equal(queued.status, "queued");
  const rejectedKey = "wiki-notification-" + rejectedId;
  await deliverNotificationEmail(db, mail, origin, companyId, rejectedId, editorId);
  await processManagedEmail(db, mail.managed!, new Date(), rejectedKey);
  ledger.get(rejectedKey)!.receipt = { status: "rejected", error_code: "fixture-rejection" };
  const [rejectedJob] = await db.select().from(managedEmailJobs).where(eq(managedEmailJobs.key, rejectedKey));
  await processManagedEmail(db, mail.managed!, new Date(rejectedJob.nextAt.getTime() + 1), rejectedKey);
  assert.equal((await deliverNotificationEmail(db, mail, origin, companyId, rejectedId, editorId)).emailStatus, "rejected");
  await deliverNotificationEmail(db, mail, origin, companyId, blockedId, editorId);
  await db.update(memberships).set({ status: "deactivated" }).where(and(eq(memberships.companyId, companyId), eq(memberships.userId, editorId)));
  const blockedKey = "wiki-notification-" + blockedId;
  await processManagedEmail(db, mail.managed!, new Date(), blockedKey);
  assert.equal(ledger.has(blockedKey), false);
  assert.equal(ledger.has("wiki-notification-" + oldId), false);
  assert.equal(ledger.has("wiki-notification-" + completedId), false);

  for (const receipt of [
    { status: "uncertain", retry_at: 2_000_000_000 }, { status: "accepted", provider_message_id: "late-notification-acceptance" },
  ] satisfies EmailReceipt[]) {
    ledger.get(key)!.receipt = receipt;
    const [job] = await db.select().from(managedEmailJobs).where(eq(managedEmailJobs.key, key));
    await processManagedEmail(db, mail.managed!, new Date(job.nextAt.getTime() + 1), key);
    assert.equal((await deliverNotificationEmail(db, mail, origin, companyId, newId, editorId)).emailStatus, receipt.status);
  }
  ledger.get(resetCall.key)!.receipt = { status: "expired" };
  const [resetJob] = await db.select().from(managedEmailJobs).where(eq(managedEmailJobs.key, resetCall.key));
  await processManagedEmail(db, mail.managed!, new Date(resetJob.nextAt.getTime() + 1), resetCall.key);
  assert.equal((await db.select().from(managedEmailJobs).where(eq(managedEmailJobs.key, resetCall.key)))[0].status, "expired");
  assert.equal(calls.filter(call => call.key === key && call.method === "POST").length, 1);
  assert.equal((await db.select().from(pages).where(eq(pages.id, pageId))).length, 1);
});
