import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("the staging probe registers an owner and certifies backlinks and the invitation", async context => {
  const directory = await mkdtemp(join(tmpdir(), "gather-certification-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const reportPath = join(directory, "report.json");
  const origin = "https://gather.example.test";
  const inbox = "recipient@example.test";
  const mailbox = "https://api.mail.tm";
  const session = "session=fixture";
  const companyPath = "/api/companies/fixture-company";
  const probeEnvironment = {
    NEANDER_CERTIFICATION_ORIGIN: origin,
    NEANDER_CERTIFICATION_INBOX: inbox,
    NEANDER_CERTIFICATION_MAIL_TOKEN: "mail-fixture",
    NEANDER_CERTIFICATION_DEMO_PASSWORD: undefined,
    NEANDER_CERTIFICATION_BROWSER_PROFILE: undefined,
  };
  for (const [key, value] of Object.entries(probeEnvironment)) {
    const previous = process.env[key];
    context.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const originalArgv = process.argv;
  context.after(() => { process.argv = originalArgv; });
  process.argv = [...originalArgv.slice(0, 2), reportPath];

  const invitation = { id: "fixture-invitation", email: inbox };
  const pages = origin + companyPath + "/pages";
  const source = pages + "/fixture-directory";
  const targetId = "fixture-handover-id";
  const slug = "fixture-handover";
  const targetPath = `/p/${targetId}`;
  const fullTarget = `${origin}/p/${slug}?view=summary#cell`;
  const backlinks = `${pages}/${targetId}/backlinks`;
  const table = { type: "table", content: { type: "tableContent", rows: [
    { cells: [{ type: "tableCell", content: [{ type: "link", href: fullTarget, content: [{ type: "text", text: "Handover" }] }] }] },
  ] } };
  const directoryBacklink = () => Response.json({ pages: [{ id: "fixture-directory" }] });
  const requests = [
    ["GET", origin + "/ready", null, new Response("")],
    ["GET", origin + "/api/me", null, new Response(null, { status: 401 })],
    ["POST", origin + "/api/register", null, Response.json({}, { headers: { "Set-Cookie": session + "; Secure; HttpOnly" } })],
    ["GET", origin + "/api/me", session, Response.json({
      user: { id: "fixture-owner" }, companies: [{ companyId: "fixture-company", role: "admin" }],
    })],
    ["POST", pages, session, Response.json({ id: "fixture-directory" })],
    ["POST", pages, session, Response.json({ id: targetId, slug })],
    ["GET", `${pages}/${targetId}`, session, Response.json({ page: { id: targetId } })],
    ["GET", `${pages}/by-slug/${slug}`, session, Response.json({ page: { id: targetId } })],
    ["PUT", source + "/content", session, Response.json({ revision: 2 })],
    ["GET", source, session, Response.json({ page: { content: [table] } })],
    ["GET", backlinks, session, directoryBacklink()],
    ["PUT", source + "/content", session, Response.json({ revision: 3 })],
    ["GET", backlinks, session, directoryBacklink()],
    ["PUT", source + "/content", session, Response.json({ revision: 4 })],
    ["GET", backlinks, session, Response.json({ pages: [] })],
    ["POST", source + "/revisions/2/restore", session, Response.json({ revision: 5 })],
    ["GET", backlinks, session, directoryBacklink()],
    ["POST", origin + companyPath + "/invitations", session, Response.json({ emailRequested: true })],
    ["GET", origin + companyPath, session, Response.json({ invitations: [{ ...invitation, emailStatus: "queued" }] })],
    ["GET", mailbox + "/messages", null, Response.json({ "hydra:member": [{ id: "fixture-message", subject: "You are invited to Gather" }] })],
    ["GET", mailbox + "/messages/fixture-message", null, Response.json({
      id: "fixture-message", to: [{ address: inbox }], text: origin + "/invite#token=fixture",
    })],
    ["GET", origin + companyPath, session, Response.json({ invitations: [{ ...invitation, emailStatus: "accepted" }] })],
    ["POST", origin + "/api/auth/sign-out", session, Response.json({})],
  ] as const;
  let requestIndex = 0;
  context.mock.method(globalThis, "fetch", async (url: string | URL | Request, options?: RequestInit) => {
    assert.ok(url instanceof URL && options);
    const expected = requests[requestIndex++];
    assert.ok(expected, "Unexpected request from certification");
    const [method, href, cookie, response] = expected;
    const headers = new Headers(options.headers);
    assert.equal(options.method ?? "GET", method);
    assert.equal(url.href, href);
    assert.equal(headers.get("cookie"), cookie);
    if (url.origin === origin) assert.equal(headers.get("origin"), origin);
    else assert.equal(headers.get("authorization"), "Bearer mail-fixture");
    if (url.pathname === "/api/register") {
      const owner = JSON.parse(String(options.body));
      assert.match(owner.email, /^certify-[a-f0-9]+@pages\.test$/);
      assert.ok(owner.password.length >= 12 && owner.password.length <= 128);
      assert.ok(owner.name && owner.companyName);
    }
    if (url.pathname.endsWith("/invitations")) {
      assert.deepEqual(JSON.parse(String(options.body)), { email: inbox, role: "editor" });
    }
    if (url.href === source + "/content") {
      const { baseRevision, content } = JSON.parse(String(options.body));
      if (baseRevision === 1) assert.deepEqual(content, [table]);
      else if (baseRevision === 2) assert.deepEqual(content[0].content.map((link: { href: string }) => link.href), [targetPath, fullTarget]);
      else assert.deepEqual([baseRevision, content], [3, []]);
    }
    return response;
  });

  await import(new URL("../.neander/certify.mjs", import.meta.url).href);
  assert.equal(requestIndex, requests.length);
  assert.deepEqual(JSON.parse(await readFile(reportPath, "utf8")), {
    auth: { status: "passed", reference: "user:fixture-owner" },
    database: { status: "passed", reference: "invitation:fixture-invitation" },
    email: { status: "passed", reference: "message:fixture-message" },
    scheduling: { status: "passed", reference: "scheduled-receipt:fixture-invitation" },
    functions: { status: "passed", reference: "review-worker-receipt:fixture-invitation" },
  });
});
