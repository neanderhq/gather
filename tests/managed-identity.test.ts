import assert from "node:assert/strict";
import { test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { verifyPassword } from "better-auth/crypto";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/database.ts";
import type { IdentityPlatform, NativeAccount } from "../server/identity-platform.ts";
import type { Mail } from "../server/mail.ts";
import { account, companies, managedIdentities, managedPasswordChanges, memberships, session, user, verification } from "../server/schema.ts";

const origin = "https://wiki-identity.example.test";
const secret = "local-managed-identity-fixture-only-secret";
const password = "Fictional workspace password Ａ 42";
const replacement = "Fictional new password 43";

function providerFixture() {
  const directory = new Map<string, NativeAccount & { password?: string; localHash?: string }>();
  const writes = new Map<string, number>(), imports = new Map<string, number>();
  let epoch = 0, loseImport: string | undefined;
  const provider: IdentityPlatform = {
    tenant: "wiki-fixture-tenant",
    async find(uid) {
      const identity = directory.get(uid);
      if (!identity) return null;
      return { uid, email: identity.email, enabled: identity.enabled, epoch: identity.epoch };
    },
    async prepare(uid, email) {
      assert.ok(!directory.has(uid));
      directory.set(uid, { uid, email, enabled: false, epoch: String(++epoch) });
    },
    async importPassword(uid, email, localHash) {
      assert.ok(!directory.has(uid));
      directory.set(uid, { uid, email, enabled: true, localHash, epoch: String(++epoch) });
      imports.set(uid, (imports.get(uid) ?? 0) + 1);
      if (loseImport === uid) {
        loseImport = undefined;
        throw new Error("Disposable transport lost an accepted identity import reply.");
      }
    },
    async setPassword(uid, value, activate) {
      const current = directory.get(uid)!;
      assert.ok(current);
      writes.set(uid, (writes.get(uid) ?? 0) + 1);
      directory.set(uid, { uid, email: current.email, enabled: current.enabled || !!activate,
        password: value.normalize("NFKC"), epoch: String(++epoch) });
    },
    async authenticate(uid, email, input) {
      const current = directory.get(uid);
      if (!current?.enabled || current.email !== email) return false;
      return current.localHash ? verifyPassword({ hash: current.localHash, password: input }) : current.password === input.normalize("NFKC");
    },
  };
  return { provider, directory, writes, imports, loseNextImport: (uid: string) => { loseImport = uid; } };
}

test("managed cutover retains original UID, recovery, transaction and replay boundaries", async context => {
  const { db, close } = await openDatabase("memory://");
  const { provider, directory, writes, imports, loseNextImport } = providerFixture();
  const deliveries: Mail[] = [];
  function openApp(identityPlatform?: IdentityPlatform) {
    return createApp({ db, origin, secret, environment:"test", identityPlatform,
      mailProvider:{kind:"test", async send(message) { deliveries.push(message); }},
    });
  }
  let app = openApp();
  function client() {
    let cookie = "";
    return async (path: string, data?: unknown) => {
      const response = await app.handle(new Request(origin + path, {
        method: data === undefined ? "GET" : "POST",
        headers:{ origin, "content-type":"application/json", ...(cookie ? { cookie } : {}) },
        ...(data === undefined ? {} : { body:JSON.stringify(data) }),
      }));
      for (const value of response.headers.getSetCookie()) {
        if (value.includes("session_token=")) cookie = value.split(";")[0];
      }
      return response;
    };
  }
  const owner = client(), anonymous = client();
  const tokenOf = () => new URLSearchParams(new URL(deliveries.at(-1)!.url).hash.slice(1)).get("token")!;
  const resetRequest = (email: string) => anonymous("/api/auth/request-password-reset", { email });
  const reset = (token: string, newPassword = replacement) => anonymous("/api/auth/reset-password", { token, newPassword });
  const login = (email: string, input = password) => client()("/api/auth/sign-in/email", { email, password: input });
  try {
    const email = "legacy-owner@example.test";
    assert.equal((await owner("/api/register",{name:"Legacy Owner",companyName:"Existing workspace",email,password})).status,200);
    const original = await (await owner("/api/me")).json();
    const uid = original.user.id, company = original.companies[0].companyId;
    assert.equal((await resetRequest(email)).status,200);
    const beforeCutover = tokenOf();
    app = openApp(provider);

    await context.test("original normalized credential, membership, cookie and existing reset record survive an interrupted import", async () => {
      loseNextImport(uid);
      assert.equal((await owner("/api/me")).status,503);
      const [originalCredential] = await db.select().from(account).where(eq(account.userId,uid));
      assert.equal(originalCredential.providerId,"credential");
      assert.ok(originalCredential.password);
      app = openApp(provider);
      const response = await owner("/api/me");
      assert.equal(response.status,200);
      assert.deepEqual(await response.json(),original);
      assert.equal(directory.get(uid)?.email,email);
      assert.equal(imports.get(uid),1);
      const [row] = await db.select().from(account).where(eq(account.userId,uid));
      assert.equal(row.providerId,"identity-platform");
      assert.equal(row.password,null);
      assert.equal((await login(email,password.normalize("NFKC"))).status,200);
      assert.equal((await login(email,"incorrect")).status,401);
      assert.equal((await db.select().from(verification).where(eq(verification.identifier,`reset-password:${beforeCutover}`))).length,1);
    });

    await context.test("an accepted native password with a failed app commit revokes app use and resumes without replaying the mutation", async () => {
      await db.execute(sql`ALTER TABLE managed_identities ADD CONSTRAINT identity_reset_finalize
        CHECK (email <> 'legacy-owner@example.test' OR credential_epoch = '1') NOT VALID`);
      assert.equal((await reset(beforeCutover)).status,500);
      assert.equal(writes.get(uid),1);
      assert.equal((await owner("/api/me")).status,401);
      assert.equal((await login(email,password)).status,401);
      assert.equal((await reset(beforeCutover,replacement+"different")).status,409);
      await db.execute(sql`ALTER TABLE managed_identities DROP CONSTRAINT identity_reset_finalize`);
      app = openApp(provider);
      const attempts = await Promise.all([reset(beforeCutover),reset(beforeCutover)]);
      assert.deepEqual(attempts.map(response=>response.status).sort(),[200,400]);
      assert.equal(writes.get(uid),1);
      assert.equal((await reset(beforeCutover)).status,400);
      assert.equal((await login(email,password)).status,401);
      assert.equal((await login(email,replacement)).status,200);
      assert.equal((await owner("/api/me")).status,401);
      assert.equal((await anonymous("/api/me")).status,401);
      assert.equal((await login(email,"another invalid password")).status,401);
    });

    await context.test("the managed reset route respects original 30-minute expiry", async () => {
      assert.equal((await resetRequest(email)).status,200);
      const token = tokenOf();
      const id = `reset-password:${token}`;
      const [record] = await db.select().from(verification).where(eq(verification.identifier,id));
      assert.ok(record.expiresAt.getTime() > Date.now()+1_790_000 && record.expiresAt.getTime() <= Date.now()+1_800_000);
      await db.update(verification).set({expiresAt:new Date(0)}).where(eq(verification.identifier,id));
      assert.equal((await reset(token)).status,400);
      assert.equal(writes.get(uid),1);
    });

    await context.test("native sign-in resolves an expired interrupted reset without reapplying a password", async () => {
      const prior = client(), next = replacement + " after expiry";
      assert.equal((await prior("/api/auth/sign-in/email",{email,password:replacement})).status,200);
      assert.equal((await resetRequest(email)).status,200);
      const token = tokenOf();
      const [binding] = await db.select().from(managedIdentities).where(eq(managedIdentities.userId,uid));
      await db.execute(sql`ALTER TABLE managed_identities ADD CONSTRAINT identity_reset_expiry_finalize
        CHECK (email <> 'legacy-owner@example.test' OR credential_epoch = '2') NOT VALID`);
      assert.equal(binding.credentialEpoch,"2");
      assert.equal((await reset(token,next)).status,500);
      assert.equal(writes.get(uid),2);
      await db.execute(sql`ALTER TABLE managed_identities DROP CONSTRAINT identity_reset_expiry_finalize`);
      await db.update(managedPasswordChanges).set({expiresAt:new Date(0)}).where(eq(managedPasswordChanges.userId,uid));
      await db.update(verification).set({expiresAt:new Date(0)}).where(eq(verification.identifier,`reset-password:${token}`));
      app = openApp(provider);
      assert.equal((await login(email,replacement)).status,401);
      assert.equal((await login(email,next)).status,200);
      assert.equal(writes.get(uid),2);
      assert.equal((await prior("/api/me")).status,401);
      assert.equal((await reset(token,next)).status,400);
      assert.equal(await db.$count(managedPasswordChanges,eq(managedPasswordChanges.userId,uid)),0);
    });

    await context.test("an outside credential epoch invalidates old reset links and signed app sessions", async () => {
      const recent = client();
      assert.equal((await recent("/api/auth/sign-in/email",{email,password:replacement+" after expiry"})).status,200);
      assert.equal((await resetRequest(email)).status,200);
      const stale = tokenOf();
      await provider.setPassword(uid,"New password at assigned tenant 44");
      assert.equal((await reset(stale)).status,400);
      assert.equal((await recent("/api/me")).status,401);
      assert.equal((await reset(stale)).status,400);
      assert.equal((await login(email,replacement+" after expiry")).status,401);
    });

    await context.test("a failed local workspace commit leaves only a disabled reservation; activation can resume and never adopt other inputs", async () => {
      const input = {name:"New owner",companyName:"Deferred workspace",email:"retry@example.test",password};
      await db.execute(sql`ALTER TABLE companies ADD CONSTRAINT deferred_workspace_guard CHECK(name <> 'Deferred workspace')`);
      const before = await db.$count(companies);
      assert.equal((await anonymous("/api/register",input)).status,500);
      const [pending] = await db.select().from(managedIdentities).where(eq(managedIdentities.email,input.email));
      assert.equal(pending.phase,"reserved");
      assert.equal(directory.get(pending.userId)?.enabled,false);
      assert.equal(await db.$count(user,eq(user.email,input.email)),0);
      assert.equal(await db.$count(companies),before);
      await db.execute(sql`ALTER TABLE companies DROP CONSTRAINT deferred_workspace_guard`);
      await db.execute(sql`ALTER TABLE managed_identities ADD CONSTRAINT identity_activation_commit
        CHECK(email <> 'retry@example.test' OR phase <> 'active') NOT VALID`);
      assert.equal((await anonymous("/api/register",input)).status,500);
      assert.equal(directory.get(pending.userId)?.enabled,true);
      assert.equal(await db.$count(session,eq(session.userId,pending.userId)),0);
      assert.equal((await login(input.email)).status,503);
      assert.equal((await anonymous("/api/register",{...input,password:password+"changed"})).status,409);
      await db.execute(sql`ALTER TABLE managed_identities DROP CONSTRAINT identity_activation_commit`);
      app = openApp(provider);
      const join = client();
      assert.equal((await join("/api/register",input)).status,200);
      assert.equal((await (await join("/api/me")).json()).user.id,pending.userId);
      assert.equal(writes.get(pending.userId),1);
      assert.equal(await db.$count(companies),before+1);
      assert.equal(await db.$count(memberships,eq(memberships.userId,pending.userId)),1);
      assert.equal((await join("/api/register",input)).status,409);
    });

    await context.test("independent invitation actor resolves to one native UID and an existing app role", async () => {
      const currentAdmin = client();
      assert.equal((await currentAdmin("/api/auth/sign-in/email",{email,password:"New password at assigned tenant 44"})).status,200);
      const invitee = "invited@example.test";
      assert.equal((await currentAdmin(`/api/companies/${company}/invitations`,{email:invitee,role:"viewer"})).status,200);
      const token = tokenOf();
      const dto = {name:"Invited reader",email:invitee,password,inviteToken:token};
      const reader = client();
      const result = await Promise.all([reader("/api/register",dto),client()("/api/register",dto)]);
      assert.deepEqual(result.map(response=>response.status).sort(),[200,400]);
      const visible = await (await reader("/api/me")).json();
      assert.equal(visible.companies[0].role,"viewer");
      assert.equal(directory.get(visible.user.id)?.enabled,true);
      assert.equal(await db.$count(memberships,and(eq(memberships.companyId,company),eq(memberships.userId,visible.user.id))),1);
      assert.equal((await reader("/api/auth/internal/wiki-session",{})).status,404);
    });
  } finally { await close(); }
});
