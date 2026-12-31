import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { and, eq } from "drizzle-orm";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/database.ts";
import type { Mail } from "../server/mail.ts";
import * as schema from "../server/schema.ts";

const origin = "http://127.0.0.1:5173";
const password = "A long unique test password 42!";

async function workspace() {
  const store = await openDatabase("memory://");
  const sent: Mail[] = [];
  const app = createApp({ db: store.db, origin, secret: "coming-back-secret-4b8c94b68da4933a43b0fd0ef", environment: "test", mailProvider: { kind: "test", async send(message) { sent.push(message); } } });
  let people = 0;
  function person() {
    const cookies = new Map<string, string>(), id = `person-${people++}`;
    return async (path: string, method = "GET", body?: unknown) => {
      const response = await app.handle(new Request(origin + path, { method, headers: { origin, "content-type": "application/json", cookie: [...cookies].map(pair => pair.join("=")).join("; ") }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }), id);
      for (const set of response.headers.getSetCookie()) { const pair = set.split(";")[0], at = pair.indexOf("="); cookies.set(pair.slice(0, at), pair.slice(at + 1)); }
      return { status: response.status, data: await response.json() as any };
    };
  }
  const token = () => new URLSearchParams(new URL(sent.at(-1)!.url).hash.slice(1)).get("token")!;
  const admin = person();
  assert.equal((await admin("/api/register", "POST", { name: "Admin", email: "admin@example.test", password, companyName: "Studio" })).status, 200);
  const me = (await admin("/api/me")).data;
  const companyId = me.companies[0].companyId as string, base = `/api/companies/${companyId}`;
  const invite = async (email: string, role: string) => { assert.equal((await admin(`${base}/invitations`, "POST", { email, role })).status, 200); return token(); };
  async function join(name: string, role: string) {
    const who = person(), email = `${name.toLowerCase()}@example.test`;
    assert.equal((await who("/api/register", "POST", { name, email, password, inviteToken: await invite(email, role) })).status, 200);
    return { who, email, id: (await who("/api/me")).data.user.id as string };
  }
  return { store, sent, person, token, admin, adminId: me.user.id as string, companyId, base, invite, join };
}

