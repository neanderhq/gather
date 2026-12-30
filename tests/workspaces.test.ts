import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/database.ts";
import type { Mail } from "../server/mail.ts";
import * as schema from "../server/schema.ts";
import { maxCreatedPerHour, maxCreatedWorkspaces } from "../server/workspaces.ts";

const origin = "http://127.0.0.1:5173", password = "A long unique test password 42!";
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]).toString("base64");
const text = (value: string) => [{ type: "paragraph", content: [{ type: "text", text: value, styles: {} }] }];

async function setup(context: { after(fn: () => unknown): void }) {
  const store = await openDatabase("memory://"), sent: Mail[] = [];
  context.after(() => store.close());
  const app = createApp({ db: store.db, origin, attachmentStorage: "database", secret: "test-secret-only-4b8c94b68da4933a43b0fd0ef33487de", environment: "test", mailProvider: { kind: "test", async send(mail) { sent.push(mail); } } });
  let addresses = 0;
  const client = () => {
    const cookies = new Map<string, string>();
    const raw = async (path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}) => {
      const response = await app.handle(new Request(origin + path, { method, headers: { origin, cookie: [...cookies].map(pair => pair.join("=")).join("; "), "content-type": "application/json", ...extra },
        body: method === "GET" ? undefined : body instanceof Uint8Array ? Buffer.from(body) : JSON.stringify(body ?? {}) }), `client-${addresses++}`);
      for (const set of response.headers.getSetCookie()) { const pair = set.split(";")[0]; cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)); }
      return response;
    };
    return { raw, async request(path: string, method = "GET", body?: unknown) { const response = await raw(path, method, body); return { status: response.status, data: await response.json() as any }; } };
  };
  const join = async (name: string) => {
    const person = client(), result = await person.request("/api/register", "POST", { name, email: `${name.toLowerCase()}@example.test`, password, companyName: `${name} Company` });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    const me = (await person.request("/api/me")).data;
    return { ...person, userId: me.user.id as string, companyId: me.companies[0].companyId as string };
  };
  const add = (companyId: string, userId: string, role: "admin" | "editor" | "viewer") => store.db.insert(schema.memberships).values({ companyId, userId, role });
  const create = (person: { request: ReturnType<typeof client>["request"] }, name: string, more: object = {}) => person.request("/api/companies", "POST", { requestId: randomUUID(), name, ...more });
  return { store, sent, client, join, add, create };
}

