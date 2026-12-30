import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/database.ts";
import * as schema from "../server/schema.ts";

const words = (text: string) => [{ type: "paragraph", content: [{ type: "text", text, styles: {} }] }];

test("Home shows the first words of pages this person can open, and nothing of the others", async context => {
  const dir = await mkdtemp(join(tmpdir(), "wiki-home-")), store = await openDatabase("memory://"), origin = "http://127.0.0.1:5173";
  context.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); });
  const app = createApp({ db: store.db, origin, environment: "test", secret: "home-test-44d9c530e54143b884db43eca37cd021", uploadDir: dir, mailProvider: { kind: "test", async send() {} } });
  async function person(name: string) {
    const cookies = new Map<string, string>();
    async function ask(path: string, method = "GET", body?: unknown) {
      const response = await app.handle(new Request(origin + path, { method, headers: { origin, "content-type": "application/json", cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join("; ") }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }), name);
      for (const entry of response.headers.getSetCookie()) { const pair = entry.split(";")[0]; cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)); }
      const text = await response.text(); let data: any = text; try { data = JSON.parse(text); } catch { /* Markdown or a page. */ }
      return { status: response.status, data, text };
    }
    assert.equal((await ask("/api/register", "POST", { name, email: `${name.toLowerCase()}@example.test`, password: "A long unique test password 42!", companyName: name })).status, 200);
    const me = (await ask("/api/me")).data;
    return { ask, id: me.user.id as string, companyId: me.companies[0].companyId as string };
  }
  const admin = await person("Ada"), editor = await person("Eli"), viewer = await person("Vera"), stranger = await person("Stan"), companyId = admin.companyId, base = `/api/companies/${companyId}`;
  await store.db.insert(schema.memberships).values([{ companyId, userId: editor.id, role: "editor" }, { companyId, userId: viewer.id, role: "viewer" }]);
  const ok = (result: { status: number; data: any; text: string }) => { assert.equal(result.status, 200, result.text); return result.data; };
  const add = async (body: object) => ok(await admin.ask(`${base}/pages`, "POST", body)).id as string;
  const home = async (who: typeof admin) => ok(await who.ask(`${base}/home`)) as { visited: any[]; updated: any[] };
  const write = async (who: typeof admin, id: string, text: string) => { const { revision } = ok(await who.ask(`${base}/pages/${id}`)).page; ok(await who.ask(`${base}/pages/${id}/content`, "PUT", { baseRevision: revision, content: words(text) })); };
  assert.deepEqual(await home(admin), { visited: [], updated: [] }, "a new workspace has no cards");

  const open = await add({ title: "Handbook", icon: "📘" }), secret = await add({ title: "Salaries" }), empty = await add({});
  await write(admin, open, `Start   here.\n${"One more line. ".repeat(40)}`); await write(admin, secret, "Numbers for two people");
  await write(editor, open, `Start   here.\n${"One more line. ".repeat(40)}`);
  ok(await editor.ask(`${base}/pages/${secret}`));
  assert.ok((await home(editor)).visited.some(card => card.id === secret));
  const { sign } = ok(await admin.ask(`${base}/pages/${secret}/grants`));
  ok(await admin.ask(`${base}/pages/${secret}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: admin.id, role: "editor" }], seen: sign }));

  const mine = await home(admin), card = mine.updated.find(row => row.id === open);
  assert.equal(card.changedBy, "Eli"); assert.equal(card.icon, "📘"); assert.match(card.words, /^Start here\. One more line\./); assert.ok(card.words.length <= 160);
  assert.deepEqual(Object.keys(card).sort(), ["changedBy", "icon", "id", "title", "updatedAt", "words"]);
  assert.equal(mine.updated.find(row => row.id === empty).words, "");
  assert.ok(mine.updated.some(row => row.id === secret)); assert.ok(mine.visited.every(row => row.visitedAt));
  for (const who of [editor, viewer]) {
    const text = JSON.stringify(await home(who));
    for (const hidden of [secret, "Salaries", "Numbers"]) assert.ok(!text.includes(hidden), `${hidden} is not shown to people who can’t open the page, even if they visited it before`);
    assert.ok(text.includes(open));
  }
  assert.equal((await stranger.ask(`${base}/home`)).status, 404);

  // A page from an older version has no text for the search yet. Its words are read from the page itself.
  await store.db.update(schema.pages).set({ searchText: null }).where(eq(schema.pages.id, open));
  assert.match((await home(viewer)).updated.find(row => row.id === open).words, /^Start here/);
  // A new icon is not a change of the text, so nobody is named for it later on.
  await store.db.update(schema.pages).set({ updatedAt: new Date(Date.now() + 60_000) }).where(eq(schema.pages.id, open));
  assert.equal((await home(viewer)).updated[0].changedBy, null);
  ok(await admin.ask(`${base}/pages/${open}/archive`, "POST"));
  assert.ok(!JSON.stringify(await home(editor)).includes(open), "archived pages leave Home");
});

test("two people changing who can open a page never overwrite each other unseen", async context => {
  const dir = await mkdtemp(join(tmpdir(), "wiki-seen-")), store = await openDatabase("memory://"), origin = "http://127.0.0.1:5173";
  context.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); });
  const app = createApp({ db: store.db, origin, environment: "test", secret: "home-test-44d9c530e54143b884db43eca37cd021", uploadDir: dir, mailProvider: { kind: "test", async send() {} } });
  async function person(name: string) {
    const cookies = new Map<string, string>();
    async function ask(path: string, method = "GET", body?: unknown) {
      const response = await app.handle(new Request(origin + path, { method, headers: { origin, "content-type": "application/json", cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join("; ") }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }), name);
      for (const entry of response.headers.getSetCookie()) { const pair = entry.split(";")[0]; cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)); }
      const text = await response.text(); let data: any = text; try { data = JSON.parse(text); } catch { /* Markdown or a page. */ }
      return { status: response.status, data, text };
    }
    assert.equal((await ask("/api/register", "POST", { name, email: `${name.toLowerCase()}@example.test`, password: "A long unique test password 42!", companyName: name })).status, 200);
    const me = (await ask("/api/me")).data;
    return { ask, id: me.user.id as string, companyId: me.companies[0].companyId as string };
  }
  const admin = await person("Ada"), editor = await person("Eli"), viewer = await person("Vera"), stranger = await person("Stan"), companyId = admin.companyId, base = `/api/companies/${companyId}`;
  await store.db.insert(schema.memberships).values([{ companyId, userId: editor.id, role: "editor" }, { companyId, userId: viewer.id, role: "viewer" }]);
  const ok = (result: { status: number; data: any; text: string }) => { assert.equal(result.status, 200, result.text); return result.data; };
  const add = async (body: object) => ok(await admin.ask(`${base}/pages`, "POST", body)).id as string;
  const page = await add({ title: "Plan" }), path = `${base}/pages/${page}/grants`, one = (id: string, role: string) => ({ principalType: "user", principalId: id, role });
  const first = ok(await admin.ask(path)), second = ok(await editor.ask(path));
  assert.equal(first.sign, second.sign);
  assert.equal(ok(await viewer.ask(path)).sign, undefined, "readers get no list and no sign of it");
  ok(await admin.ask(path, "PUT", { inherits: false, grants: [one(editor.id, "editor"), one(viewer.id, "viewer")], seen: first.sign }));
  const late = await editor.ask(path, "PUT", { inherits: true, grants: [], seen: second.sign });
  assert.equal(late.status, 409); assert.match(late.text, /in the meantime/);
  const now = ok(await editor.ask(path));
  assert.equal(now.inherits, false); assert.equal(now.grants.length, 2);
  ok(await editor.ask(path, "PUT", { inherits: true, grants: [], seen: now.sign }));
  assert.equal(ok(await admin.ask(path)).inherits, true);
  // Without a sign it saves as before, so an open tab of the version before keeps working.
  ok(await editor.ask(path, "PUT", { inherits: false, grants: [one(editor.id, "editor")] }));
  assert.equal((await stranger.ask(path)).status, 404);
});
