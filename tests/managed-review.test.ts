import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/database.ts";
import { createResendMailProvider } from "./fixtures/legacy-mail.ts";
import { authorizedReviewCallback, reviewCallbackToken } from "../server/managed-review.ts";
import { deliverNotificationEmail } from "../server/notifications.ts";
import { insertReviewReminder } from "../server/review.ts";
import { notifications, pages } from "../server/schema.ts";

const origin = "https://wiki.example.test";
const secret = "isolated-review-test-credential-32-characters";

test("review callback authority is scoped to the app origin and uses an exact Bearer token", () => {
  const first = reviewCallbackToken(secret, origin);
  const other = reviewCallbackToken(secret, "https://other.example.test");
  assert.ok(authorizedReviewCallback(first, `Bearer ${first}`));
  assert.equal(authorizedReviewCallback(first, `Bearer ${other}`), false);
  assert.equal(authorizedReviewCallback(first, `Bearer ${first} \n`), false);
  assert.equal(authorizedReviewCallback(first, undefined), false);
});

test("a time-limited delivery from the current keyed provider retains its original retry key", async () => {
  const { db, close } = await openDatabase("memory://");
  try {
    const app = createApp({ db, origin, secret, environment: "test" });
    const registered = await app.handle(new Request(origin + "/api/register", {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Review Owner", companyName: "Review Company", email: "review-owner@example.test",
        password: "temporary test credential 42",
      }),
    }));
    assert.equal(registered.status, 200);
    const cookie = registered.headers.getSetCookie()[0].split(";")[0];
    const who = await app.handle(new Request(origin + "/api/me", { headers: { cookie } }));
    const identity = await who.json();
    const companyId = identity.companies[0].companyId, ownerId = identity.user.id;
    const id = randomUUID();
    const now = new Date();
    await db.insert(pages).values({ id, companyId, ownerId, title: "Test review", slug: "test-review", position: 0 });
    await insertReviewReminder(db, { id, companyId, ownerId }, now);
    const [notice] = await db.select().from(notifications).where(eq(notifications.pageId, id));
    assert.equal(notice.emailStatus, "pending");

    const accepted = new Set<string>(), requests: string[] = [];
    const budget = new AbortController();
    const provider = createResendMailProvider("fixture-provider-key", "wiki@example.test", async (_url, request) => {
      const key = new Headers(request?.headers).get("Idempotency-Key");
      assert.ok(key);
      requests.push(key);
      accepted.add(key);
      if (requests.length === 1) {
        budget.abort();
        request?.signal?.throwIfAborted();
      }
      return Response.json({ id: "same-provider-acceptance" });
    });
    const cutOff = await deliverNotificationEmail(db, provider, origin, companyId, notice.id, ownerId, now, budget.signal);
    assert.deepEqual(cutOff, { emailStatus: "pending", emailError: null });
    const again = await deliverNotificationEmail(db, provider, origin, companyId, notice.id, ownerId, new Date(now.getTime() + 61_000));
    assert.equal(again.emailStatus, "sent");
    assert.deepEqual(requests, [`wiki-notification-${notice.id}`, `wiki-notification-${notice.id}`]);
    assert.equal(accepted.size, 1);
  } finally { await close(); }
});
