// Disposable protocol fixture used only by the built-image and walkthrough tests.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { scryptSync } from "node:crypto";

export async function startIdentityFixture() {
  const project = "wiki-auth-fixture", tenant = "wiki-tenant-fixture", accessKey = "local-protocol-fixture-key";
  const records = new Map();
  let sequence = Math.floor(Date.now() / 1_000) - 3_600;
  let wrongTenantEmail;
  const base = `/identitytoolkit.googleapis.com/v1/projects/${project}/tenants/${tenant}`;
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const send = (response, body, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  const error = (response, message) => send(response, { error: { message } }, 400);
  const publicly = item => ({ localId: item.localId, email: item.email, emailVerified: item.emailVerified, disabled: item.disabled, validSince: String(item.validSince) });
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.method, "POST");
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks));
      const url = new URL(request.url, "http://127.0.0.1");
      if (url.pathname === "/v1/accounts:signInWithPassword") {
        assert.equal(url.searchParams.get("key"), accessKey);
        assert.equal(data.tenantId, tenant);
        const record = [...records.values()].find(item => item.email === data.email);
        if (!record || record.disabled) return error(response, "INVALID_LOGIN_CREDENTIALS");
        const verified = record.password !== undefined ? record.password === data.password
          : scryptSync(data.password, Buffer.from(record.salt, "base64"), 64,
              { N: 16384, r: 16, p: 1, maxmem: 128 * 16384 * 16 * 2 }).equals(Buffer.from(record.passwordHash, "base64"));
        if (!verified) return error(response, "INVALID_LOGIN_CREDENTIALS");
        const now = Math.floor(Date.now() / 1_000);
        const tokenTenant = wrongTenantEmail === record.email ? "different-fixture-tenant" : tenant;
        if (tokenTenant !== tenant) wrongTenantEmail = undefined;
        const claims = { sub: record.localId, aud: project, iss: `https://securetoken.google.com/${project}`,
          iat: now, exp: now+3600, auth_time: now, firebase: { tenant: tokenTenant, sign_in_provider: "password" }, email: record.email };
        return send(response, { idToken: `${encode({ alg: "none", typ: "JWT" })}.${encode(claims)}.` });
      }
      assert.ok(url.pathname.startsWith(base));
      assert.ok(request.headers.authorization, "Firebase Admin must supply its emulator token");
      const action = url.pathname.slice(base.length);
      if (action === "/accounts:batchCreate") {
        assert.equal(data.hashAlgorithm, "STANDARD_SCRYPT");
        assert.deepEqual([data.cpuMemCost, data.blockSize, data.parallelization, data.dkLen], [16384,16,1,64]);
        assert.equal(data.users.length, 1);
        const item = data.users[0];
        assert.ok(!records.has(item.localId));
        records.set(item.localId, { ...item, disabled: false, validSince: ++sequence, writes: 0 });
        return send(response, {});
      }
      if (action === "/accounts:signUp" || action === "/accounts") {
        assert.equal(data.disabled, true);
        assert.ok(!data.password && !records.has(data.localId));
        records.set(data.localId, { ...data, validSince: ++sequence, writes: 0 });
        return send(response, { localId: data.localId });
      }
      if (action === "/accounts:lookup") {
        return send(response, { users: data.localId.filter(uid => records.has(uid)).map(uid => publicly(records.get(uid))) });
      }
      if (action === "/accounts:update") {
        const record = records.get(data.localId);
        assert.ok(record && typeof data.password === "string");
        record.password = data.password;
        record.disabled = data.disableUser ?? data.disabled ?? record.disabled;
        record.validSince = ++sequence;
        record.writes++;
        return send(response, { localId: data.localId });
      }
      return error(response, "FIXTURE_ACTION_REJECTED");
    } catch {
      console.error("Identity protocol fixture rejected an unexpected operation.");
      return error(response, "FIXTURE_REQUEST_REJECTED");
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const env = [
    `NEANDER_AUTH_PROJECT_ID=${project}`, `NEANDER_AUTH_TENANT_ID=${tenant}`, `NEANDER_AUTH_API_KEY=${accessKey}`,
    `NEANDER_AUTH_DOMAIN=${project}.example.test`, "NEANDER_AUTH_PROVIDERS=password",
  ];
  return { server, env, count: uid => records.get(uid)?.writes ?? 0,
    rejectNextWrongTenant: email => { wrongTenantEmail = email; },
    matchesImported: (uid, stored) => {
      const [salt, hash] = stored.split(":");
      const entry = records.get(uid);
      return !!entry && Buffer.from(entry.salt, "base64").toString("utf8") === salt &&
        Buffer.from(entry.passwordHash, "base64").toString("hex") === hash;
    } };
}
