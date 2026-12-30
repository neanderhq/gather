import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp } from "./app.ts";
import { openConfiguredDatabase } from "./database.ts";
import { createMailProvider } from "./mail.ts";
import { createManagedEmailApi } from "./managed-email-api.ts";
import { createManagedMail, processManagedEmail } from "./managed-email.ts";
import { sweepReviewDueReminders } from "./notifications.ts";
import { isRawUpload, requestLimit } from "./pages.ts";
import { createIdentityPlatform } from "./identity-platform.ts";
import { authorizedReviewCallback, processReviewBatch, registerReviewSchedule, reviewCallbackPath, reviewCallbackToken } from "./managed-review.ts";

const maxDiscarded = 100 * 1024 * 1024;
type Store = Awaited<ReturnType<typeof openConfiguredDatabase>>;
const runtimeGlobal = globalThis as typeof globalThis & { wikiDatabase?: Promise<Store> };

export function startReviewReminderWorker(sweep: () => Promise<unknown>, intervalMs: number, schedule = setInterval, cancel = clearInterval) {
  let running: Promise<void> | undefined;
  let stopped = false;
  const run = () => {
    if (stopped) return Promise.resolve();
    if (running) return running;
    running = Promise.resolve().then(sweep).then(() => undefined).catch(error => {
      console.error("Review reminder sweep failed.", error);
    }).finally(() => { running = undefined; });
    return running;
  };
  void run();
  const timer = schedule(() => { void run(); }, intervalMs);
  timer.unref?.();
  return async () => {
    if (!stopped) {
      stopped = true;
      cancel(timer);
    }
    await running;
  };
}

export async function createRuntime() {
  const production = process.env.NODE_ENV === "production";
  const origin = process.env.APP_URL || "http://127.0.0.1:5173";
  let secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    if (production) throw new Error("Production requires BETTER_AUTH_SECRET.");
    await mkdir(".data", { recursive: true });
    try { secret = await readFile(".data/auth-secret", "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      secret = randomBytes(48).toString("hex");
      try { await writeFile(".data/auth-secret", secret, { mode: 0o600, flag: "wx" }); }
      catch (writeError) {
        if ((writeError as NodeJS.ErrnoException).code !== "EEXIST") throw writeError;
        secret = await readFile(".data/auth-secret", "utf8");
      }
    }
  }
  const identityPlatform = production || process.env.NEANDER_AUTH_TENANT_ID ? createIdentityPlatform() : undefined;
  runtimeGlobal.wikiDatabase ??= openConfiguredDatabase();
  const databasePromise = runtimeGlobal.wikiDatabase;
  let store: Store;
  try { store = await databasePromise; }
  catch (error) {
    if (runtimeGlobal.wikiDatabase === databasePromise) delete runtimeGlobal.wikiDatabase;
    throw error;
  }
  const endpoint = process.env.NEANDER_EMAIL_API_URL;
  const region = process.env.AWS_REGION;
  const mailProvider = endpoint && region
    ? createManagedMail(createManagedEmailApi(endpoint, region), secret)
    : createMailProvider(process.env.NODE_ENV ?? "development");
  const app = createApp({ db: store.db, origin, secret, mailProvider, identityPlatform });
  const callbackToken = production ? reviewCallbackToken(secret, origin) : null;
  if (callbackToken) {
    try { await registerReviewSchedule(callbackToken); }
    catch (error) {
      await store.close();
      if (runtimeGlobal.wikiDatabase === databasePromise) delete runtimeGlobal.wikiDatabase;
      throw error;
    }
  }
  const stopReminderWorker = callbackToken
    ? startInitialReviewBatch()
    : startReviewReminderWorker(async () => {
      await sweepReviewDueReminders(store.db, mailProvider, origin);
      if (mailProvider.managed) await processManagedEmail(store.db, mailProvider.managed);
    }, 60_000);
  function startInitialReviewBatch() {
    const initial = processReviewBatch(store.db, mailProvider, origin)
      .then(() => undefined)
      .catch(() => { console.error("Could not run the initial review batch."); });
    return () => initial;
  }
  let stopPromise: Promise<void> | undefined;
  let closePromise: Promise<void> | undefined;
  const stop = () => {
    stopPromise ??= stopReminderWorker();
    return stopPromise;
  };
  return {
    db: store.db,
    async healthy() { await store.db.execute(sql`SELECT 1`); },
    stop,
    close() {
      closePromise ??= (async () => {
        await stop();
        await store.close();
        if (runtimeGlobal.wikiDatabase === databasePromise) delete runtimeGlobal.wikiDatabase;
      })();
      return closePromise;
    },
    async middleware(incoming: IncomingMessage, outgoing: ServerResponse) {
      try {
        const chunks: Buffer[] = [];
        let bytes = 0;
        const { pathname } = new URL(incoming.url || "/", origin);
        if (pathname === reviewCallbackPath && callbackToken) {
          if (!authorizedReviewCallback(callbackToken, incoming.headers.authorization)) {
            outgoing.writeHead(401).end();
          } else if (incoming.method !== "POST") {
            outgoing.writeHead(405, { allow: "POST" }).end();
          } else {
            const result = await processReviewBatch(store.db, mailProvider, origin);
            outgoing.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(result));
          }
          return;
        }
        const limit = requestLimit(incoming.method || "GET", pathname);
        for await (const chunk of incoming) {
          bytes += chunk.length;
          if (bytes > limit + maxDiscarded) { incoming.destroy(); return; }
          // Read the rest without keeping it: a browser only shows our answer once it has finished sending.
          if (bytes <= limit) chunks.push(Buffer.from(chunk)); else chunks.length = 0;
        }
        if (bytes > limit) {
          const message = isRawUpload(incoming.method || "GET", pathname) ? "Files can be up to 10 MB." : "Request is too large.";
          outgoing.writeHead(413, { "Content-Type": "application/json" }).end(JSON.stringify({ message })); return;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) value.forEach(item => headers.append(name, item));
          else if (value !== undefined) headers.set(name, value);
        }
        const request = new Request(new URL(incoming.url || "/", origin), {
          method: incoming.method, headers,
          body: incoming.method !== "GET" && incoming.method !== "HEAD" ? Buffer.concat(chunks) : undefined,
        });
        const response = await app.handle(request, incoming.socket.remoteAddress || "local");
        outgoing.statusCode = response.status;
        for (const [name, value] of response.headers) if (name !== "set-cookie") outgoing.setHeader(name, value);
        const cookies = response.headers.getSetCookie();
        if (cookies.length) outgoing.setHeader("Set-Cookie", cookies);
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      } catch {
        outgoing.writeHead(500, { "Content-Type": "application/json" });
        outgoing.end(JSON.stringify({ message: "The server could not complete this request." }));
      }
    },
  };
}
