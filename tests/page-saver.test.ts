import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/api.ts";
import { ConflictError, type Block } from "../src/pagesApi.ts";
import { keepSaver, openSaver, PageSaver, takeUnsaved, waitingSaver } from "../src/pageSaver.ts";
import { returnFrom, safeReturn, withReturn } from "../src/returnTo.ts";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const block = (text: string): Block[] => [{ id: "a", type: "paragraph", content: text }];
function server(revision = 1) {
  const state = { title: "Old", content: block("old"), revision, calls: [] as string[], fail: null as Error | null, gate: null as Promise<void> | null };
  const api = {
    async rename(_: string, title: string) { state.calls.push("title"); await state.gate; if (state.fail) throw state.fail; state.title = title; return { ok: true as const, title }; },
    async save(_: string, content: Block[], base: number) {
      state.calls.push("text"); await state.gate; if (state.fail) throw state.fail;
      if (base !== state.revision) throw new ConflictError({ message: "changed", current: { revision: state.revision, content: state.content }, yours: { baseRevision: base, content } });
      state.content = content; return { revision: ++state.revision, content };
    },
  };
  return { state, api };
}
const open = (api: ReturnType<typeof server>["api"], page = { id: "p", title: "Old", revision: 1, content: block("old") }) => new PageSaver(api, page, { delay: 5, minimum: 0, retryAfter: [15] });

test("title and text: 'saved' only when both are saved, without leaving the field", async () => {
  const { state, api } = server(), saver = open(api), seen: string[] = [];
  saver.subscribe(() => seen.push(saver.getSnapshot().state));
  saver.editTitle("Travel rules"); saver.editText(block("new"));
  assert.equal(saver.getSnapshot().state, "pending"); assert.ok(saver.unsaved);
  await wait(30);
  assert.equal(state.title, "Travel rules"); assert.deepEqual(state.content, block("new"));
  assert.equal(saver.getSnapshot().state, "saved"); assert.ok(!saver.unsaved);
  assert.equal(seen.filter(value => value === "saved").length, 1);
});

test("words typed while a save is on its way are saved after it", async () => {
  const { state, api } = server(), saver = open(api);
  let release!: () => void; state.gate = new Promise(resolve => { release = resolve; });
  saver.editText(block("one")); const first = saver.save();
  saver.editText(block("two")); saver.editTitle("Two");
  release(); await first; await saver.save();
  assert.deepEqual(state.content, block("two")); assert.equal(state.title, "Two"); assert.ok(!saver.unsaved);
});

test("a lost connection is retried by itself and nothing is dropped", async () => {
  const { state, api } = server(), saver = open(api);
  state.fail = new ApiError("offline", 0);
  saver.editTitle("Kept"); saver.editText(block("kept")); await wait(20);
  assert.equal(saver.getSnapshot().state, "error"); assert.ok(saver.getSnapshot().retrying); assert.ok(saver.unsaved);
  state.fail = null; await wait(40);
  assert.equal(saver.getSnapshot().state, "saved"); assert.equal(state.title, "Kept"); assert.deepEqual(state.content, block("kept"));
});

test("a refused save is shown and kept, without hammering the server", async () => {
  const { state, api } = server(), saver = open(api);
  state.fail = new ApiError("You need edit access to this page.", 403);
  saver.editText(block("kept")); await wait(60);
  assert.equal(state.calls.length, 1); assert.equal(saver.getSnapshot().retrying, false); assert.deepEqual(saver.content, block("kept"));
});

test("a conflict keeps both versions, and the title still saves", async () => {
  const { state, api } = server(2), saver = open(api);
  saver.editTitle("Mine"); saver.editText(block("mine")); await wait(30);
  const { state: shown, conflict } = saver.getSnapshot();
  assert.equal(shown, "conflict"); assert.deepEqual(conflict!.yours.content, block("mine")); assert.deepEqual(state.content, block("old")); assert.equal(state.title, "Mine");
  saver.editText(block("ignored")); assert.deepEqual(saver.content, block("mine"));
  await saver.overwrite();
  assert.deepEqual(state.content, block("mine")); assert.equal(saver.getSnapshot().state, "saved");
});

test("leaving a page saves it, and unsaved words are there when it opens again", async () => {
  const { state, api } = server(), saver = open(api);
  const leave = keepSaver("c:p", saver);
  saver.editText(block("last words")); state.fail = new ApiError("offline", 0); leave(); await wait(10);
  assert.equal(waitingSaver("c:p"), saver);
  state.fail = null; await saver.save(); await wait(1);
  assert.deepEqual(state.content, block("last words")); assert.equal(openSaver("c:p"), undefined);
});

test("a rename elsewhere does not undo what is being typed", () => {
  const { api } = server(), saver = open(api);
  saver.renamed("From the list"); assert.equal(saver.getSnapshot().title, "From the list");
  saver.editTitle("Typing"); saver.renamed("Again"); assert.equal(saver.getSnapshot().title, "Typing"); assert.ok(saver.unsaved);
  void saver.save();
});

test("after signing in only addresses inside this app are opened", () => {
  const origin = "http://localhost:3732";
  assert.equal(safeReturn("/p/abc?company=one&thread=two", origin), "/p/abc?company=one&thread=two");
  for (const value of ["//evil.test/p", "https://evil.test", "/\\evil.test", "javascript:alert(1)", "/api/me", "/login", "/invite#token=x", "/\t/evil.test", "/.//evil.test", "", null]) assert.equal(safeReturn(value, origin), "/", String(value));
  assert.equal(returnFrom({ pathname: "/p/abc", search: "?company=one", hash: "", origin }), "/p/abc?company=one");
  assert.equal(returnFrom({ pathname: "/forgot-password", search: `?next=${encodeURIComponent("/p/abc?company=one")}`, hash: "", origin }), "/p/abc?company=one");
  assert.equal(withReturn("/login", "/"), "/login");
});

test("words for a workspace that is closed now are handed back as text and no longer waiting", async () => {
  const api = { rename: async () => { throw new ApiError("Page not found.", 404); }, save: async () => { throw new ApiError("Page not found.", 404); } } as never;
  const saver = new PageSaver(api, { id: "p", title: "Plan", revision: 1, content: [] }, { delay: 100_000 }), other = new PageSaver(api, { id: "q", title: "Other", revision: 1, content: [] }, { delay: 100_000 });
  keepSaver("closed:p", saver); keepSaver("open:q", other);
  saver.editText([{ content: [{ type: "text", text: "First " }, { type: "link", content: [{ text: "linked" }] }], children: [{ content: [{ text: "Below" }] }] }]); other.editText([{ content: [{ text: "Stays" }] }]);
  assert.equal(takeUnsaved("closed"), "Plan\nFirst linked\nBelow");
  assert.equal(saver.unsaved, false); assert.equal(waitingSaver("open:q"), other);
  assert.equal(takeUnsaved("closed"), ""); takeUnsaved("open");
});