test("coming back: a removed person returns with only the new role, and their work keeps their name", async context => {
  const { store, person, admin, adminId, companyId, base, invite, join } = await workspace();
  context.after(() => store.close());
  const sam = await join("Sam", "editor"), kim = await join("Kim", "editor");
  const own = (await sam.who(`${base}/pages`, "POST", { title: "Sam wrote this" })).data.id as string;
  assert.equal((await sam.who(`${base}/pages/${own}/comments`, "POST", { body: "Sam said this" })).status, 200);
  const hidden = (await admin(`${base}/pages`, "POST", { title: "Hidden" })).data.id as string;
  assert.equal((await admin(`${base}/pages/${hidden}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: sam.id, role: "editor" }] })).status, 200);
  const closed = (await admin(`${base}/pages`, "POST", { title: "Closed main page" })).data.id as string;
  assert.equal((await admin(`${base}/pages/${closed}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: sam.id, role: "editor" }] })).status, 200);
  const below = (await admin(`${base}/pages`, "POST", { title: "Below the closed page", parentId: closed })).data.id as string;
  const groupId = (await admin(`${base}/groups`, "POST", { name: "Writers" })).data.id as string;
  assert.equal((await admin(`${base}/groups/${groupId}/members/${sam.id}`, "POST")).status, 200);
  for (const id of [hidden, below]) assert.equal((await sam.who(`${base}/pages/${id}`)).status, 200);
  assert.equal((await kim.who(`${base}/pages/${below}`)).status, 404);

  assert.equal((await admin(`${base}/members/${sam.id}`, "PATCH", { status: "deactivated" })).status, 200);
  // Sharing a page they are still listed on keeps working while they are away.
  assert.equal((await admin(`${base}/pages/${hidden}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: sam.id, role: "editor" }, { principalType: "user", principalId: kim.id, role: "viewer" }] })).status, 200);
  assert.equal((await admin(`${base}/pages/${own}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: sam.id, role: "editor" }] })).status, 400, "someone removed cannot be given new access");

  const back = await invite(sam.email, "viewer");
  const again = person();
  assert.deepEqual((await again("/api/invitations/preview", "POST", { token: back })).data, { email: sam.email, companyName: "Studio", companyId, role: "viewer", hasAccount: true, kind: "workspace", page: null, logo: null });
  assert.equal((await again("/api/auth/sign-in/email", "POST", { email: sam.email, password })).status, 403, "an invitation alone does not open the door");
  assert.equal((await again("/api/auth/sign-in/email", "POST", { email: sam.email, password: "wrong password here", inviteToken: back })).status, 401);
  assert.equal((await again("/api/auth/sign-in/email", "POST", { email: kim.email, password, inviteToken: back })).status, 403, "the invitation belongs to one email address");
  assert.equal((await store.db.select().from(schema.memberships).where(eq(schema.memberships.userId, sam.id)))[0].status, "deactivated");
  assert.equal((await again("/api/auth/sign-in/email", "POST", { email: sam.email, password, inviteToken: back })).status, 200);

  assert.deepEqual((await again("/api/me")).data.companies.map((company: any) => company.role), ["viewer"]);
  assert.equal((await again(`${base}/pages/${own}`)).data.page.role, "viewer");
  for (const id of [hidden, below]) assert.equal((await again(`${base}/pages/${id}`)).status, 404, "earlier private access is gone");
  assert.equal((await kim.who(`${base}/pages/${below}`)).status, 404, "the closed page did not open for everyone");
  assert.equal((await kim.who(`${base}/pages/${hidden}`)).status, 200, "other people keep their access");
  assert.deepEqual((await store.db.select().from(schema.pageGrants).where(eq(schema.pageGrants.pageId, closed))).map(row => row.principalId), [], "only administrators are left, who need no entry");
  assert.equal((await store.db.select().from(schema.groupMembers).where(eq(schema.groupMembers.userId, sam.id))).length, 0);
  assert.equal((await again(`${base}/pages/${own}/comments`)).data.threads[0].messages[0].authorName, "Sam");
  assert.equal((await again(`${base}/pages/${own}/revisions`)).data.revisions[0].authorName, "Sam");
  assert.equal((await person()("/api/auth/sign-in/email", "POST", { email: sam.email, password, inviteToken: back })).status, 400, "an invitation works once");
});

test("coming back: someone signed in elsewhere accepts with the same rules", async context => {
  const { store, admin, companyId, base, invite, join } = await workspace();
  context.after(() => store.close());
  const sam = await join("Sam", "admin");
  await store.db.insert(schema.companies).values({ companyId: "elsewhere", name: "Elsewhere" });
  await store.db.insert(schema.memberships).values({ companyId: "elsewhere", userId: sam.id, role: "viewer" });
  assert.equal((await admin(`${base}/members/${sam.id}`, "PATCH", { status: "deactivated" })).status, 200);
  assert.equal((await sam.who("/api/auth/sign-in/email", "POST", { email: sam.email, password })).status, 200);
  const token = await invite(sam.email, "editor");
  assert.deepEqual((await sam.who("/api/invitations/accept", "POST", { token })).data, { companyId });
  const [row] = await store.db.select().from(schema.memberships).where(and(eq(schema.memberships.companyId, companyId), eq(schema.memberships.userId, sam.id)));
  assert.equal(row.role, "editor"); assert.equal(row.status, "active");
});

