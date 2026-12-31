import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/database.ts";
import { formattedEmail, MailDeliveryError, type Mail } from "../server/mail.ts";
import * as schema from "../server/schema.ts";

const origin = "http://127.0.0.1:5173", password = "A long unique test password 42!";
const text = (value: string) => [{ id: `b${value.length}`, type: "paragraph", content: [{ type: "text", text: value, styles: {} }] }];

async function setup(context: { after(fn: () => unknown): void }) {
  const store = await openDatabase("memory://"), sent: Mail[] = [], state = { broken: false };
  context.after(() => store.close());
  const app = createApp({ db: store.db, origin, attachmentStorage: "database", secret: "test-secret-only-4b8c94b68da4933a43b0fd0ef33487de", environment: "test",
    mailProvider: { kind: "test", async send(mail) { if (state.broken) throw new MailDeliveryError("No email today."); sent.push(mail); } } });
  let addresses = 0;
  const client = () => {
    const cookies = new Map<string, string>();
    return async (path: string, method = "GET", body?: unknown) => {
      const raw = body instanceof Uint8Array;
      const response = await app.handle(new Request(origin + path, { method, headers: { origin, cookie: [...cookies].map(pair => pair.join("=")).join("; "), "content-type": raw ? "text/plain" : "application/json", ...raw ? { "x-file-name": "notes.txt" } : {} },
        body: method === "GET" ? undefined : raw ? Buffer.from(body as Uint8Array) : JSON.stringify(body ?? {}) }), `client-${addresses++}`);
      for (const set of response.headers.getSetCookie()) { const pair = set.split(";")[0]; cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)); }
      const words = await response.text();
      let data: any = words; try { data = JSON.parse(words); } catch { /* A file. */ }
      return { status: response.status, data, words };
    };
  };
  const join = async (name: string) => {
    const request = client(), result = await request("/api/register", "POST", { name, email: `${name.toLowerCase()}@example.test`, password, companyName: `${name} Company` });
    assert.equal(result.status, 200, result.words);
    const me = (await request("/api/me")).data;
    return { request, name, email: `${name.toLowerCase()}@example.test`, id: me.user.id as string, companyId: me.companies[0].companyId as string };
  };
  const admin = await join("Alex"), editor = await join("Blair"), viewer = await join("Casey"), companyId = admin.companyId, base = `/api/companies/${companyId}`;
  await store.db.insert(schema.memberships).values([{ companyId, userId: editor.id, role: "editor" }, { companyId, userId: viewer.id, role: "viewer" }]);
  const page = async (title: string, parentId?: string, by = admin) => { const made = await by.request(`${base}/pages`, "POST", { title, parentId }); assert.equal(made.status, 200, made.words); return made.data.id as string; };
  const tokenOf = (mail: Mail) => new URLSearchParams(new URL(mail.url).hash.slice(1)).get("token")!;
  /** Invites an address to a page and lets a new person accept. */
  const guest = async (name: string, pageId: string, role: string) => {
    const email = `${name.toLowerCase()}@outside.test`, asked = await admin.request(`${base}/pages/${pageId}/share`, "POST", { emails: [email], role });
    assert.equal(asked.status, 200, asked.words);
    const request = client(), done = await request("/api/register", "POST", { name, email, password, inviteToken: tokenOf(sent.at(-1)!) });
    assert.equal(done.status, 200, done.words);
    return { request, name, email, id: (await request("/api/me")).data.user.id as string, companyId };
  };
  return { store, sent, state, client, join, admin, editor, viewer, companyId, base, page, tokenOf, guest };
}

