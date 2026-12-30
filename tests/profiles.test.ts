import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/database.ts";
import type { Mail } from "../server/mail.ts";
import * as schema from "../server/schema.ts";

const origin = "http://127.0.0.1:5173", password = "A long unique test password 42!";
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]).toString("base64");

async function setup(context: { after(fn: () => unknown): void }) {
  const store = await openDatabase("memory://"), sent: Mail[] = [];
  context.after(() => store.close());
  const app = createApp({ db: store.db, origin, secret: "test-secret-only-4b8c94b68da4933a43b0fd0ef33487de", environment: "test", mailProvider: { kind: "test", async send(mail) { sent.push(mail); } } });
  const client = (id: string) => {
    const cookies = new Map<string, string>();
    const raw = async (path: string, method = "GET", body?: unknown) => {
      const response = await app.handle(new Request(origin + path, { method, headers: { origin, cookie: [...cookies].map(pair => pair.join("=")).join("; "), "content-type": "application/json" },
        body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }), id);
      for (const set of response.headers.getSetCookie()) { const pair = set.split(";")[0]; cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)); }
      return response;
    };
    return { raw, async request(path: string, method = "GET", body?: unknown) { const response = await raw(path, method, body); return { status: response.status, data: await response.json() as any }; } };
  };
  const join = async (name: string) => {
    const person = client(name);
    const result = await person.request("/api/register", "POST", { name, email: `${name.toLowerCase()}@example.test`, password, companyName: `${name} Company` });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    const me = (await person.request("/api/me")).data;
    return { ...person, userId: me.user.id as string, companyId: me.companies[0].companyId as string };
  };
  const admin = await join("Admin"), editor = await join("Editor");
  await store.db.insert(schema.memberships).values({ companyId: admin.companyId, userId: editor.userId, role: "editor" });
  return { store, app, sent, admin, editor, client, base: `/api/companies/${admin.companyId}` };
}

test("a person changes their own name, picture, password and emails", async context => {
  const { admin, editor, base, client, store } = await setup(context);
  assert.equal((await editor.request("/api/me", "PATCH", { name: "Jordan Lee" })).status, 200);
  assert.equal((await editor.request("/api/me", "PATCH", { name: "" })).status, 400);
  assert.equal((await editor.request("/api/me", "PATCH", { mentionEmail: false })).status, 200);
  assert.equal((await editor.request("/api/me", "PATCH", { lastCompanyId: admin.companyId })).status, 200);
  assert.notEqual((await editor.request("/api/me", "PATCH", { lastCompanyId: "someone-elses" })).status, 200, "only a workspace the person is in");
  const me = (await editor.request("/api/me")).data;
  assert.deepEqual([me.user.name, me.preferences, me.lastCompanyId], ["Jordan Lee", { mentionEmail: false, reviewEmail: true }, admin.companyId]);

  assert.equal((await editor.request("/api/me/picture", "PUT", { picture: Buffer.from("<svg/>").toString("base64") })).status, 400);
  const { picture } = (await editor.request("/api/me/picture", "PUT", { picture: png })).data;
  const path = `${base}/members/${editor.userId}/picture/${picture}`;
  assert.equal((await admin.raw(path)).headers.get("content-type"), "image/png");
  const stranger = client("stranger");
  assert.equal((await stranger.raw(path)).status, 401);
  assert.equal((await editor.request("/api/me/picture", "PUT", { picture: null })).data.picture, null);
  assert.equal((await admin.raw(path)).status, 404);

  assert.equal((await editor.request("/api/me/password", "POST", { currentPassword: "wrong password!!", newPassword: "Another long password 7" })).status, 400);
  assert.equal((await editor.request("/api/me/password", "POST", { currentPassword: password, newPassword: "short" })).status, 400);
  assert.equal((await editor.request("/api/me/password", "POST", { currentPassword: password, newPassword: "Another long password 7" })).status, 200);
  assert.equal((await editor.request("/api/me")).status, 200, "the person stays signed in");
  assert.equal((await store.db.select().from(schema.session).where(eq(schema.session.userId, editor.userId))).length, 1, "every other session ends");
});

test("an email somebody turned off is not sent", async context => {
  const { admin, editor, base, sent } = await setup(context);
  const page = (await admin.request(`${base}/pages`, "POST", { title: "Plan" })).data;
  const mention = () => admin.request(`${base}/pages/${page.id}/comments`, "POST", { body: "Look @editor@example.test" });
  assert.equal((await mention()).status, 200);
  await editor.request(`${base}/notifications`);
  const count = sent.filter(mail => mail.kind === "mention").length;
  assert.equal(count, 1);
  await editor.request("/api/me", "PATCH", { mentionEmail: false });
  await mention();
  assert.equal((await editor.request(`${base}/notifications`)).data.notifications.filter((item: any) => item.kind === "mention").length, 2, "the app still tells them");
  assert.equal(sent.filter(mail => mail.kind === "mention").length, count);
});

