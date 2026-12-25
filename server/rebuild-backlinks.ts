import { openConfiguredDatabase } from "./database.ts";
import { rebuildLinks } from "./links.ts";

const url = URL.parse(process.env.APP_URL ?? "");
if (!url || !["http:", "https:"].includes(url.protocol) || url.href !== `${url.origin}/`) {
  throw new Error("Set APP_URL to the application's public HTTP(S) origin before rebuilding backlinks.");
}
if (process.env.DATABASE_URL && process.env.NODE_ENV !== "production") {
  throw new Error("Set NODE_ENV=production to rebuild backlinks against an already migrated PostgreSQL database.");
}

const store = await openConfiguredDatabase();
try {
  await rebuildLinks(store.db, url.origin);
  console.info("Rebuilt backlinks from saved page content.");
} finally {
  await store.close();
}