test("a guest sees the shared page and what is inside it, and nothing else at any address", async context => {
  const { store, admin, editor, base, companyId, page, guest } = await setup(context);
  const secretWords = "Quarterly zebra plan";
  const outer = await page("Hidden outer zebra"), shared = await page("Shared handbook", outer), inside = await page("Inside chapter", shared), closed = await page("Closed zebra chapter", shared), other = await page("Other zebra page"), below = await page("Below the closed zebra", closed);
  assert.equal((await admin.request(`${base}/pages/${closed}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: admin.id, role: "editor" }] })).status, 200);
  for (const id of [outer, other, closed, below]) {
    assert.equal((await admin.request(`${base}/pages/${id}/content`, "PUT", { baseRevision: 1, content: [{ type: "paragraph", content: [{ type: "text", text: secretWords, styles: {} }, { type: "link", href: `/p/${shared}`, content: [{ type: "text", text: "here", styles: {} }] }] }] })).status, 200);
    assert.equal((await admin.request(`${base}/pages/${id}/tags`, "PUT", { tags: ["zebra"] })).status, 200);
    await admin.request(`${base}/pages/${id}/review`, "PATCH", { reviewIntervalDays: 1 });
  }
  const file = async (id: string) => (await admin.request(`${base}/pages/${id}/attachments`, "POST", new TextEncoder().encode("file words"))).data.url as string;
  const openFile = await file(shared), closedFile = await file(other), closedFile2 = await file(closed);
  const thread = (await admin.request(`${base}/pages/${other}/comments`, "POST", { body: "zebra comment" })).data.id;
  await admin.request(`${base}/groups`, "POST", { name: "Zebra group" });
  const archived = await page("Archived zebra", shared); await admin.request(`${base}/pages/${archived}/archive`, "POST", {});

  for (const role of ["viewer", "commenter", "editor"]) {
    const person = await guest(`Guest${role}`, shared, role), get = person.request;
    const me = (await get("/api/me")).data;
    assert.deepEqual(me.companies.map((item: any) => item.role), ["guest"]); assert.equal(me.canCreateWorkspace, false);
    const everything = [];
    for (const path of ["", "/pages", "/favorites", "/recent", "/home", "/notifications", "/notifications/unread-count", "/search?q=", "/search?q=zebra", "/search?tag=zebra", `/search?ownerId=${admin.id}`, "/tags", "/templates",
      ...["", "/activity", "/backlinks", "/tags", "/comments", "/comments/mentions?q=", "/review", "/revisions", "/revisions/1", "/export-markdown"].flatMap(part => [`/pages/${shared}${part}`, `/pages/${inside}${part}`])]) {
      const answer = await get(base + path);
      assert.equal(answer.status, 200, `${role} ${path}: ${answer.words}`); everything.push([path, answer.words]);
    }
    for (const [path, words] of everything) {
      assert.doesNotMatch(words, /zebra/i, `${role} ${path} names a page or group outside`);
      for (const somebody of [admin, editor]) assert.ok(!words.includes(somebody.email), `${role} ${path} carries an email address`);
      assert.ok(![outer, other, closed, below, archived].some(id => words.includes(id)), `${role} ${path} carries the id of a closed page`);
      assert.doesNotMatch(words, /Blair|Casey/, `${role} ${path} names somebody who has nothing to do with the page`);
    }
    assert.deepEqual((await get(`${base}/pages`)).data.pages.map((item: any) => [item.title, item.parentId, "outside" in item]).sort(), [["Inside chapter", shared, false], ["Shared handbook", null, false]].sort());
    const workspace = (await get(base)).data;
    assert.deepEqual([workspace.members.map((member: any) => member.userId), workspace.groups, workspace.groupMembers, workspace.invitations], [[person.id], [], [], []]);
    assert.equal((await get(openFile)).data, "file words");
    for (const path of [closedFile, closedFile2]) assert.equal((await get(path)).status, 404);

    // Closed pages answer like pages that do not exist.
    for (const id of [outer, other, closed, below, archived, randomUUID()]) for (const [method, part, body] of [["GET", ""], ["PATCH", "", { title: "x" }], ["GET", "/comments"], ["POST", "/comments", { body: "x" }], ["POST", `/comments/${thread}/replies`, { body: "x" }], ["GET", "/activity"], ["GET", "/backlinks"], ["GET", "/tags"], ["PUT", "/tags", { tags: [] }], ["GET", "/review"], ["GET", "/revisions"], ["GET", "/revisions/1"], ["POST", "/revisions/1/restore"], ["GET", "/export-markdown"], ["PUT", "/content", { baseRevision: 1, content: [] }]] as [string, string, unknown?][])
      assert.equal((await get(`${base}/pages/${id}${part}`, method, body)).status, 404, `${role} ${method} ${part}`);
    for (const page of (await admin.request(`${base}/pages`)).data.pages) if (![shared, inside].includes(page.id) && page.title !== "Made by a guest") assert.equal((await get(`${base}/pages/by-slug/${page.slug}`)).status, 404, "a name in an address opens nothing either");
    assert.equal((await get(`${base}/pages`, "POST", { title: "At the top" })).status, 404);
    assert.equal((await get(`${base}/pages`, "POST", { title: "Elsewhere", parentId: other })).status, 404);
    assert.equal((await get(`${base}/favorites/${other}`, "PUT")).status, 404);

    // Never, in any role.
    const own = { inherits: true, grants: [{ principalType: "user", principalId: person.id, role: "editor" }] };
    for (const [method, path, body] of [["GET", `/pages/${shared}/grants`], ["PUT", `/pages/${shared}/grants`, own], ["POST", `/pages/${shared}/grants-impact`, own], ["POST", `/pages/${shared}/share`, { emails: ["a@b.test"], role: "viewer" }], ["PATCH", `/pages/${shared}/share/x`, {}], ["DELETE", `/pages/${shared}/share/x`], ["POST", `/pages/${shared}/share/x/link`],
      ["GET", `/pages/${shared}/public-snapshot`], ["POST", `/pages/${shared}/public-snapshot`], ["PUT", `/pages/${shared}/public-snapshot`], ["DELETE", `/pages/${shared}/public-snapshot`], ["POST", `/pages/${inside}/move`, { parentId: null }], ["POST", `/pages/${inside}/move-impact`, { parentId: null }], ["POST", `/pages/${inside}/duplicate`], ["POST", `/pages/${inside}/archive`], ["POST", `/pages/${archived}/restore`],
      ["GET", "/pages/archived"], ["POST", "/pages/import-markdown", { parentId: shared, files: [{ path: "a.md", content: "a" }] }], ["PATCH", `/pages/${shared}/review`, { ownerId: person.id }], ["POST", `/pages/${shared}/review`], ["GET", "/review-due"], ["PATCH", "/tags/handbook", { name: "x" }], ["DELETE", "/tags/handbook"],
      ["GET", "/audit-log"], ["PATCH", "", { name: "Mine now" }], ["PUT", "/logo", { picture: null }], ["POST", "/invitations", { email: "a@b.test", role: "admin" }], ["PATCH", `/members/${person.id}`, { status: "active", role: "admin" }], ["PATCH", `/members/${editor.id}`, { status: "deactivated" }], ["POST", "/groups", { name: "x" }]] as [string, string, unknown?][])
      assert.equal((await get(base + path, method, body)).status, 403, `${role} ${method} ${path}`);
    assert.equal((await get(`${base}/members/${editor.id}/picture/${"a".repeat(64)}`)).status, 404);
    assert.equal((await get("/api/companies", "POST", { requestId: randomUUID(), name: "Mine" })).status, 403);

    // What the role allows.
    const revision = (await get(`${base}/pages/${inside}`)).data.page.revision, can = (need: string) => ["viewer", "commenter", "editor"].indexOf(role) >= ["viewer", "commenter", "editor"].indexOf(need);
    assert.equal((await get(`${base}/pages/${inside}/content`, "PUT", { baseRevision: revision, content: text(`by ${role}`) })).status, can("editor") ? 200 : 403);
    assert.equal((await get(`${base}/pages/${inside}`, "PATCH", { title: "Inside chapter" })).status, can("editor") ? 200 : 403);
    assert.equal((await get(`${base}/pages/${inside}/attachments`, "POST", new TextEncoder().encode("mine"))).status, can("editor") ? 200 : 403);
    const said = await get(`${base}/pages/${inside}/comments`, "POST", { body: `Hello @${editor.email} and @blair` });
    assert.equal(said.status, can("commenter") ? 200 : 403);
    if (said.status === 200) assert.deepEqual((await get(`${base}/pages/${inside}/comments`)).data.threads.at(-1).messages[0].mentions, [], "naming somebody does not tell whether they are here");
    // Only whoever wrote a comment deletes it: the guest not the admin's or the editor's, and they not the guest's. Closing a conversation is for everybody who may comment.
    const talk = await page("Whose comment", shared), comments = `${base}/pages/${talk}/comments`;
    for (const author of [admin, editor, ...(said.status === 200 ? [person] : [])]) {
      const id = (await author.request(comments, "POST", { body: "Whose is it" })).data.id, message = `${comments}/${id}/messages/${(await admin.request(comments)).data.threads.find((item: any) => item.id === id).messages[0].id}`;
      for (const other of [admin, editor, person]) if (other !== author) {
        assert.equal((await other.request(message, "DELETE")).status, 403, `${role}: somebody else's comment stays`);
        const may = other !== person || can("commenter");
        const react = (emoji: string, on = true) => other.request(`${message}/reactions`, "PUT", { emoji, on });
        assert.equal((await react("👍")).status, may ? 200 : 403, "whoever may comment may react");
        for (const step of ["resolve", "reopen"]) assert.equal((await other.request(`${comments}/${id}/${step}`, "POST", {})).status, may ? 200 : 403);
      }
      assert.equal((await author.request(message, "DELETE")).status, 200);
    }
    await admin.request(`${base}/pages/${talk}/archive`, "POST", {});
    // Taken back, so the next guest reads only what others wrote.
    if (said.status === 200) { const message = (await get(`${base}/pages/${inside}/comments`)).data.threads.at(-1).messages[0].id; assert.equal((await get(`${base}/pages/${inside}/comments/${said.data.id}/messages/${message}`, "DELETE")).status, 200); }
    const made = await get(`${base}/pages`, "POST", { title: "Made by a guest", parentId: shared });
    assert.equal(made.status, can("editor") ? 200 : 403);
    if (made.status === 200) { assert.equal((await get(`${base}/pages/${made.data.id}/public-snapshot`, "POST")).status, 403, "owning a page does not let a guest publish it"); assert.equal((await admin.request(`${base}/pages/${made.data.id}`)).status, 200); await admin.request(`${base}/pages/${made.data.id}/archive`, "POST", {}); }

    // Removed: closed with the next request.
    assert.equal((await admin.request(`${base}/members/${person.id}`, "PATCH", { status: "deactivated" })).status, 200);
    assert.ok([401, 403].includes((await get(`${base}/pages/${shared}`)).status));
    assert.equal((await store.db.select().from(schema.pageGrants).where(and(eq(schema.pageGrants.companyId, companyId), eq(schema.pageGrants.principalId, person.id)))).length, 0);
  }
  const events = (await admin.request(`${base}/audit-log?limit=100`)).data.events.map((event: any) => event.action);
  for (const action of ["page.invited", "page.invitation_accepted", "membership.guest_joined", "membership.guest_removed"]) assert.ok(events.includes(action), action);
});

