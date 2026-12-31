import { createHmac, randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import type { Database, Transaction } from "./database.ts";
import { fail } from "./http.ts";
import type { IdentityPlatform, NativeAccount } from "./identity-platform.ts";
import { account, managedIdentities, managedPasswordChanges, session, user, verification } from "./schema.ts";

type WikiUser = Pick<typeof user.$inferSelect, "id" | "email" | "emailVerified">;
type Binding = typeof managedIdentities.$inferSelect;
type Registration = { email: string; name: string; password: string; inviteToken?: string; companyName?: string };

export function createManagedIdentity(db: Database, provider: IdentityPlatform, secret: string) {
  function registrationScope(data: Omit<Registration, "password">) {
    return createHmac("sha256", secret)
      .update(JSON.stringify(["registration", data.email, data.name, data.companyName, data.inviteToken])).digest("hex");
  }
  async function matchesRegistration(binding: Binding, scope: string, password: string) {
    const [reservedScope, hash] = binding.registrationProof?.split("$") ?? [];
    return reservedScope === scope && !!hash && await verifyPassword({ hash, password });
  }
  async function native<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch { return fail(503, "Managed identity could not confirm the request. Try again."); }
  }
  function assigned(record: NativeAccount | null, binding: Binding, enabled: boolean) {
    if (!record || record.uid !== binding.userId || record.email !== binding.email || record.enabled !== enabled) {
      return fail(503, "The assigned managed identity could not be verified.");
    }
    return record;
  }
  function sameTenant(binding: Binding) {
    if (binding.tenant !== provider.tenant) fail(503, "This account is assigned to a different managed identity tenant.");
    return binding;
  }
  async function localBinding(tx: Database | Transaction, userId: string) {
    const [binding] = await tx.select().from(managedIdentities).where(eq(managedIdentities.userId, userId));
    return binding ? sameTenant(binding) : undefined;
  }
  async function lockedBinding(tx: Transaction, userId: string) {
    const [binding] = await tx.select().from(managedIdentities).where(eq(managedIdentities.userId, userId)).for("update");
    if (!binding) return fail(503, "Managed identity enrollment is incomplete.");
    return sameTenant(binding);
  }

  async function bindLegacy(actor: WikiUser): Promise<Binding> {
    await db.insert(managedIdentities).values({
      userId: actor.id, email: actor.email, tenant: provider.tenant, phase: "importing",
    }).onConflictDoNothing();
    return db.transaction(async tx => {
      const binding = await lockedBinding(tx, actor.id);
      if (binding.phase === "active") return binding;
      if (binding.phase !== "importing") return fail(503, "Finish the original registration before signing in.");
      const [credential] = await tx.select().from(account)
        .where(and(eq(account.userId, actor.id), eq(account.providerId, "credential"))).for("update");
      if (!credential?.password) return fail(503, "The original credential could not be migrated.");
      let record = await native(() => provider.find(actor.id));
      if (!record) {
        await native(() => provider.importPassword(actor.id, actor.email, credential.password!, actor.emailVerified));
        record = await native(() => provider.find(actor.id));
      }
      const imported = assigned(record, binding, true);
      await tx.update(account).set({ password: null, providerId: "identity-platform", accountId: actor.id }).where(eq(account.id, credential.id));
      const [linked] = await tx.update(managedIdentities).set({ phase: "active", credentialEpoch: imported.epoch })
        .where(eq(managedIdentities.userId, actor.id)).returning();
      return linked;
    });
  }

  async function register(data: Registration,
      authorize: (tx: Transaction) => Promise<{ verified: boolean }>, enroll: (tx: Transaction, userId: string) => Promise<void>) {
    const scope = registrationScope({ email: data.email, name: data.name, companyName: data.companyName, inviteToken: data.inviteToken });
    const userId = await db.transaction(async tx => {
      const [prior] = await tx.select().from(managedIdentities).where(eq(managedIdentities.email, data.email)).for("update");
      const [actor] = await tx.select({ id: user.id }).from(user).where(eq(user.email, data.email));
      if (prior) {
        const binding = sameTenant(prior);
        if (binding.phase === "active" || binding.phase === "importing") {
          await authorize(tx);
          return fail(409, "An account with this email already exists. Sign in instead.");
        }
        if (!await matchesRegistration(binding, scope, data.password)) return fail(409, "Resume the previous registration with the same details.");
        return binding.userId;
      }
      await authorize(tx);
      if (actor) return fail(409, "An account with this email already exists. Sign in instead.");
      const [inserted] = await tx.insert(managedIdentities).values({
        userId: randomUUID(), email: data.email, tenant: provider.tenant, phase: "reserved",
        registrationProof: `${scope}$${await hashPassword(data.password)}`,
      }).onConflictDoNothing().returning({ userId: managedIdentities.userId });
      if (inserted) return inserted.userId;
      const [reserved] = await tx.select().from(managedIdentities).where(eq(managedIdentities.email, data.email)).for("update");
      if (!reserved || !await matchesRegistration(sameTenant(reserved), scope, data.password)) {
        return fail(409, "Resume the previous registration with the same details.");
      }
      return reserved.userId;
    });
    await db.transaction(async tx => {
      const binding = await lockedBinding(tx, userId);
      if (binding.phase === "active") {
        await authorize(tx);
        return fail(409, "An account with this email already exists. Sign in instead.");
      }
      if (binding.phase === "enrolled") return;
      // Only an invitation to the workspace proves the address. The link to a page can be copied by everyone who shares it.
      const { verified } = await authorize(tx);
      let record = await native(() => provider.find(userId));
      if (!record) {
        await native(() => provider.prepare(userId, data.email, verified));
        record = await native(() => provider.find(userId));
      }
      assigned(record, binding, false);
      await enroll(tx, userId);
      await tx.insert(account).values({ id: randomUUID(), userId, accountId: userId, providerId: "identity-platform" });
      await tx.update(managedIdentities).set({ phase: "enrolled" }).where(eq(managedIdentities.userId, userId));
    });
    return db.transaction(async tx => {
      const binding = await lockedBinding(tx, userId);
      if (binding.phase === "active") {
        await authorize(tx);
        return fail(409, "An account with this email already exists. Sign in instead.");
      }
      const prepared = await native(() => provider.find(userId));
      if (!prepared?.enabled) {
        assigned(prepared, binding, false);
        await native(() => provider.setPassword(userId, data.password, true));
      }
      const ready = assigned(await native(() => provider.find(userId)), binding, true);
      if (!await native(() => provider.authenticate(userId, data.email, data.password))) {
        return fail(503, "Managed enrollment could not confirm the assigned credential. Try again.");
      }
      await tx.update(managedIdentities).set({ phase: "active", registrationProof: null, credentialEpoch: ready.epoch })
        .where(eq(managedIdentities.userId, userId));
      return { userId, epoch: ready.epoch };
    });
  }

  async function activeBinding(actor: WikiUser) {
    const binding = await localBinding(db, actor.id);
    if (!binding || binding.phase === "importing") return bindLegacy(actor);
    if (binding.phase !== "active") return fail(503, "Finish the original registration before signing in.");
    return binding;
  }

  async function replaceCredentialEpoch(tx: Transaction, uid: string, epoch: string) {
    await tx.delete(session).where(eq(session.userId, uid));
    await tx.delete(verification).where(and(eq(verification.value, uid), like(verification.identifier, "reset-password:%")));
    await tx.update(managedIdentities).set({ credentialEpoch: epoch }).where(eq(managedIdentities.userId, uid));
  }

  async function credentialEpoch(actor: WikiUser, requestRecovery: boolean, password?: string) {
    await activeBinding(actor);
    return db.transaction(async tx => {
      const binding = await lockedBinding(tx, actor.id);
      const [pending] = await tx.select().from(managedPasswordChanges).where(eq(managedPasswordChanges.userId, actor.id));
      if (pending) {
        if (requestRecovery) return { epoch: binding.credentialEpoch ?? "", changed: false, authenticated: false };
        if (password === undefined || pending.expiresAt > new Date()) return fail(401, "Finish your password reset before signing in.");
        if (!await native(() => provider.authenticate(actor.id, actor.email, password))) return fail(401, "Invalid email or password.");
      }
      const credential = assigned(await native(() => provider.find(actor.id)), binding, true);
      const changed = !!pending || credential.epoch !== binding.credentialEpoch;
      if (changed) await replaceCredentialEpoch(tx, actor.id, credential.epoch);
      if (pending) await tx.delete(managedPasswordChanges).where(eq(managedPasswordChanges.userId, actor.id));
      return { epoch: credential.epoch, changed, authenticated: !!pending };
    });
  }

  async function authorizeSession(actor: WikiUser, existingSession: boolean) {
    const current = await credentialEpoch(actor, false);
    if (existingSession && current.changed) return fail(401, "Please sign in to continue.");
    return current.epoch;
  }

  async function prepareRecovery(actor: WikiUser) {
    await credentialEpoch(actor, true);
  }

  async function signIn(actor: WikiUser, password: string) {
    const result = await credentialEpoch(actor, false, password);
    if (!result.authenticated && !await native(() => provider.authenticate(actor.id, actor.email, password))) {
      return fail(401, "Invalid email or password.");
    }
    return result.epoch;
  }

  async function checkSessionIssue(tx: Transaction, uid: string, epoch: string) {
    const binding = await lockedBinding(tx, uid);
    const [pending] = await tx.select().from(managedPasswordChanges).where(eq(managedPasswordChanges.userId, uid));
    if (pending || binding.phase !== "active" || binding.credentialEpoch !== epoch) {
      return fail(401, "Please sign in to continue.");
    }
  }

  async function reset(token: string, password: string) {
    const now = new Date();
    const identifier = `reset-password:${token}`;
    const [issued] = await db.select().from(verification).where(eq(verification.identifier, identifier));
    if (!issued || issued.expiresAt <= now) return fail(400, "Invalid or expired reset token.");
    const [actor] = await db.select().from(user).where(eq(user.id, issued.value));
    if (!actor) return fail(400, "Invalid or expired reset token.");
    await activeBinding(actor);
    const valid = await db.transaction(async tx => {
      const binding = await lockedBinding(tx, actor.id);
      const [existing] = await tx.select().from(verification).where(eq(verification.id, issued.id));
      if (!existing || existing.expiresAt <= new Date()) return fail(400, "Invalid or expired reset token.");
      const [pending] = await tx.select().from(managedPasswordChanges).where(eq(managedPasswordChanges.userId, actor.id));
      if (pending && pending.expiresAt > now) {
        if (pending.verificationId !== issued.id || !await verifyPassword({ hash: pending.credentialProof, password })) {
          return fail(409, "Resume the previous password change with the same link and password.");
        }
        return true;
      }
      if (!pending) {
        const credential = assigned(await native(() => provider.find(actor.id)), binding, true);
        if (credential.epoch !== binding.credentialEpoch) {
          await replaceCredentialEpoch(tx, actor.id, credential.epoch);
          return false;
        }
      }
      const intent = { userId: actor.id, verificationId: issued.id, expiresAt: issued.expiresAt, credentialProof: await hashPassword(password) };
      await tx.insert(managedPasswordChanges).values(intent)
        .onConflictDoUpdate({ target: managedPasswordChanges.userId, set: intent });
      return true;
    });
    if (!valid) return fail(400, "Invalid or expired reset token.");
    await db.transaction(async tx => {
      const binding = await lockedBinding(tx, actor.id);
      const [pending] = await tx.select().from(managedPasswordChanges).where(eq(managedPasswordChanges.userId, actor.id));
      if (!pending || pending.verificationId !== issued.id || !await verifyPassword({ hash: pending.credentialProof, password }) || pending.expiresAt <= new Date()) {
        return fail(400, "Invalid or expired reset token.");
      }
      if (!await native(() => provider.authenticate(actor.id, actor.email, password))) {
        await native(() => provider.setPassword(actor.id, password));
        if (!await native(() => provider.authenticate(actor.id, actor.email, password))) {
          return fail(503, "Managed identity could not verify the new password. Try again.");
        }
      }
      const current = assigned(await native(() => provider.find(actor.id)), binding, true);
      await replaceCredentialEpoch(tx, actor.id, current.epoch);
      await tx.delete(managedPasswordChanges).where(eq(managedPasswordChanges.userId, actor.id));
    });
  }
  // Someone signed in replaces their own password. Every session ends; the caller gets a new one.
  async function change(actor: WikiUser, current: string, next: string) {
    await activeBinding(actor);
    return db.transaction(async tx => {
      const binding = await lockedBinding(tx, actor.id);
      if (!await native(() => provider.authenticate(actor.id, actor.email, current))) return fail(400, "This is not your current password.");
      await native(() => provider.setPassword(actor.id, next));
      const changed = assigned(await native(() => provider.find(actor.id)), binding, true);
      await replaceCredentialEpoch(tx, actor.id, changed.epoch);
      await tx.delete(managedPasswordChanges).where(eq(managedPasswordChanges.userId, actor.id));
      return changed.epoch;
    });
  }
  return { register, signIn, authorizeSession, checkSessionIssue, prepareRecovery, reset, change };
}
