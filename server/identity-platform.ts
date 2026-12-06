import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth, type UserRecord } from "firebase-admin/auth";

export interface NativeAccount {
  uid: string;
  email: string;
  enabled: boolean;
  epoch: string;
}

export interface IdentityPlatform {
  tenant: string;
  find(uid: string): Promise<NativeAccount | null>;
  prepare(uid: string, email: string, verified: boolean): Promise<void>;
  importPassword(uid: string, email: string, localHash: string, emailVerified: boolean): Promise<void>;
  setPassword(uid: string, password: string, activate?: boolean): Promise<void>;
  authenticate(uid: string, email: string, password: string): Promise<boolean>;
}

const normalizedPassword = (password: string) => password.normalize("NFKC");

function nativeAccount(record: UserRecord): NativeAccount {
  if (!record.email) throw new Error("Assigned native account has no email.");
  return { uid: record.uid, email: record.email, enabled: !record.disabled, epoch: record.tokensValidAfterTime ?? "" };
}

export function createIdentityPlatform(settings = process.env): IdentityPlatform {
  const project = settings.NEANDER_AUTH_PROJECT_ID;
  const tenant = settings.NEANDER_AUTH_TENANT_ID;
  const key = settings.NEANDER_AUTH_API_KEY;
  if (!project || !tenant || !key || !settings.NEANDER_AUTH_PROVIDERS?.split(",").includes("password")) {
    throw new Error("The managed email/password identity binding is incomplete.");
  }
  const name = `wiki-identity:${project}:${tenant}`;
  const firebase = getApps().find(app => app.name === name) ?? initializeApp({ projectId: project }, name);
  const auth = getAuth(firebase).tenantManager().authForTenant(tenant);
  async function find(uid: string): Promise<NativeAccount | null> {
    try { return nativeAccount(await auth.getUser(uid)); }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "auth/user-not-found") return null;
      throw error;
    }
  }
  return {
    tenant,
    find,
    async prepare(uid, email, emailVerified) {
      await auth.createUser({ uid, email, emailVerified, disabled: true });
    },
    async importPassword(uid, email, localHash, emailVerified) {
      const [salt, digest] = localHash.split(":");
      if (!/^[a-f0-9]{32}$/.test(salt ?? "") || !/^[a-f0-9]{128}$/.test(digest ?? "")) {
        throw new Error("Legacy credential format is unavailable for managed import.");
      }
      const imported = await auth.importUsers([{
        uid, email, emailVerified, passwordHash: Buffer.from(digest, "hex"), passwordSalt: Buffer.from(salt, "utf8"),
      }], { hash: { algorithm: "STANDARD_SCRYPT", memoryCost: 16384, blockSize: 16, parallelization: 1, derivedKeyLength: 64 } });
      if (imported.successCount !== 1) throw new Error("Could not verify managed credential import.");
    },
    async setPassword(uid, password, activate = false) {
      await auth.updateUser(uid, { password: normalizedPassword(password), ...(activate ? { disabled: false } : {}) });
    },
    async authenticate(uid, email, password) {
      const endpoint = new URL("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword");
      endpoint.searchParams.set("key", key);
      const response = await fetch(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: tenant, email, password: normalizedPassword(password), returnSecureToken: true }),
      });
      const result = await response.json() as { idToken?: string; error?: { message?: string } };
      if (!response.ok) {
        if (response.status === 400 && ["INVALID_LOGIN_CREDENTIALS", "INVALID_PASSWORD", "EMAIL_NOT_FOUND", "USER_DISABLED"].includes(result.error?.message ?? "")) return false;
        throw new Error("Managed password verification failed.");
      }
      if (!result.idToken) throw new Error("Managed password verification returned no identity.");
      const proof = await auth.verifyIdToken(result.idToken);
      if (proof.uid !== uid || proof.firebase.tenant !== tenant) throw new Error("Managed password proof belongs to a different account.");
      return true;
    },
  };
}
