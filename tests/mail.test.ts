import { test } from "node:test";
import assert from "node:assert/strict";
import { MailUnavailableError, type Mail } from "../server/mail.ts";
import { createMailProviderFromEnvironment, createResendMailProvider } from "./fixtures/legacy-mail.ts";

test("Resend configuration stays server-side and sends text and HTML with the existing idempotency key", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  let request: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input); request = init; return new Response(null, { status: 202 });
  };
  try {
    const configured = createMailProviderFromEnvironment("production", { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "server-only-key", EMAIL_FROM: "Gather <pages@example.test>" });
    assert.equal(configured.kind, "delivery");
    await configured.send({ to: "person@example.test", kind: "mention", company: "Design", pageTitle: "Roadmap", url: "https://wiki.example.test/p/page", idempotencyKey: "notification-123" });
    assert.equal(requestUrl, "https://api.resend.com/emails");
    const headers = new Headers(request?.headers);
    assert.equal(headers.get("Authorization"), "Bearer server-only-key");
    assert.equal(headers.get("Idempotency-Key"), "notification-123");
    const { html, ...originalFields } = JSON.parse(String(request?.body));
    assert.deepEqual(originalFields, {
      from: "Gather <pages@example.test>", to: ["person@example.test"], subject: "You were mentioned on Roadmap",
      text: "You were mentioned on “Roadmap” in Design. View it here: https://wiki.example.test/p/page",
    });
    assert.match(html, /href="https:\/\/wiki\.example\.test\/p\/page"[^>]*>View page<\/a>/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("each email retains its full plain-text copy and its HTML links escape the exact target", async () => {
  const company = 'Design <em>星 & "Café"</em>';
  const pageTitle = '<strong>手順 & "Ops"</strong>';
  const cases = [
    { kind: "invitation", path: "/invite#token=fictional%2Bvalue", subject: `You’re invited to ${company}`, context: `You have been invited to ${company}.`, textAction: " Accept the invitation", label: "Accept invitation" },
    { kind: "password-reset", path: "/reset-password#token=fictional%2Bvalue", subject: "Reset your Neander Team Wiki password", context: "Use this link to reset your password", textAction: "", label: "Reset password" },
    { kind: "mention", path: "/p/page?company=fictional&from=notice", subject: `You were mentioned on ${pageTitle}`, context: `You were mentioned on “${pageTitle}” in ${company}.`, textAction: " View it here", label: "View page" },
    { kind: "review-reminder", path: "/p/page?company=fictional&from=notice", subject: `A page is due for review: ${pageTitle}`, context: `The page “${pageTitle}” in ${company} is due for review.`, textAction: " Open it here", label: "Open page for review" },
  ] as const;

  for (const { kind, path, subject, context, textAction, label } of cases) {
    const url = "https://wiki.example.test" + path;
    const provider = createResendMailProvider("fixture-key", "Gather <pages@example.test>", async (_input, init) => {
      const payload = JSON.parse(String(init?.body));
      assert.deepEqual(payload.to, ["person@example.test"]);
      assert.equal(payload.subject, subject);
      assert.equal(payload.text, `${context}${textAction}: ${url}`);
      assert.ok(payload.html.includes(`href="${url.replaceAll("&", "&amp;")}"`));
      assert.ok(payload.html.includes(`>${label}</a>`));
      assert.ok(payload.html.includes("Sent by Neander Team Wiki, your team wiki."));
      assert.doesNotMatch(payload.html, /<em>|<strong>|<script/i);
      if (kind !== "password-reset") assert.ok(payload.html.includes("&lt;em&gt;星 &amp; &quot;Café&quot;&lt;/em&gt;"));
      if (kind === "mention" || kind === "review-reminder") assert.ok(payload.html.includes("&lt;strong&gt;手順 &amp; &quot;Ops&quot;&lt;/strong&gt;"));
      return new Response(null, { status: 202 });
    });
    await provider.send({ to: "person@example.test", kind, company, pageTitle, url });
  }
});

test("retries of pre-format notifications preserve the previous provider payload under the same key", async () => {
  const previouslySubmitted = {
    from: "Gather <pages@example.test>", to: ["person@example.test"], subject: "A page is due for review: Roadmap",
    text: "The page “Roadmap” in Design is due for review. Open it here: https://wiki.example.test/p/page",
  };
  const attempt = { to: "person@example.test", kind: "review-reminder", company: "Design", pageTitle: "Roadmap",
    url: "https://wiki.example.test/p/page", idempotencyKey: "previously-submitted" } satisfies Mail;
  const provider = createResendMailProvider("fixture-key", previouslySubmitted.from, async (_input, init) => {
    assert.equal(new Headers(init?.headers).get("Idempotency-Key"), attempt.idempotencyKey);
    return new Response(null, { status: init?.body === JSON.stringify(previouslySubmitted) ? 202 : 409 });
  });
  await assert.rejects(provider.send(attempt), /HTTP 409/);
  await provider.send({ ...attempt, legacyTextOnly: true });
});

test("the HTML sender rejects non-web actions before submitting a request", async () => {
  let requests = 0;
  const provider = createResendMailProvider("fixture-key", "Gather <pages@example.test>", async () => {
    requests++;
    return new Response(null, { status: 202 });
  });
  await assert.rejects(provider.send({ to: "person@example.test", kind: "invitation", url: "data:text/plain,unsafe" }), /could not be delivered/);
  assert.equal(requests, 0);
});

test("missing or disabled Resend settings report unavailable instead of succeeding", async () => {
  const missing = createMailProviderFromEnvironment("production", { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "", EMAIL_FROM: "" });
  assert.equal(missing.kind, "unavailable");
  await assert.rejects(missing.send({ to: "person@example.test", kind: "review-reminder", url: "https://wiki.example.test" }), /Email delivery is unavailable/);
  const disabled = createMailProviderFromEnvironment("development", { EMAIL_PROVIDER: "disabled" });
  await assert.rejects(disabled.send({ to: "person@example.test", kind: "mention", url: "https://wiki.example.test" }), /Email delivery is disabled/);
  const none = createMailProviderFromEnvironment("production", { EMAIL_PROVIDER: "none" });
  await assert.rejects(none.send({ to: "person@example.test", kind: "mention", url: "https://wiki.example.test" }), /Email delivery is disabled/);
});

test("production missing-credential fallback sends nothing, logs safe metadata, and rejects delivery", async () => {
  const originalWarn = console.warn;
  const originalFetch = globalThis.fetch;
  const logs: string[] = [];
  let outboundRequests = 0;
  console.warn = (...values: unknown[]) => { logs.push(values.map(value => typeof value === "string" ? value : JSON.stringify(value)).join(" ")); };
  globalThis.fetch = async () => { outboundRequests += 1; return new Response(null, { status: 202 }); };
  const sensitiveValues = [
    "private.person@example.test",
    "https://private.example.test/reset?token=secret-url-token",
    "secret-url-token",
    "private workspace name",
    "private page title",
    "private-idempotency-key",
    "server-resend-secret",
  ];
  try {
    const missingConfigurations: NodeJS.ProcessEnv[] = [
      {},
      { EMAIL_PROVIDER: "console" },
      { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "server-resend-secret" },
      { EMAIL_PROVIDER: "resend", EMAIL_FROM: "Gather <pages@example.test>" },
    ];
    const message = {
      to: sensitiveValues[0], kind: "password-reset" as const, url: sensitiveValues[1], company: sensitiveValues[3],
      pageTitle: sensitiveValues[4], idempotencyKey: sensitiveValues[5],
    };
    for (const settings of missingConfigurations) {
      const provider = createMailProviderFromEnvironment("production", settings);
      assert.equal(provider.kind, "unavailable");
      await assert.rejects(provider.send(message), error => {
        assert.ok(error instanceof MailUnavailableError);
        assert.equal(error.status, 503);
        assert.match(error.message, /Email delivery is unavailable/);
        return true;
      });
    }
    assert.equal(outboundRequests, 0);
    const warningOutput = logs.join("\n");
    assert.equal(logs.length, missingConfigurations.length);
    assert.match(warningOutput, /Email delivery unavailable; no message was sent/);
    assert.match(warningOutput, /password-reset/);
    assert.match(warningOutput, /"provider":"unset"/);
    assert.match(warningOutput, /"provider":"console"/);
    assert.match(warningOutput, /"provider":"resend"/);
    assert.match(warningOutput, /"kind":"password-reset"/);
    for (const value of sensitiveValues) assert.equal(warningOutput.includes(value), false);
  } finally {
    console.warn = originalWarn;
    globalThis.fetch = originalFetch;
  }
});

test("development console email behavior remains available", async () => {
  const originalInfo = console.info;
  const logs: string[] = [];
  console.info = (...values: unknown[]) => { logs.push(values.map(String).join(" ")); };
  try {
    const provider = createMailProviderFromEnvironment("development", {});
    assert.equal(provider.kind, "console");
    await provider.send({ to: "person@example.test", kind: "mention", url: "https://wiki.example.test/page" });
    assert.match(logs.join("\n"), /person@example\.test/);
    assert.match(logs.join("\n"), /https:\/\/wiki\.example\.test\/page/);
  } finally {
    console.info = originalInfo;
  }
});

test("Resend errors are surfaced without exposing provider response details", async () => {
  const provider = createResendMailProvider("server-only-key", "pages@example.test", async () => new Response("secret provider response", { status: 401 }));
  await assert.rejects(provider.send({ to: "person@example.test", kind: "password-reset", url: "https://wiki.example.test/reset" }), error => {
    assert.match((error as Error).message, /HTTP 401/);
    assert.equal((error as Error).message.includes("secret provider response"), false);
    assert.equal((error as Error).message.includes("server-only-key"), false);
    return true;
  });
});