test("sharing adds people and takes nothing away; only editors share and only admins add members", async context => {
  const { admin, editor, viewer, base, page, sent, client, tokenOf } = await setup(context);
  const top = await page("Open to everyone"), inside = await page("Inside", top), share = (who: { request: any }, id: string, body: object) => who.request(`${base}/pages/${id}/share`, "POST", body);
  const access = async (who: { request: any }, id: string) => { const answer = await who.request(`${base}/pages/${id}`); return answer.status === 200 ? answer.data.page.role : null; };
  assert.equal((await share(viewer, top, { emails: ["pat@outside.test"], role: "viewer" })).status, 403);
  const asked = await share(editor, top, { emails: ["Pat@Outside.test", "pat@outside.test", "lee@outside.test"], role: "commenter" });
  assert.deepEqual([asked.status, asked.data.invited.map((item: any) => [item.email, item.sent])], [200, [["pat@outside.test", true], ["lee@outside.test", true]]]);
  assert.deepEqual([await access(editor, top), await access(viewer, top)], ["editor", "viewer"], "everyone keeps what they had");
  const summary = (await editor.request(`${base}/pages/${top}/grants`)).data;
  assert.deepEqual([summary.inherits, summary.grants, summary.invited.map((item: any) => [item.email, item.role, item.open])], [true, [], [["lee@outside.test", "commenter", true], ["pat@outside.test", "commenter", true]]]);
  assert.deepEqual((await viewer.request(`${base}/pages/${top}/grants`)).data.invited, undefined);

  // Members get access at once, never less than before, and no email.
  const limited = await page("Limited"); await admin.request(`${base}/pages/${limited}/grants`, "PUT", { inherits: false, grants: [{ principalType: "user", principalId: admin.id, role: "editor" }] });
  const below = await page("Below limited", limited), before = sent.length;
  assert.equal(await access(editor, below), null);
  assert.deepEqual((await share(admin, below, { emails: [editor.email], people: [{ principalType: "user", principalId: viewer.id }], role: "editor" })).data.invited, []);
  assert.deepEqual([await access(editor, below), await access(viewer, below), await access(editor, limited), sent.length], ["editor", "viewer", null, before], "a workspace Viewer stays one, and the page above stays closed");
  assert.equal((await share(admin, below, { emails: [editor.email], role: "viewer" })).status, 200);
  assert.equal(await access(editor, below), "editor", "sharing again never lowers a role");
  assert.equal((await share(editor, below, { people: [{ principalType: "user", principalId: randomUUID() }], role: "viewer" })).status, 400);

  // The whole workspace.
  const join = { email: "new@outside.test", role: "viewer", pageId: limited };
  assert.equal((await editor.request(`${base}/invitations`, "POST", { ...join, pageId: top })).status, 403);
  assert.equal((await admin.request(`${base}/invitations`, "POST", join)).status, 200);
  const listed = (await admin.request(`${base}/pages/${limited}/grants`)).data.invited[0];
  assert.ok(listed.workspaceInvitationId);
  const preview = (await client()("/api/invitations/preview", "POST", { token: tokenOf(sent.at(-1)!) })).data;
  assert.deepEqual([preview.kind, preview.page.title, preview.page.inviter, "hasAccount" in preview], ["workspace", "Limited", "Alex", false]);
  const newcomer = client();
  assert.equal((await newcomer("/api/register", "POST", { name: "Newcomer", email: "new@outside.test", password, inviteToken: tokenOf(sent.at(-1)!) })).status, 200);
  assert.deepEqual([await access({ request: newcomer }, limited), await access({ request: newcomer }, top), (await newcomer("/api/me")).data.companies[0].role], ["viewer", "viewer", "viewer"]);
  assert.deepEqual((await admin.request(`${base}/pages/${limited}/grants`)).data.invited, []);
  // Cancelling the invitation to the workspace takes the page back as well.
  await admin.request(`${base}/invitations`, "POST", { ...join, email: "later@outside.test" });
  const open = (await admin.request(base)).data.invitations.find((item: any) => item.email === "later@outside.test");
  await admin.request(`${base}/invitations/${open.id}`, "DELETE");
  assert.deepEqual((await admin.request(`${base}/pages/${limited}/grants`)).data.invited, []);
  assert.equal(await access(admin, inside), "editor");
});