test("an admin creates another workspace and is its admin", async context => {
  const { store, join, add, create, client } = await setup(context);
  const alex = await join("Alex"), sam = await join("Sam");
  const made = await create(alex, "  Second place ", { logo: png });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const { companyId } = made.data, me = (await alex.request("/api/me")).data;
  assert.deepEqual(me.companies.map((item: any) => [item.name, item.role, !!item.logo]), [["Alex Company", "admin", false], ["Second place", "admin", true]]);
  assert.equal((await alex.raw(me.companies[1].logo)).headers.get("content-type"), "image/png");
  const home = (await alex.request(`/api/companies/${companyId}`)).data;
  assert.deepEqual([home.members.length, home.groups, home.invitations, "spaces" in home], [1, [], [], false]);
  assert.deepEqual((await alex.request(`/api/companies/${companyId}/pages`)).data.pages, []);
  assert.deepEqual((await alex.request(`/api/companies/${companyId}/audit-log`)).data.events.map((event: any) => event.action).sort(), ["company.created", "membership.created"]);

  // Sent twice after a lost answer: one workspace.
  const requestId = randomUUID(), body = { requestId, name: "Once" };
  assert.deepEqual((await alex.request("/api/companies", "POST", body)).data, (await alex.request("/api/companies", "POST", body)).data);
  assert.equal((await alex.request("/api/me")).data.companies.length, 3);
  // The same request id from somebody else reaches nothing of the first person.
  const theirs = await sam.request("/api/companies", "POST", body);
  assert.equal(theirs.status, 200);
  assert.equal((await sam.request("/api/me")).data.companies.some((item: any) => item.name === "Once"), true);
  assert.equal((await store.db.select().from(schema.companies).where(eq(schema.companies.name, "Once"))).length, 2);

  assert.equal((await create(alex, "second PLACE")).status, 409, "a name this person already has is refused");
  assert.equal((await create(alex, "x")).status, 400);
  assert.equal((await create(alex, "Bad logo", { logo: Buffer.from("<svg/>").toString("base64") })).status, 400);
  assert.equal((await alex.request("/api/companies", "POST", { requestId: "nope", name: "No id" })).status, 400);
  assert.equal((await create(client(), "Nobody")).status, 401);
  assert.equal((await store.db.select().from(schema.companies).where(eq(schema.companies.name, "Bad logo"))).length, 0);
  assert.equal((await alex.raw("/api/companies", "POST", { requestId: randomUUID(), name: "Elsewhere" }, { origin: "https://elsewhere.test" })).status, 403);

  assert.equal(me.canCreateWorkspace, true);

  const madeBefore = (count: number, timestamp: Date) => store.db.insert(schema.auditEvents).values(Array.from({ length: count }, () => ({ id: randomUUID(), companyId, actor: alex.userId, action: "company.created", target: alex.userId, timestamp })));
  // Alex signed up and created two within this hour.
  await madeBefore(maxCreatedPerHour - 3, new Date());
  assert.equal((await create(alex, "Too fast")).status, 429);
  assert.equal((await alex.request("/api/companies", "POST", body)).status, 200, "the same request again still finds its workspace");
  const earlier = new Date(Date.now() - 2 * 3_600_000);
  await store.db.update(schema.auditEvents).set({ timestamp: earlier }).where(eq(schema.auditEvents.actor, alex.userId));
  assert.equal((await create(alex, "An hour later")).status, 200);
  await madeBefore(maxCreatedWorkspaces, earlier);
  assert.equal((await create(alex, "One too many")).status, 409);
});

for (const role of ["admin", "editor", "viewer"] as const) for (const several of [false, true]) {
  test(`${role} with ${several ? "several workspaces" : "one workspace"} creates another, which has only them in it`, async context => {
    const { store, join, add, create } = await setup(context);
    const alex = await join("Alex"), rio = await join("Rio"), sam = await join("Sam");
    // Sam only belongs to workspaces of other people.
    await store.db.update(schema.memberships).set({ status: "deactivated" }).where(eq(schema.memberships.userId, sam.userId));
    await add(alex.companyId, sam.userId, role);
    if (several) await add(rio.companyId, sam.userId, role);
    const alexBase = `/api/companies/${alex.companyId}`, note = (await alex.request(`${alexBase}/pages`, "POST", { title: "Only for Alex Company" })).data;
    const before = (await sam.request("/api/me")).data;
    assert.equal(before.canCreateWorkspace, true);

    const made = await create(sam, "Sam’s own");
    assert.equal(made.status, 200, JSON.stringify(made.data));
    const after = (await sam.request("/api/me")).data, base = `/api/companies/${made.data.companyId}`;
    const roles = (me: any) => me.companies.map((item: any) => `${item.companyId} ${item.role}`).sort();
    assert.deepEqual(roles(after), [...roles(before), `${made.data.companyId} admin`].sort(), "the roles before stay the same");

    const home = (await sam.request(base)).data;
    assert.deepEqual([home.members.map((item: any) => item.userId), home.groups, home.invitations], [[sam.userId], [], []]);
    assert.deepEqual((await sam.request(`${base}/pages`)).data.pages, []);
    assert.equal((await sam.request(`${base}/pages/${note.id}`)).status, 404, "a page of the first one is not in the new one");
    // Admins of the first one get nothing of the new one.
    const secret = await sam.request(`${base}/pages`, "POST", { title: "Only for Sam" });
    assert.equal(secret.status, 200);
    assert.deepEqual([(await alex.request(base)).status, (await alex.request(`${base}/pages`)).status, (await alex.request(`${base}/pages/${secret.data.id}`)).status, (await alex.request(`${alexBase}/pages/${secret.data.id}`)).status, (await alex.request("/api/me")).data.companies.length], [403, 404, 404, 404, 1]);
    // Admin there is not admin here.
    if (role !== "admin") assert.equal((await sam.request(alexBase, "PATCH", { name: "Taken over" })).status, 403);
  });
}

