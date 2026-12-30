import { betterAuth, APIError } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { and, eq } from "drizzle-orm";
import * as schema from "./schema.ts";
import { inWorkspace } from "./permissions.ts";
import type { Database, Transaction } from "./database.ts";
import type { MailProvider } from "./mail.ts";

export function createAuth(db: Database | Transaction, options: { origin: string; secret: string; mail: MailProvider; production: boolean }, managedUserId?: string) {
  return betterAuth({
    appName: "Gather", baseURL: options.origin, secret: options.secret, trustedOrigins: [options.origin],
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: false }),
    emailAndPassword: {
      enabled: true, autoSignIn: false, minPasswordLength: 12, maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: 1800, revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, token }) {
        await options.mail.send({ to: user.email, kind: "password-reset", url: `${options.origin}/reset-password#token=${encodeURIComponent(token)}` });
      },
    },
    session: { expiresIn: 60 * 60 * 24 * 14, updateAge: 60 * 60 * 24, cookieCache: { enabled: false } },
    advanced: { useSecureCookies: options.production, defaultCookieAttributes: { httpOnly: true, sameSite: "lax" } },
    rateLimit: { enabled: false },
    plugins: [{
      id: "wiki-managed-session",
      endpoints: {
        issueWikiSession: createAuthEndpoint("/internal/wiki-session", {
          method: "POST", metadata: { scope: "server" },
        }, async context => {
          if (!managedUserId) throw new APIError("UNAUTHORIZED");
          const actor = await context.context.internalAdapter.findUserById(managedUserId);
          if (!actor) throw new APIError("UNAUTHORIZED");
          const session = await context.context.internalAdapter.createSession(actor.id);
          if (!session) throw new APIError("UNAUTHORIZED");
          await setSessionCookie(context, { session, user: actor });
          return context.json({ user: { id: actor.id, name: actor.name, email: actor.email, emailVerified: actor.emailVerified } });
        }),
      },
    }],
    databaseHooks: {
      session: { create: { async before(value) {
        const [membership] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.userId, value.userId), inWorkspace)).limit(1);
        if (!membership) throw new APIError("FORBIDDEN", { message: "Your workspace access has been deactivated. Contact an administrator." });
        return { data: value };
      } } },
    },
  });
}