test("invitations: one per person, and they can be corrected, sent again and cancelled", async context => {
  const { store, sent, token, person, admin, companyId, base, invite, join } = await workspace();
  context.after(() => store.close());
  const list = async () => (await admin(base)).data.invitations.filter((row: any) => !row.usedAt);
  const preview = async (value: string) => (await person()("/api/invitations/preview", "POST", { token: value })).status;
  const first = await invite("new@example.test", "admin");
  const second = await invite("new@example.test", "viewer");
  assert.equal(await preview(first), 400, "the earlier role can no longer be used");
  assert.equal(await preview(second), 200);
  const [row] = await list();
  assert.equal((await list()).length, 1);
  assert.equal((await admin(`${base}/invitations/${row.id}`, "PATCH", { role: "owner" })).status, 400);
  assert.equal((await admin(`${base}/invitations/${row.id}`, "PATCH", { role: "editor" })).status, 200);
  assert.equal((await list())[0].role, "editor");

  await store.db.update(schema.invitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.invitations.id, row.id));
  assert.equal(await preview(second), 400);
  assert.equal((await list()).length, 1, "an expired invitation stays in sight");
  assert.equal((await admin(`${base}/invitations/${row.id}/link`, "POST")).status, 404);
  assert.equal((await admin(`${base}/invitations/${row.id}/resend`, "POST")).status, 200);
  assert.equal(sent.at(-1)!.to, "new@example.test");
  assert.equal(await preview(token()), 200);
  assert.equal(await preview(second), 200, "the first email works again too");

  const outsider = await join("Eddie", "editor");
  for (const [path, method] of [["", "PATCH"], ["", "DELETE"], ["/resend", "POST"], ["/link", "POST"]]) assert.equal((await outsider.who(`${base}/invitations/${row.id}${path}`, method, { role: "admin" })).status, 403);
  const foreign = person();
  assert.equal((await foreign("/api/register", "POST", { name: "Other", email: "other@example.test", password, companyName: "Other" })).status, 200);
  const otherBase = `/api/companies/${(await foreign("/api/me")).data.companies[0].companyId}`;
  assert.equal((await foreign(`${otherBase}/invitations/${row.id}`, "DELETE")).status, 404, "another company cannot reach it");

  assert.equal((await admin(`${base}/invitations/${row.id}`, "DELETE")).status, 200);
  assert.equal(await preview(token()), 400);
  assert.equal((await list()).length, 0);
  assert.equal((await admin(`${base}/invitations/${row.id}/resend`, "POST")).status, 404);
  const taken = await admin(`${base}/invitations`, "POST", { email: outsider.email });
  assert.equal(taken.status, 409); assert.equal(taken.data.message, "Eddie is already a member of this workspace.");
  const actions = (await store.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.companyId, companyId))).map(event => event.action);
  for (const action of ["invitation.role_changed", "invitation.sent_again", "invitation.cancelled"]) assert.ok(actions.includes(action), action);
});

test("titles: saving while typing leaves one entry in the page activity and the audit log", async context => {
  const { store, admin, base } = await workspace();
  context.after(() => store.close());
  const id = (await admin(`${base}/pages`, "POST", {})).data.id as string;
  for (const title of ["Tra", "Travel", "Travel rules", "Travel rules"]) assert.equal((await admin(`${base}/pages/${id}`, "PATCH", { title })).status, 200);
  assert.equal((await admin(`${base}/pages/${id}`)).data.page.title, "Travel rules");
  const renamed = (await store.db.select().from(schema.pageActivity).where(eq(schema.pageActivity.pageId, id))).filter(row => row.action === "renamed");
  assert.deepEqual(renamed.map(row => [row.detail, row.count]), [["Travel rules", 3]]);
  assert.equal((await store.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.target, id))).filter(row => row.action === "page.renamed").length, 1);
});

test("uploads: a file that is too large gets an answer after it was sent, not a dropped connection", async context => {
  process.env.DATA_DIR = "memory://"; process.env.BETTER_AUTH_SECRET ??= "coming-back-secret-4b8c94b68da4933a43b0fd0ef";
  const { createRuntime } = await import("../server/runtime.ts");
  const runtime = await createRuntime();
  const server = createServer((incoming, outgoing) => void runtime.middleware(incoming, outgoing));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  context.after(async () => { server.close(); await runtime.close(); });
  const { port } = server.address() as { port: number };
  const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const call = httpRequest({ port, host: "127.0.0.1", method: "POST", path: "/api/companies/one/pages/two/attachments" }, response => {
      let body = ""; response.on("data", part => { body += part; }); response.on("end", () => resolve({ status: response.statusCode!, body }));
    });
    call.on("error", reject); call.end(Buffer.alloc(12 * 1024 * 1024));
  });
  assert.equal(answer.status, 413);
  assert.deepEqual(JSON.parse(answer.body), { message: "Files can be up to 10 MB." });
});