test("guests and people who were deactivated do not create workspaces", async context => {
  const { store, join, add, create } = await setup(context);
  const alex = await join("Alex"), rio = await join("Rio"), sam = await join("Sam");
  const mine = eq(schema.memberships.userId, sam.userId), count = () => store.db.$count(schema.companies), before = await count();
  await store.db.update(schema.memberships).set({ status: "deactivated" }).where(mine);
  await store.db.insert(schema.memberships).values([alex, rio].map(({ companyId }) => ({ companyId, userId: sam.userId, role: "viewer" as const, status: "guest" as const })));
  const me = (await sam.request("/api/me")).data;
  assert.deepEqual([me.companies.length, me.canCreateWorkspace], [2, false], "a guest of several still switches");
  assert.equal((await create(sam, "Not allowed")).status, 403);
  // Deactivated in one, a guest in the other.
  await store.db.update(schema.memberships).set({ status: "deactivated", role: "admin" }).where(and(mine, eq(schema.memberships.companyId, rio.companyId)));
  assert.equal((await sam.request("/api/me")).data.canCreateWorkspace, false);
  assert.equal((await create(sam, "Not allowed")).status, 403);
  await store.db.update(schema.memberships).set({ status: "deactivated" }).where(mine);
  assert.equal((await create(sam, "Not allowed")).status, 403);
  assert.equal(await count(), before);
  // Deactivated in one and a member of another: allowed.
  const own = await join("Kim"); await add(alex.companyId, own.userId, "editor");
  await store.db.update(schema.memberships).set({ status: "deactivated" }).where(and(eq(schema.memberships.userId, own.userId), eq(schema.memberships.companyId, own.companyId)));
  assert.equal((await create(own, "Kim again")).status, 200);
});

test("a role counts in its own workspace, and leaving one leaves the others alone", async context => {
  const { store, join, add } = await setup(context);
  const alex = await join("Alex"), sam = await join("Sam"), rio = await join("Rio");
  await add(alex.companyId, sam.userId, "viewer"); await add(rio.companyId, sam.userId, "editor");
  assert.deepEqual((await sam.request("/api/me")).data.companies.map((item: any) => item.role).sort(), ["admin", "editor", "viewer"]);
  const alexBase = `/api/companies/${alex.companyId}`, rioBase = `/api/companies/${rio.companyId}`, samBase = `/api/companies/${sam.companyId}`;
  assert.equal((await sam.request(alexBase, "PATCH", { name: "Taken over" })).status, 403);
  assert.equal((await sam.request(`${alexBase}/logo`, "PUT", { picture: png })).status, 403);
  assert.equal((await sam.request(`${alexBase}/audit-log`)).status, 403);
  assert.equal((await sam.request(`${alexBase}/invitations`, "POST", { email: "new@example.test" })).status, 403);
  assert.equal((await sam.request(`${alexBase}/pages`, "POST", { title: "Viewer writes" })).status, 404);
  assert.deepEqual((await sam.request(rioBase)).data.invitations, []);
  assert.equal((await sam.request(`${rioBase}/pages`, "POST", { title: "Editor writes" })).status, 200);
  assert.equal((await sam.request(samBase, "PATCH", { name: "Sam renamed" })).status, 200);
  assert.equal((await alex.request(`${rioBase}/members/${sam.userId}`, "PATCH", { status: "deactivated" })).status, 403);
  assert.equal((await alex.request(`${alexBase}/members/${rio.userId}`, "PATCH", { status: "deactivated" })).status, 404);

  assert.equal((await alex.request(`${alexBase}/members/${sam.userId}`, "PATCH", { status: "deactivated" })).status, 200);
  assert.deepEqual((await sam.request("/api/me")).data.companies.map((item: any) => item.companyId).sort(), [sam.companyId, rio.companyId].sort(), "still signed in to the others");
  assert.equal((await sam.request(alexBase)).status, 403);
  assert.equal((await sam.request(`${alexBase}/pages`)).status, 404);
  assert.equal((await sam.request("/api/me", "PATCH", { lastCompanyId: alex.companyId })).status, 403);
  assert.equal((await sam.request(samBase)).status, 200);

  // Out of the last one: signed out, and signing in says why.
  await store.db.update(schema.memberships).set({ status: "deactivated" }).where(and(eq(schema.memberships.userId, sam.userId), eq(schema.memberships.companyId, sam.companyId)));
  assert.equal((await rio.request(`${rioBase}/members/${sam.userId}`, "PATCH", { status: "deactivated" })).status, 200);
  assert.equal((await sam.request("/api/me")).status, 401);
  const again = await sam.request("/api/auth/sign-in/email", "POST", { email: "sam@example.test", password });
  assert.deepEqual([again.status, /access has been deactivated/.test(again.data.message)], [403, true]);
});

