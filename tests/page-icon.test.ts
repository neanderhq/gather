import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFrimousseData } from "@blocknote/core/emoji-data";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/database.ts";
import { iconShapes } from "../server/icon-shapes.ts";
import { iconPicture } from "../server/icon-svg.ts";
import { cleanIcon, iconColors, iconNames, readIcon } from "../server/page-icon.ts";
import * as schema from "../server/schema.ts";

const bare = (value: string) => value.replaceAll("\uFE0F", "");

test("an icon is exactly one emoji or a known icon in a known color", async () => {
  for (const name of iconNames) { assert.ok(iconShapes[name], name); for (const color of iconColors) assert.equal(cleanIcon(`icon:${name}:${color}`), `icon:${name}:${color}`); }
  for (const emoji of ["📘", "👨‍👩‍👧‍👦", "👩🏽‍💻", "🇮🇳", "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "❤️", "1️⃣", "✋🏿"]) assert.equal(bare(cleanIcon(emoji) ?? ""), bare(emoji));
  // Whatever the window offers can be saved.
  const data = await loadFrimousseData("en"), offered = data.emojis.filter(item => item.version <= 15.1).flatMap(item => [item.emoji, ...Object.values(item.skins ?? {})]);
  assert.ok(offered.length > 1800);
  assert.deepEqual(offered.filter(value => bare(cleanIcon(value) ?? "") !== bare(value)), []);
  for (const wrong of ["a", "1", "📘📘", "📘 ", " 📘", "<b>", "icon:file", "icon:file:lila", "icon:nothing:blue", "icon:file:blue:x", "javascript:1", "http://x.test/a.png", 5, {}, [], true, "👨‍", "x".repeat(65)]) assert.equal(cleanIcon(wrong), undefined, JSON.stringify(wrong));
  assert.equal(cleanIcon(null), null); assert.equal(cleanIcon(""), null); assert.equal(readIcon("icon:file:lila"), null);
  assert.match(iconPicture("📘")!, /^data:image\/svg\+xml,/); assert.match(iconPicture("icon:rocket:blue")!, /^data:image\/svg\+xml,/); assert.equal(iconPicture(null), null);
});

test("editors give a page its icon; it goes with the page and never gives one away", async context => {
  const dir = await mkdtemp(join(tmpdir(), "wiki-icon-")), store = await openDatabase("memory://"), origin = "http://127.0.0.1:5173";
  context.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); });
  const app = createApp({ db: store.db, origin, environment: "test", secret: "icon-test-44d9c530e54143b884db43eca37cd021", uploadDir: dir, mailProvider: { kind: "test", async send() {} } });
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
  const icon = async (id: string, who = admin) => ok(await who.ask(`${base}/pages/${id}`)).page.icon;
  const page = await add({ title: "Plan" }), below = await add({ title: "Part", parentId: page, icon: "icon:map:green" });
  assert.equal(await icon(page), null, "a page starts without one");

  const before = ok(await admin.ask(`${base}/pages/${page}`)).page;
  assert.equal(ok(await editor.ask(`${base}/pages/${page}`, "PATCH", { icon: "🚀" })).icon, "🚀");
  const after = ok(await viewer.ask(`${base}/pages/${page}`)).page;
  assert.deepEqual([after.icon, after.title, after.revision, after.content], ["🚀", before.title, before.revision, before.content], "nothing else on the page changes");
  assert.equal(ok(await admin.ask(`${base}/pages/${page}`, "PATCH", { title: "Launch" })).icon, "🚀", "a new title keeps it");
  for (const [who, status] of [[viewer, 403], [stranger, 404]] as const) assert.equal((await who.ask(`${base}/pages/${page}`, "PATCH", { icon: "🎯" })).status, status);
  for (const wrong of ["rocket", "🚀🚀", "icon:rocket:lila", "<img src=x>", 7]) assert.equal((await editor.ask(`${base}/pages/${page}`, "PATCH", { icon: wrong })).status, 400);
  assert.equal(await icon(page), "🚀");

  ok(await editor.ask(`${base}/favorites/${page}`, "PUT"));
  const lists = async (who: typeof admin) => ({ tree: ok(await who.ask(`${base}/pages`)).pages, favorites: ok(await who.ask(`${base}/favorites`)).pages, recent: ok(await who.ask(`${base}/recent`)).pages, search: ok(await who.ask(`${base}/search?q=launch`)).results });
  await editor.ask(`${base}/pages/${page}`);
  for (const [name, rows] of Object.entries(await lists(editor))) assert.equal(rows.find((row: any) => row.id === page)?.icon, "🚀", name);
  assert.equal(ok(await editor.ask(`${base}/pages/${below}`)).breadcrumbs[0].icon, "🚀");

  const copy = ok(await editor.ask(`${base}/pages/${page}/duplicate`, "POST")).id;
  assert.equal(await icon(copy), "🚀"); assert.ok(ok(await admin.ask(`${base}/pages`)).pages.some((row: any) => row.parentId === copy && row.icon === "icon:map:green"));
  ok(await admin.ask(`${base}/pages/${page}/archive`, "POST"));
  assert.equal(ok(await admin.ask(`${base}/pages/archived`)).pages.find((row: any) => row.id === page).icon, "🚀");
  ok(await admin.ask(`${base}/pages/${page}/restore`, "POST")); assert.equal(await icon(page), "🚀");

  const markdown = (await admin.ask(`${base}/pages/${page}/export-markdown`)).text;
  assert.match(markdown, /# 🚀 Launch/);
  const again = ok(await admin.ask(`${base}/pages/import-markdown`, "POST", { parentId: null, files: [{ path: "Launch.md", content: markdown }] })).pages[0];
  assert.deepEqual([again.title, await icon(again.id)], ["Launch", "🚀"], "it comes back with the file");

  const link = ok(await admin.ask(`${base}/pages/${page}/public-snapshot`, "POST")).url;
  assert.match((await stranger.ask(new URL(link).pathname)).text, /🚀/);
  ok(await admin.ask(`${base}/pages/${page}`, "PATCH", { icon: "🔒" }));
  assert.doesNotMatch((await stranger.ask(new URL(link).pathname)).text, /🔒/, "the public page changes when it is published again");

  ok(await admin.ask(`${base}/pages/${page}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: admin.id, role: "editor" }] }));
  ok(await admin.ask(`${base}/pages/${below}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: editor.id, role: "viewer" }], confirmSelfLockout: true }));
  assert.doesNotMatch(JSON.stringify([await lists(editor), await editor.ask(`${base}/pages/${below}`), await editor.ask(`${base}/notifications`)]), new RegExp(`🔒|${page}`), "neither name nor icon of a closed page above");
  assert.equal(ok(await admin.ask(`${base}/pages/${page}`, "PATCH", { icon: null })).icon, null);
});
