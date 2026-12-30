import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";
import postcss from "postcss";
import { accessChanged, availablePrincipals, emptyGrantMessage, inheritLabel, moveNeedsReview, sharingPrincipals } from "../src/sharingModel.ts";

test("sharing UI offers active users and groups without duplicating selected entries", () => {
  const principals = sharingPrincipals([
    { userId: "active", name: "Active user", email: "active@example.test", role: "viewer", status: "active", joinedAt: "2026-01-01T00:00:00Z", picture: null },
    { userId: "removed", name: "Removed user", email: "removed@example.test", role: "editor", status: "deactivated", joinedAt: "2026-01-01T00:00:00Z", picture: null },
  ], [{ id: "team", name: "Team group" }]);
  assert.deepEqual(principals.map(entry => entry.key), ["user:active", "group:team"]);
  assert.deepEqual(availablePrincipals(principals, [{ principalType: "user", principalId: "active", role: "viewer" }]).map(entry => entry.key), ["group:team"]);
  assert.equal(availablePrincipals(principals, []).length, 2, "removed grants can be added again");
});

test("move UI requires a fresh explicit acknowledgement only when effective access changes", () => {
  const impact = { changed: true, token: "current" };
  assert.equal(moveNeedsReview(impact, null, false), true);
  assert.equal(moveNeedsReview(impact, { token: "current" }, false), true);
  assert.equal(moveNeedsReview(impact, { token: "stale" }, true), true);
  assert.equal(moveNeedsReview(impact, { token: "current" }, true), false);
  assert.equal(moveNeedsReview({ ...impact, changed: false }, null, false), false);
});

test("sharing UI says what an empty list of people means", () => {
  assert.match(emptyGrantMessage, /only admins can open this page/);
});

test("sharing UI labels workspace admins separately from editable grant roles", () => {
  const principals = sharingPrincipals([{ userId: "admin", name: "Admin user", email: "admin@example.test", role: "admin", status: "active", joinedAt: "2026-01-01T00:00:00Z", picture: null }], []);
  assert.match(principals[0].note, /Admin, can always edit/);
  assert.equal(availablePrincipals(principals, [{ principalType: "user", principalId: "admin", role: "viewer" }]).length, 0);
});

test("permissions layout overrides workspace sizing and keeps actions outside its scrolling body", () => {
  const panel = readFileSync(new URL("../src/PermissionsPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /<div className="pw-permissions-body">[\s\S]*?<\/div>\s*\{error &&[\s\S]*?\{dirty && <div className="pw-permissions-foot">/, "a problem and the buttons stand below the part that scrolls");
  assert.match(panel, /pw-permission-select/);
  const styles = postcss.parse(readFileSync(new URL("../src/pages.css", import.meta.url), "utf8"));
  const declarations = (selector: string) => {
    const values: Record<string, string> = {};
    styles.walkRules(selector, rule => { rule.walkDecls(declaration => { values[declaration.prop] = declaration.value; }); });
    return values;
  };
  const both = declarations('.pw-permissions:is([data-slot="popover-content"], [data-slot="dialog-content"])');
  assert.equal(both.display, "flex");
  assert.equal(both["flex-direction"], "column");
  assert.equal(both["min-height"], "0");
  assert.equal(both["min-width"], "0");
  const window = declarations('.pw-permissions[data-slot="popover-content"]');
  assert.equal(window["max-width"], "calc(100vw - 24px)");
  assert.equal(window["max-height"], "var(--radix-popover-content-available-height)");
  assert.equal(declarations(".pw-permissions-body")["overflow-y"], "auto");
  assert.equal(declarations(".pw-permissions-body")["min-height"], "0");
  assert.equal(declarations(".pw-permission-list li > span:not([data-avatar])")["overflow-wrap"], "anywhere");
  assert.equal(declarations('.pw-permission-select[data-slot="select-content"]')["min-height"], "0");
  const sheet = declarations('body .pw-permissions[data-slot="dialog-content"]');
  assert.equal(sheet.width, "100vw");
  assert.equal(sheet.bottom, "0");
});

test("sharing UI knows whether something changed and names what a page follows", () => {
  const ana = { principalType: "user" as const, principalId: "ana", role: "viewer" as const }, team = { principalType: "group" as const, principalId: "team", role: "editor" as const };
  assert.equal(accessChanged({ inherits: true, grants: [] }, true, []), false);
  assert.equal(accessChanged({ inherits: true, grants: [] }, false, []), true);
  assert.equal(accessChanged({ inherits: false, grants: [ana, team] }, false, [team, ana]), false, "the order doesn't matter");
  assert.equal(accessChanged({ inherits: false, grants: [ana] }, false, [{ ...ana, role: "editor" }]), true);
  const summary = { inherits: true, role: "editor" as const, canManage: true, grants: [], inherited: { source: "Workspace", grants: [], entriesVisible: true, workspaceAccess: true } };
  assert.equal(inheritLabel(summary, null), "Everyone in the workspace");
  assert.equal(inheritLabel(summary, "“Handbook”"), "Same as “Handbook”");
});

async function loadPermissionDetails() {
  const source = new URL("../src/PermissionDetails.tsx", import.meta.url);
  const result = await transformWithOxc(readFileSync(source, "utf8"), fileURLToPath(source), { jsx: { runtime: "automatic" } });
  const temporaryRoot = new URL("../.tmp/", import.meta.url);
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(fileURLToPath(new URL("sharing-ui-", temporaryRoot)));
  try {
    const compiled = join(directory, "PermissionDetails.mjs");
    await writeFile(compiled, result.code);
    return (await import(pathToFileURL(compiled).href) as typeof import("../src/PermissionDetails.tsx")).PermissionDetails;
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("rendered permission details distinguish inheritance and overrides", async () => {
  const Details = await loadPermissionDetails();
  assert.ok(Details);
  const summary = { inherits: true, role: "editor" as const, canManage: true, grants: [], inherited: { source: "Page: Team handbook", grants: [{ principalType: "group" as const, principalId: "team", role: "commenter" as const }], entriesVisible: true, workspaceAccess: false } };
  const html = renderToStaticMarkup(createElement(Details, { summary, inherits: true, label: () => "Team group" }));
  const admin = renderToStaticMarkup(createElement(Details, { summary: { ...summary, workspaceRole: "admin" }, inherits: false, label: () => "Team group" }));
  assert.match(admin, /You <strong>can edit<\/strong>, because admins can always open and edit everything/);
  assert.match(html, /aria-label="Who can open it"/); assert.match(html, /Team group/); assert.match(html, /can comment/);
  const explicit = renderToStaticMarkup(createElement(Details, { summary, inherits: false, label: () => "Team group" }));
  assert.doesNotMatch(explicit, /Team handbook|Team group/);
  const readOnly = renderToStaticMarkup(createElement(Details, { summary: { ...summary, canManage: false, role: "viewer" }, inherits: true, label: () => "Secret principal" }));
  assert.match(readOnly, /Everyone who can open “Team handbook”/); assert.match(readOnly, /You can’t see who that is/); assert.match(readOnly, /Only people who can edit may change/); assert.doesNotMatch(readOnly, /Secret principal/);
});