test("an invitation adds a second workspace to an existing account", async context => {
  const { sent, join } = await setup(context);
  const alex = await join("Alex"), sam = await join("Sam");
  assert.equal((await alex.request(`/api/companies/${alex.companyId}/invitations`, "POST", { email: "sam@example.test", role: "viewer" })).status, 200);
  const token = sent.at(-1)!.url!.split("token=")[1];
  assert.equal((await sam.request("/api/invitations/accept", "POST", { token })).data.companyId, alex.companyId);
  assert.deepEqual((await sam.request("/api/me")).data.companies.map((item: any) => [item.companyId, item.role]), [[sam.companyId, "admin"], [alex.companyId, "viewer"]]);
});

test("a link without its workspace opens where the person may read the page, and unread marks follow the same rule", async context => {
  const { store, join, add } = await setup(context);
  const alex = await join("Alex"), sam = await join("Sam"), stranger = await join("Stranger");
  await add(alex.companyId, sam.userId, "editor");
  const base = `/api/companies/${alex.companyId}`;
  const id = (await alex.request(`${base}/pages`, "POST", { title: "Shared plan" })).data.id, page = (await alex.request(`${base}/pages/${id}`)).data.page;
  for (const reference of [id, page.slug]) {
    assert.deepEqual((await sam.request(`/api/me/pages/${reference}`)).data, { companyId: alex.companyId });
    const none = await stranger.request(`/api/me/pages/${reference}`);
    assert.deepEqual([none.status, none.data], [404, { message: "Page not found." }], "the same answer as for a page that does not exist");
  }
  assert.deepEqual((await stranger.request(`/api/me/pages/${randomUUID()}`)).data, { message: "Page not found." });
  assert.equal((await alex.request(`${base}/pages/${id}/comments`, "POST", { body: `@[Sam](user:${sam.userId}) please read` })).status, 200);
  await store.db.insert(schema.notifications).values({ id: randomUUID(), companyId: alex.companyId, recipientId: sam.userId, kind: "comment", pageId: id, actorId: alex.userId });
  assert.deepEqual((await sam.request("/api/me/unread")).data, { companies: [alex.companyId] });
  assert.deepEqual((await stranger.request("/api/me/unread")).data, { companies: [] });
  assert.equal((await alex.request(`${base}/pages/${id}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: alex.userId, role: "editor" }], confirmSelfLockout: false })).status, 200);
  assert.deepEqual((await sam.request("/api/me/unread")).data, { companies: [] }, "no mark for a page that is closed now");
  assert.equal((await sam.request(`/api/me/pages/${id}`)).status, 404);
  await store.db.update(schema.memberships).set({ status: "deactivated" }).where(and(eq(schema.memberships.userId, sam.userId), eq(schema.memberships.companyId, alex.companyId)));
  assert.deepEqual((await sam.request("/api/me/unread")).data, { companies: [] });
});

// Every address of the server that names a workspace, called by an admin of another one: first with the other workspace
// in the address, then with their own workspace in the address and the ids of the other one. Nothing may come back or change.
test("a person of one workspace gets nothing from another one through any function", async context => {
  const { store, join, sent } = await setup(context);
  const alex = await join("Alex"), sam = await join("Sam");
  const secret = "Zanzibar", theirs = `/api/companies/${alex.companyId}`, own = `/api/companies/${sam.companyId}`;
  const ok = (result: { status: number; data: any }) => { assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data; };
  // A main page, and a team space from an earlier version that became it.
  const main = ok(await alex.request(`${theirs}/pages`, "POST", { title: `${secret} area` })).id, space = randomUUID();
  await store.db.insert(schema.spaces).values({ id: space, companyId: alex.companyId, name: `${secret} space`, createdBy: alex.userId, pageId: main });
  const group = ok(await alex.request(`${theirs}/groups`, "POST", { name: `${secret} group` })).id;
  const id = ok(await alex.request(`${theirs}/pages`, "POST", { title: `${secret} plan`, spaceId: space, icon: "🦜" })).id;
  ok(await alex.request(`${theirs}/pages/${id}/content`, "PUT", { baseRevision: 1, content: text(`${secret} words`) }));
  const { slug, parentId } = ok(await alex.request(`${theirs}/pages/${id}`)).page;
  assert.equal(parentId, main, "a tab that still names the space creates below the page it became");
  const thread = ok(await alex.request(`${theirs}/pages/${id}/comments`, "POST", { body: `${secret} remark` })).id, message = ok(await alex.request(`${theirs}/pages/${id}/comments`)).threads[0].messages[0].id;
  ok(await alex.request(`${theirs}/pages/${id}/tags`, "PUT", { tags: [secret.toLowerCase()] }));
  const file = await (await alex.raw(`${theirs}/pages/${id}/attachments`, "POST", Buffer.from(png, "base64"), { "content-type": "image/png", "x-file-name": `${secret}.png` })).json() as any;
  assert.ok(file.url, JSON.stringify(file));
  const archived = ok(await alex.request(`${theirs}/pages`, "POST", { title: `${secret} old` })).id; ok(await alex.request(`${theirs}/pages/${archived}/archive`, "POST"));
  ok(await alex.request(`${theirs}/invitations`, "POST", { email: `${secret.toLowerCase()}@example.test` }));
  const invitation = ok(await alex.request(theirs)).invitations[0].id, notice = randomUUID();
  await store.db.insert(schema.notifications).values({ id: notice, companyId: alex.companyId, recipientId: alex.userId, kind: "comment", pageId: id, actorId: null });
  const picture = ok(await alex.request("/api/me/picture", "PUT", { picture: png })).picture;
  const mine = ok(await sam.request(`${own}/pages`, "POST", { title: "Mine" })).id, myGroup = ok(await sam.request(`${own}/groups`, "POST", { name: "My group" })).id;

  const page = `pages/${id}`, grants = { inherits: false, grants: [{ principalType: "user", principalId: sam.userId, role: "editor" }], confirmSelfLockout: true };
  const calls: [string, string, unknown?][] = [
    ["GET", page], ["GET", `pages/by-slug/${slug}`], ["GET", `${page}/revisions`], ["GET", `${page}/revisions/1`], ["GET", `${page}/activity`], ["GET", `${page}/comments`], ["GET", `${page}/comments/mentions?q=a`],
    ["GET", `${page}/backlinks`], ["GET", `${page}/tags`], ["GET", `${page}/review`], ["GET", `${page}/grants`], ["GET", `${page}/export-markdown`], ["GET", `${page}/public-snapshot`],
    ["GET", file.url.slice(theirs.length + 1)], ["GET", `members/${alex.userId}/picture/${picture}`],
    ["PATCH", page, { title: "Taken" }], ["DELETE", page], ["PUT", `${page}/content`, { baseRevision: 2, content: text("Taken") }], ["POST", `${page}/duplicate`], ["POST", `${page}/archive`], ["POST", `pages/${archived}/restore`],
    ["POST", `${page}/revisions/1/restore`], ["POST", `${page}/move`, { parentId: null, spaceId: null }], ["POST", `${page}/move-impact`, { parentId: null, spaceId: null }], ["PUT", `${page}/grants`, grants], ["PATCH", page, { icon: "🎯" }],
    ["PUT", `${page}/tags`, { tags: ["taken"] }], ["PATCH", `${page}/review`, { reviewIntervalDays: 30 }], ["POST", `${page}/review`], ["PUT", `favorites/${id}`], ["DELETE", `favorites/${id}`],
    ["POST", `${page}/public-snapshot`, { newLink: false }], ["PUT", `${page}/public-snapshot`], ["DELETE", `${page}/public-snapshot`],
    ["POST", `${page}/comments`, { body: "Taken" }], ["POST", `${page}/comments/${thread}/replies`, { body: "Taken" }], ["POST", `${page}/comments/${thread}/resolve`], ["PATCH", `${page}/comments/${thread}/messages/${message}`, { body: "Taken" }], ["DELETE", `${page}/comments/${thread}/messages/${message}`], ["PUT", `${page}/comments/${thread}/messages/${message}/reactions`, { emoji: "🎉", on: true }],
    ["POST", `notifications/${notice}/read`], ["POST", `notifications/${notice}/retry-email`],
    ["POST", "pages", { title: "Taken", parentId: id }], ["POST", "pages", { title: "Taken", spaceId: space }], ["POST", "pages/import-markdown", { spaceId: space, files: [{ path: "a.md", content: "# Taken" }] }],
    ["PATCH", `groups/${group}`, { name: "Taken" }], ["DELETE", `groups/${group}`],
    ["POST", `groups/${group}/members/${sam.userId}`], ["DELETE", `groups/${group}/members/${alex.userId}`],
    ["PATCH", `members/${alex.userId}`, { role: "viewer" }], ["PATCH", `members/${alex.userId}`, { status: "deactivated" }],
    ["PATCH", `invitations/${invitation}`, { role: "admin" }], ["DELETE", `invitations/${invitation}`], ["POST", `invitations/${invitation}/link`], ["POST", `invitations/${invitation}/resend`],
  ];
  for (const [method, path] of calls) if (method === "GET") assert.equal((await alex.raw(`${theirs}/${path}`)).status, 200, `${path} is a real address`);
  // Lists: closed in the other workspace, and without a trace of it in one's own.
  const lists: [string, string, unknown?][] = [["GET", ""], ["GET", "pages"], ["GET", "pages/archived"], ["GET", "favorites"], ["GET", "recent"], ["GET", "templates"], ["GET", `search?q=${secret}`], ["GET", "tags"], ["GET", "review-due"],
    ["GET", "notifications"], ["GET", "notifications/unread-count"], ["GET", "audit-log"]];
  const closed: [string, string, unknown?][] = [["PATCH", "", { name: "Taken" }], ["PATCH", `tags/${secret.toLowerCase()}`, { tag: "taken" }], ["DELETE", `tags/${secret.toLowerCase()}`], ["PUT", "logo", { picture: png }], ["POST", "notifications/read-all"], ["POST", "pages", { title: "Taken" }], ["POST", "groups", { name: "Taken" }], ["POST", "invitations", { email: "taken@example.test" }]];
  const tables = ["companies", "memberships", "groups", "groupMembers", "spaces", "invitations", "pages", "pageRevisions", "pageGrants", "pageFavorites", "pageTags", "commentThreads", "commentMessages", "commentReactions", "notifications", "attachments", "publicPageSnapshots", "pageActivity"] as const;
  const state = async () => JSON.stringify(await Promise.all(tables.map(async name => (await store.db.select().from(schema[name] as typeof schema.pages).where(eq((schema[name] as typeof schema.pages).companyId, alex.companyId))).map(row => JSON.stringify(row)).sort())));
  const before = await state(), mails = sent.length;
  const ask = async (base: string, [method, path, body]: [string, string, unknown?]) => {
    const response = await sam.raw(path ? `${base}/${path}` : base, method, body), answer = await response.text();
    assert.doesNotMatch(answer, new RegExp(`${secret}|Alex`, "i"), `${method} ${path}`);
    return response.status;
  };
  for (const call of [...calls, ...lists, ...closed]) assert.ok([403, 404].includes(await ask(theirs, call)), `${call[0]} ${call[1]} in the other workspace`);
  // Taking away what is not there answers "done" and does nothing.
  const harmless = (method: string, path: string) => method === "DELETE" && (path === page || path.startsWith("favorites/"));
  for (const call of calls) assert.ok([400, 403, 404, 409, ...(harmless(call[0], call[1]) ? [200] : [])].includes(await ask(own, call)), `${call[0]} ${call[1]} through the own workspace`);
  for (const call of lists) await ask(own, call);
  // Ids of the other workspace inside a request about one's own page.
  for (const call of [["POST", `pages/${mine}/move`, { parentId: id }], ["POST", `pages/${mine}/move`, { parentId: null, spaceId: space }], ["PUT", `pages/${mine}/grants`, { inherits: false, grants: [{ principalType: "user", principalId: alex.userId, role: "editor" }], confirmSelfLockout: true }],
    ["PUT", `pages/${mine}/grants`, { inherits: false, grants: [{ principalType: "group", principalId: group, role: "editor" }], confirmSelfLockout: true }], ["POST", `groups/${myGroup}/members/${alex.userId}`], ["PATCH", `pages/${mine}/review`, { ownerId: alex.userId }]] as [string, string, unknown][])
    assert.ok([400, 403, 404, 409].includes(await ask(own, call)), `${call[0]} ${call[1]} with foreign ids`);
  assert.equal(await state(), before, "nothing in the other workspace changed");
  assert.equal(sent.length, mails);
  assert.equal((await sam.request("/api/me", "PATCH", { lastCompanyId: alex.companyId })).status, 403);
  assert.equal((await sam.request(`/api/me/pages/${id}`)).status, 404);
});

test("recent pages and search show only this workspace and only what the person may open now", async context => {
  const { join, add, create } = await setup(context);
  const alex = await join("Alex"), sam = await join("Sam");
  const second = (await create(alex, "Second")).data.companyId as string;
  await add(alex.companyId, sam.userId, "viewer"); await add(second, sam.userId, "editor");
  const page = async (companyId: string, title: string) => (await alex.request(`/api/companies/${companyId}/pages`, "POST", { title })).data.id as string;
  const first = await page(alex.companyId, "Harbor plan"), other = await page(second, "Harbor budget");
  for (const [companyId, id] of [[alex.companyId, first], [second, other]]) assert.equal((await sam.request(`/api/companies/${companyId}/pages/${id}`)).status, 200);
  const seen = async (companyId: string) => [(await sam.request(`/api/companies/${companyId}/recent`)).data.pages.map((row: any) => row.title), (await sam.request(`/api/companies/${companyId}/search?q=harbor`)).data.results.map((row: any) => row.title)];
  assert.deepEqual(await seen(alex.companyId), [["Harbor plan"], ["Harbor plan"]]);
  assert.deepEqual(await seen(second), [["Harbor budget"], ["Harbor budget"]]);
  const grants = await alex.request(`/api/companies/${alex.companyId}/pages/${first}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: alex.userId, role: "editor" }] });
  assert.equal(grants.status, 200, JSON.stringify(grants.data));
  assert.deepEqual(await seen(alex.companyId), [[], []]);
  assert.deepEqual(await seen(second), [["Harbor budget"], ["Harbor budget"]]);
});