test("admins change the workspace name and logo; invitations carry them", async context => {
  const { admin, editor, base, sent, client } = await setup(context);
  assert.equal((await editor.request(base, "PATCH", { name: "Taken over" })).status, 403);
  assert.equal((await editor.request(`${base}/logo`, "PUT", { picture: png })).status, 403);
  assert.equal((await admin.request(base, "PATCH", { name: "Northstar" })).status, 200);
  const { logo } = (await admin.request(`${base}/logo`, "PUT", { picture: png })).data;
  assert.equal((await client("mail").raw(logo)).status, 200, "a mail program can load it without signing in");
  await admin.request(`${base}/invitations`, "POST", { email: "new@example.test", role: "viewer" });
  assert.deepEqual([sent.at(-1)!.company, sent.at(-1)!.logo], ["Northstar", origin + logo]);
  await admin.request(`${base}/logo`, "PUT", { picture: null });
  assert.equal((await client("mail").raw(logo)).status, 404);
});

test("groups and spaces are renamed and put away without opening anything to others", async context => {
  const { admin, editor, base } = await setup(context);
  const group = (await admin.request(`${base}/groups`, "POST", { name: "Design" })).data.id, space = (await admin.request(`${base}/spaces`, "POST", { name: "Secret" })).data.id;
  await admin.request(`${base}/spaces/${space}/grants`, "PUT", { grants: [{ principalType: "group", principalId: group, role: "editor" }] });
  const page = (await admin.request(`${base}/pages`, "POST", { title: "Hidden", spaceId: space })).data.id;
  assert.equal((await editor.request(`${base}/pages/${page}`)).status, 404);
  assert.equal((await editor.request(`${base}/groups/${group}`, "PATCH", { name: "Mine" })).status, 403);
  assert.equal((await admin.request(`${base}/groups/${group}`, "PATCH", { name: "Product design" })).status, 200);
  assert.equal((await admin.request(`${base}/spaces/${space}`, "PATCH", { name: "Private" })).status, 200);
  assert.equal((await admin.request(`${base}/groups/${group}`, "DELETE")).status, 200);
  assert.equal((await editor.request(`${base}/pages/${page}`)).status, 404, "removing the last group does not open the space");
  const events = (await admin.request(`${base}/audit-log`)).data.events;
  assert.ok(events.some((event: any) => event.action === "group.removed" && JSON.stringify(event).includes("Product design")));

  assert.equal((await admin.request(`${base}/spaces/${space}/archive`, "POST")).status, 409, "pages first");
  await admin.request(`${base}/pages/${page}/archive`, "POST");
  assert.equal((await admin.request(`${base}/spaces/${space}/archive`, "POST")).status, 200);
  assert.equal((await admin.request(`${base}/pages`, "POST", { title: "No", spaceId: space })).status, 404);
  assert.equal((await admin.request(`${base}/pages/${page}/restore`, "POST")).status, 200);
  assert.equal((await admin.request(base)).data.spaces.find((item: any) => item.id === space).archivedAt, null, "the space comes back with its page");
  assert.equal((await editor.request(`${base}/pages/${page}`)).status, 404);
});

test("admins rename, join and remove tags everywhere, and spaces say when they are limited", async context => {
  const { admin, editor, base } = await setup(context);
  const add = async (title: string, tags: string[]) => { const id = (await admin.request(`${base}/pages`, "POST", { title })).data.id; assert.equal((await admin.request(`${base}/pages/${id}/tags`, "PUT", { tags })).status, 200); return id; };
  const both = await add("Both", ["how to", "guide"]), one = await add("One", ["how to"]);
  const tags = async (id: string) => (await admin.request(`${base}/pages/${id}/tags`)).data.tags;
  assert.equal((await editor.request(`${base}/tags/how%20to`, "PATCH", { name: "guide" })).status, 403);
  assert.equal((await editor.request(`${base}/tags/how%20to`, "DELETE")).status, 403);
  assert.equal((await admin.request(`${base}/tags/%E0%A4%A`, "DELETE")).status, 400);
  assert.equal((await admin.request(`${base}/tags/how%20to`, "PATCH", { name: "" })).status, 400);
  assert.equal((await admin.request(`${base}/tags/how%20to`, "PATCH", { name: "Guide" })).status, 200);
  assert.deepEqual([await tags(both), await tags(one)], [["guide"], ["guide"]]);
  assert.equal((await admin.request(`${base}/tags/how%20to`, "DELETE")).status, 404);
  assert.equal((await admin.request(`${base}/tags/guide`, "DELETE")).status, 200);
  assert.deepEqual(await tags(both), []);
  assert.match(JSON.stringify((await admin.request(`${base}/pages/${both}`)).data), /"Both"/, "the page itself stays");

  const space = (await admin.request(`${base}/spaces`, "POST", { name: "Team" })).data.id;
  const limited = async () => (await admin.request(base)).data.spaces.find((item: any) => item.id === space).restricted;
  assert.equal(await limited(), false);
  await admin.request(`${base}/spaces/${space}/grants`, "PUT", { grants: [{ principalType: "user", principalId: editor.userId, role: "viewer" }] });
  assert.equal(await limited(), true);
});