test("a page invitation works once, in time, for its address, and while its sender could share the page", async context => {
  const { store, admin, editor, base, page, sent, state, client, join, tokenOf, guest, companyId } = await setup(context);
  const first = await page("First"), second = await page("Second"), ask = (who: { request: any }, id: string, email: string, role = "viewer") => who.request(`${base}/pages/${id}/share`, "POST", { emails: [email], role });
  const preview = (token: string) => client()("/api/invitations/preview", "POST", { token }), stranger = await join("Dana");
  for (const bad of ["", "nobody", "a b@c.test", 5]) assert.equal((await admin.request(`${base}/pages/${first}/share`, "POST", { emails: [bad], role: "viewer" })).status, 400);
  assert.equal((await ask(admin, first, "x@outside.test", "admin")).status, 400);

  // The answer is the same for an address with an account and one without.
  const known = await ask(admin, first, stranger.email), unknown = await ask(admin, first, "unknown@outside.test"), shape = ({ data }: any) => [data.added, data.invited.map((item: any) => [Object.keys(item), item.sent])];
  assert.deepEqual(shape(known), shape(unknown));
  const forDana = tokenOf(sent.at(-2)!), forUnknown = tokenOf(sent.at(-1)!), [one, two] = [(await preview(forDana)).data, (await preview(forUnknown)).data];
  assert.deepEqual(Object.keys(one), Object.keys(two)); assert.ok(!("hasAccount" in one));
  assert.match(formattedEmail(sent.at(-1)!).text, /Alex invites you to read the page “First” in Alex Company\./);

  // A person of another workspace becomes a guest here and stays what they were there. Each link opens its own page and no other.
  await ask(editor, second, stranger.email, "editor"); const forSecond = tokenOf(sent.at(-1)!);
  assert.equal((await editor.request("/api/invitations/accept", "POST", { token: forDana })).status, 403);
  assert.deepEqual((await stranger.request("/api/invitations/accept", "POST", { token: forDana })).data, { companyId, pageId: first });
  assert.deepEqual((await stranger.request("/api/me")).data.companies.map((item: any) => item.role), ["admin", "guest"]);
  assert.deepEqual((await stranger.request(`${base}/pages`)).data.pages.map((item: any) => item.title), ["First"]);
  assert.equal((await stranger.request("/api/invitations/accept", "POST", { token: forSecond })).status, 200);
  assert.deepEqual((await stranger.request(`${base}/pages`)).data.pages.map((item: any) => [item.title, item.role]).sort(), [["First", "viewer"], ["Second", "editor"]]);
  assert.equal((await stranger.request("/api/invitations/accept", "POST", { token: forDana })).status, 400, "used");
  const count = sent.length; await ask(admin, second, stranger.email, "editor"); assert.equal(sent.length, count, "a guest needs no second invitation");

  // Expired, cancelled, sent again, another role.
  const invited = async () => (await admin.request(`${base}/pages/${first}/grants`)).data.invited[0], row = await invited(), route = `${base}/pages/${first}/share/${row.id}`;
  await store.db.update(schema.pageInvitations).set({ expiresAt: new Date(0) }).where(eq(schema.pageInvitations.id, row.id));
  assert.equal((await preview(forUnknown)).status, 400); assert.equal((await invited()).open, false); assert.equal((await admin.request(`${route}/link`, "POST")).status, 409);
  assert.deepEqual((await editor.request(`${route}/resend`, "POST")).data, { id: row.id, email: "unknown@outside.test", sent: true });
  assert.equal((await editor.request(route, "PATCH", { role: "commenter" })).status, 200);
  const again = tokenOf(sent.at(-1)!), link = (await admin.request(`${route}/link`, "POST")).data.url;
  assert.equal((await preview(again)).data.role, "commenter"); assert.ok(link.endsWith(again));
  assert.equal((await ask(admin, first, "unknown@outside.test", "editor")).status, 200); assert.equal((await admin.request(`${base}/pages/${first}/grants`)).data.invited.length, 1, "invited twice is one invitation");
  // The sender loses the right to share the page.
  await editor.request(`${route}/resend`, "POST"); await admin.request(`${base}/members/${editor.id}`, "PATCH", { role: "viewer" });
  assert.equal((await preview(again)).status, 400); await admin.request(`${base}/members/${editor.id}`, "PATCH", { role: "editor" }); assert.equal((await preview(again)).status, 200);
  await admin.request(`${base}/pages/${first}/archive`, "POST", {}); assert.equal((await preview(again)).status, 400); await admin.request(`${base}/pages/${first}/restore`, "POST", {});
  assert.equal((await admin.request(route, "DELETE")).status, 200); assert.equal((await preview(again)).status, 400);
  assert.equal((await client()("/api/register", "POST", { name: "Late", email: "unknown@outside.test", password, inviteToken: again })).status, 400);
  assert.equal((await client()("/api/register", "POST", { name: "Wrong", email: "wrong@outside.test", password, inviteToken: again })).status, 400);

  // Without email the invitation stays and its link can be copied.
  state.broken = true;
  const silent = (await ask(admin, first, "quiet@outside.test")).data.invited[0]; assert.equal(silent.sent, false);
  assert.match((await admin.request(`${base}/pages/${first}/share/${silent.id}/link`, "POST")).data.url, /\/invite#token=[a-f0-9]{64}$/);
  const whole = (await admin.request(`${base}/invitations`, "POST", { email: "quiet2@outside.test", role: "editor", pageId: first })).data; assert.equal(whole.sent, false);
  assert.equal((await admin.request(`${base}/invitations/${whole.id}/link`, "POST")).status, 200);
  state.broken = false;

  // A guest is made a member and keeps the pages. The last admin stays.
  const pat = await guest("Pat", second, "editor");
  assert.equal((await admin.request(`${base}/members/${pat.id}`, "PATCH", { role: "admin" })).status, 400);
  assert.equal((await editor.request(`${base}/members/${pat.id}`, "PATCH", { status: "active", role: "viewer" })).status, 403);
  assert.equal((await admin.request(`${base}/members/${pat.id}`, "PATCH", { status: "active", role: "editor" })).status, 200);
  assert.deepEqual([(await pat.request("/api/me")).data.companies[0].role, (await pat.request(`${base}/pages/${second}`)).data.page.role, (await pat.request(base)).data.members.length > 1], ["editor", "editor", true]);
  assert.equal((await admin.request(`${base}/members/${admin.id}`, "PATCH", { status: "deactivated" })).status, 409);
  // Someone who left comes back as a guest: only for the page.
  await admin.request(`${base}/members/${pat.id}`, "PATCH", { status: "deactivated" });
  await ask(admin, first, pat.email); const back = client();
  assert.equal((await back("/api/auth/sign-in/email", "POST", { email: pat.email, password, inviteToken: tokenOf(sent.at(-1)!) })).status, 200);
  assert.deepEqual((await back(`${base}/pages`)).data.pages.map((item: any) => item.title), ["First"]);
});

test("moving, choosing people, restoring and copying say or keep who can open a page", async context => {
  const { admin, editor, viewer, base, page, guest } = await setup(context);
  const shared = await page("Shared"), other = await page("Other"), moving = await page("Moving", shared), pat = await guest("Pat", shared, "viewer"), names = (list: any[]) => list.map(person => [person.name, person.guest]);
  const sees = async (id: string) => (await pat.request(`${base}/pages/${id}`)).status === 200, impact = async (id: string, parentId: string | null) => (await admin.request(`${base}/pages/${id}/move-impact`, "POST", { parentId })).data;
  const away = await impact(moving, other);
  assert.deepEqual([names(away.loses), names(away.gains)], [[["Pat", true]], []]);
  assert.equal((await admin.request(`${base}/pages/${moving}/move`, "POST", { parentId: other })).status, 409);
  assert.equal((await admin.request(`${base}/pages/${moving}/move`, "POST", { parentId: other, accessAcknowledgement: away.token })).status, 200); assert.equal(await sees(moving), false);
  const back = await impact(moving, shared); assert.deepEqual(names(back.gains), [["Pat", true]]);
  await admin.request(`${base}/pages/${moving}/move`, "POST", { parentId: shared, accessAcknowledgement: back.token }); assert.equal(await sees(moving), true);
  // Members mention with an address; the guest reads the name. A guest can be mentioned as well.
  await admin.request(`${base}/pages/${shared}/comments`, "POST", { body: `Please look, @${editor.email} and @${pat.email}` });
  const words = (await pat.request(`${base}/pages/${shared}/comments`)).data.threads[0].messages[0];
  assert.equal(words.body, "Please look, @Blair and @Pat"); assert.equal(words.mentions.length, 2);
  assert.deepEqual((await pat.request(`${base}/notifications`)).data.notifications.map((item: any) => item.kind), ["mention"]);
  // The page above gets a list: who loses it is said first.
  const only = { inherits: false, grants: [{ principalType: "user", principalId: editor.id, role: "editor" }] };
  const change = (await admin.request(`${base}/pages/${shared}/grants-impact`, "POST", only)).data;
  assert.deepEqual(names(change.loses).sort(), [["Casey", false], ["Pat", true]]); assert.equal(await sees(shared), true, "asking changes nothing");
  assert.equal((await viewer.request(`${base}/pages/${shared}/grants-impact`, "POST", only)).status, 403);
  const inherited = (await editor.request(`${base}/pages/${moving}/grants`)).data.inherited;
  assert.deepEqual([inherited.workspaceAccess, inherited.extra.map((grant: any) => [grant.principalId, grant.guest])], [true, [[pat.id, true]]]);
  // Switching between everyone and a list keeps a guest who is named in both.
  const named = { principalType: "user", principalId: pat.id, role: "viewer" };
  for (const body of [{ inherits: false, grants: [...only.grants, named] }, { inherits: true, grants: [named] }]) { assert.equal((await admin.request(`${base}/pages/${shared}/grants`, "PUT", body)).status, 200); assert.equal(await sees(shared), true); }
  assert.equal((await viewer.request(`${base}/pages/${shared}`)).status, 200);
  // A copy starts without guests.
  await admin.request(`${base}/pages/${shared}/grants`, "PUT", { inherits: false, grants: [...only.grants, named] });
  const copy = (await admin.request(`${base}/pages/${shared}/duplicate`, "POST")).data.id; assert.equal(await sees(copy), false);
  await admin.request(`${base}/pages/${shared}/grants`, "PUT", { inherits: true, grants: [named] });
  // Back from the archive without its page above: at the top, for the same people.
  await admin.request(`${base}/pages/${moving}/archive`, "POST", {}); await admin.request(`${base}/pages/${shared}/archive`, "POST", {});
  assert.equal(await sees(moving), false);
  assert.equal((await admin.request(`${base}/pages/${moving}/restore`, "POST", {})).status, 200);
  assert.deepEqual([await sees(moving), (await viewer.request(`${base}/pages/${moving}`)).status], [true, 200]);
});

test("a guest cannot test addresses, and removing somebody closes every invitation that waits for them", async context => {
  const { store, sent, admin, editor, base, page, guest, client, tokenOf, companyId } = await setup(context);
  const first = await page("First"), second = await page("Second"), get = (person: { request: ReturnType<typeof client> }) => person.request(`${base}/pages/${first}/comments`);
  const hal = await guest("Hal", first, "commenter"), typed = "@blair@example.test @casey@example.test @nobody@example.test";
  await hal.request(`${base}/pages/${first}/comments`, "POST", { body: typed });
  assert.equal((await get(hal)).data.threads[0].messages[0].body, typed, "known and unknown addresses look the same");
  await store.db.update(schema.user).set({ email: "blair.o'neil@example.test" }).where(eq(schema.user.id, editor.id));
  for (const body of ["@blair.o'neil@example.test hi", "@casey@example.test.Thanks", "@Casey@example.test-ok"]) await admin.request(`${base}/pages/${first}/comments`, "POST", { body });
  const seen = (await get(hal)).data.threads.slice(1).map((thread: any) => thread.messages[0].body);
  assert.deepEqual(seen, ["@Blair hi", "@Casey.Thanks", "@Casey-ok"]);
  assert.match(JSON.stringify((await get(admin)).data), /casey@example\.test/, "members read what was written");
  // A guest with the name of a member does not take over short mentions.
  await store.db.update(schema.user).set({ name: "Casey" }).where(eq(schema.user.id, hal.id));
  const made = (await admin.request(`${base}/pages/${first}/comments`, "POST", { body: "@casey look" })).data.id;
  assert.equal((await get(admin)).data.threads.find((thread: any) => thread.id === made).messages[0].mentions.length, 1);

  assert.equal((await admin.request(`${base}/pages/${second}/share`, "POST", { emails: [hal.email], role: "viewer" })).data.invited.length, 0, "a guest gets another page at once");
  const waits = await admin.request(`${base}/pages/${first}/share`, "POST", { emails: ["ida@outside.test"], role: "editor" }), one = tokenOf(sent.at(-1)!);
  assert.equal(waits.status, 200);
  await admin.request(`${base}/pages/${second}/share`, "POST", { emails: ["ida@outside.test"], role: "editor" }); const two = tokenOf(sent.at(-1)!);
  const ida = client(); assert.equal((await ida("/api/register", "POST", { name: "Ida", email: "ida@outside.test", password, inviteToken: one })).status, 200);
  const idaId = (await ida("/api/me")).data.user.id, own = (await ida(`${base}/pages`, "POST", { title: "", parentId: first })).data.id;
  assert.equal((await admin.request(`${base}/members/${idaId}`, "PATCH", { status: "deactivated" })).status, 200);
  assert.equal((await client()("/api/auth/sign-in/email", "POST", { email: "ida@outside.test", password, inviteToken: two })).status, 400, "the other link is closed too");
  const [left] = await store.db.select().from(schema.memberships).where(and(eq(schema.memberships.companyId, companyId), eq(schema.memberships.userId, idaId)));
  assert.equal(left.status, "deactivated"); assert.ok(own);

  await admin.request(`${base}/pages/${first}/share`, "POST", { emails: ["jo@outside.test"], role: "viewer" });
  const invitation = (await admin.request(`${base}/pages/${first}/grants`)).data.invited.find((item: any) => item.email === "jo@outside.test").id;
  await store.db.insert(schema.auditEvents).values(Array.from({ length: 200 }, () => ({ id: randomUUID(), companyId, actor: admin.id, action: "page.invited", target: first })));
  assert.equal((await admin.request(`${base}/pages/${first}/share/${invitation}/resend`, "POST")).status, 429, "sending again counts as well");
});

test("only an invitation to the workspace marks an address as confirmed", async context => {
  const { store, sent, admin, base, page, tokenOf } = await setup(context), asked: [string, boolean][] = [];
  const identityPlatform = { tenant: "test", find: async () => null, prepare: async (_: string, email: string, verified: boolean) => { asked.push([email, verified]); throw new Error("Stop here."); } } as any;
  const app = createApp({ db: store.db, origin, attachmentStorage: "database", secret: "test-secret-only-4b8c94b68da4933a43b0fd0ef33487de", environment: "test", identityPlatform, mailProvider: { kind: "test", async send() {} } });
  const register = (email: string, inviteToken: string) => app.handle(new Request(`${origin}/api/register`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ name: "New Person", email, password, inviteToken }) }), email);
  await admin.request(`${base}/pages/${await page("One")}/share`, "POST", { emails: ["kay@outside.test"], role: "viewer" }); await register("kay@outside.test", tokenOf(sent.at(-1)!));
  await admin.request(`${base}/invitations`, "POST", { email: "lee@outside.test", role: "viewer" }); await register("lee@outside.test", tokenOf(sent.at(-1)!));
  assert.deepEqual(asked, [["kay@outside.test", false], ["lee@outside.test", true]]);
});