test("only a page nobody touched can be taken back", async context => {
  const { admin, editor, base } = await setup(context);
  const add = async (body = {}) => (await editor.request(`${base}/pages`, "POST", body)).data.id as string;
  const drop = async (id: string, person = editor) => { const { status, data } = await person.request(`${base}/pages/${id}`, "DELETE"); assert.equal(status, 200); return data.gone; };
  const stays = async (id: string) => { assert.equal(await drop(id), false); assert.equal((await editor.request(`${base}/pages/${id}`)).status, 200); };
  const empty = await add();
  assert.equal(await drop(empty, admin), false, "not somebody else's page");
  assert.equal(await drop(empty), true);
  assert.equal((await editor.request(`${base}/pages/${empty}`)).status, 404);
  await stays(await add({ title: "Named" }));
  await stays(await add({ templateId: "handbook" }));
  const parent = await add(); await add({ parentId: parent }); await stays(parent);
  const said = await add(); await editor.request(`${base}/pages/${said}/comments`, "POST", { body: "A remark" }); await stays(said);
  const tagged = await add(); await editor.request(`${base}/pages/${tagged}/tags`, "PUT", { tags: ["plan"] }); await stays(tagged);
  const written = await add(); assert.equal((await editor.request(`${base}/pages/${written}/content`, "PUT", { baseRevision: 1, content: [{ type: "paragraph", content: "Text" }] })).status, 200); await stays(written);
  const shared = await add(); await editor.request(`${base}/pages/${shared}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: editor.userId, role: "editor" }] }); await stays(shared);
});

test("the public link can be copied again, changes only when asked, and ends with the page", async context => {
  const { admin, editor, base, client } = await setup(context), visitor = client("visitor");
  const parent = (await admin.request(`${base}/pages`, "POST", { title: "Parent" })).data.id;
  const page = (await admin.request(`${base}/pages`, "POST", { title: "First", parentId: parent })).data.id, share = `${base}/pages/${page}/public-snapshot`;
  const { url } = (await admin.request(share, "POST")).data, path = new URL(url).pathname;
  const titleNow = async () => /<h1>(.*?)<\/h1>/.exec(await (await visitor.raw(path)).text())?.[1];
  assert.deepEqual((({ url, current }) => ({ url, current }))((await admin.request(share)).data), { url, current: true });
  assert.equal((await editor.request(share)).status, 404, "only the owner and administrators see the link");
  await admin.request(`${base}/pages/${page}`, "PATCH", { title: "Second" });
  assert.equal(await titleNow(), "First");
  assert.equal((await admin.request(share)).data.current, false);
  assert.equal((await editor.request(share, "PUT")).status, 404);
  assert.equal((await admin.request(share, "PUT")).status, 200);
  assert.equal(await titleNow(), "Second");
  const next = (await admin.request(share, "POST", { newLink: true })).data.url;
  assert.equal((await visitor.raw(path)).status, 404, "the old link stops working");
  assert.equal((await visitor.raw(new URL(next).pathname)).status, 200);
  await admin.request(`${base}/pages/${parent}/archive`, "POST");
  assert.equal((await visitor.raw(new URL(next).pathname)).status, 404, "archiving takes it offline at once");
  await admin.request(`${base}/pages/${parent}/restore`, "POST");
  assert.equal((await admin.request(share)).data.published, false);
});

test("search finds every word in any order and takes several choices", async context => {
  const { admin, base } = await setup(context);
  for (const title of ["Travel policy for Europe", "Policy archive", "100% travel"]) await admin.request(`${base}/pages`, "POST", { title });
  const find = async (query: string) => (await admin.request(`${base}/search?${query}`)).data.results.map((item: any) => item.title).sort();
  assert.deepEqual(await find("q=policy%20TRAVEL"), ["Travel policy for Europe"]);
  assert.deepEqual(await find("q=100%25"), ["100% travel"]);
  const tag = async (title: string, tags: string[]) => admin.request(`${base}/pages/${(await admin.request(`${base}/search?q=${encodeURIComponent(title)}`)).data.results[0].id}/tags`, "PUT", { tags });
  await tag("Policy archive", ["old"]); await tag("100% travel", ["trip"]);
  assert.deepEqual(await find("tag=old,trip"), ["100% travel", "Policy archive"]);
  assert.equal((await find("spaceId=company,other")).length, 3);
});
