import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { and, asc, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../server/database.ts";
import { canRestore, effectiveRole, spaceRole, visibleRoles } from "../server/permissions.ts";
import * as schema from "../server/schema.ts";

// Every team space becomes a main page. Who can open what must be the same before and after, for every person and every page.
const directory = new URL("../server/migrations/", import.meta.url), last = "0016_spaces_to_pages.sql";
const conversion = await readFile(new URL(last, directory), "utf8");
async function open(context: { after: (done: () => Promise<void>) => void }) {
  const client = new PGlite("memory://");
  await client.waitReady;
  for (const name of (await readdir(directory)).filter(entry => /^\d{4}_.+\.sql$/.test(entry)).sort()) {
    if (name === last) await client.exec("ALTER TABLE spaces ADD COLUMN page_id uuid;"); else await client.exec(`BEGIN; ${await readFile(new URL(name, directory), "utf8")} COMMIT;`);
  }
  context.after(async () => { await client.close(); });
  return { db: drizzle(client, { schema }) as unknown as Database, convert: () => client.exec(`BEGIN; ${conversion} COMMIT;`) };
}
type World = { companyId: string; people: string[]; groups: string[] };
async function company(db: Database, name: string): Promise<World> {
  const companyId = randomUUID();
  await db.insert(schema.companies).values({ companyId, name });
  // An administrator, a second one, two editors, two viewers, someone in a group only and people who left with their grants still listed.
  const kinds = [["admin", "active"], ["admin", "active"], ["editor", "active"], ["editor", "active"], ["viewer", "active"], ["viewer", "active"], ["editor", "active"], ["editor", "deactivated"], ["admin", "deactivated"]] as const;
  const people = kinds.map(() => randomUUID()), groups = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, id] of people.entries()) {
    await db.insert(schema.user).values({ id, name: `Person ${index}`, email: `${id}@example.test` });
    await db.insert(schema.memberships).values({ companyId, userId: id, role: kinds[index][0], status: kinds[index][1] });
  }
  for (const [index, id] of groups.entries()) await db.insert(schema.groups).values({ id, companyId, name: `Group ${index}` });
  // The third group is empty.
  for (const [group, person] of [[0, 2], [0, 4], [1, 3], [1, 6], [1, 5]]) await db.insert(schema.groupMembers).values({ companyId, groupId: groups[group], userId: people[person] });
  return { companyId, people, groups };
}
type NewPage = { spaceId?: string | null; parentId?: string | null; owner?: string; title?: string; position?: number; inherits?: boolean; archivedRoot?: string | "self" };
async function page(db: Database, world: World, value: NewPage) {
  const id = randomUUID(), title = value.title ?? "Page", owner = value.owner ?? world.people[0];
  await db.insert(schema.pages).values({ id, companyId: world.companyId, spaceId: value.spaceId ?? null, parentId: value.parentId ?? null, ownerId: owner, title, slug: id, position: value.position ?? 0,
    inherits: value.inherits ?? true, content: [{ id: "a", type: "paragraph", props: {}, content: [{ type: "text", text: title, styles: {} }], children: [] }], searchText: title,
    ...value.archivedRoot ? { archivedAt: new Date("2026-12-01"), archivedRootId: value.archivedRoot === "self" ? id : value.archivedRoot } : {} });
  await db.insert(schema.pageRevisions).values({ companyId: world.companyId, pageId: id, revision: 1, content: [], authorId: owner });
  return id;
}
async function space(db: Database, world: World, name: string, archived = false, by = world.people[0]) {
  const id = randomUUID();
  await db.insert(schema.spaces).values({ id, companyId: world.companyId, name, createdBy: by, archivedAt: archived ? new Date("2026-11-01") : null });
  return id;
}
const grant = (db: Database, world: World, target: { pageId?: string; spaceId?: string }, principalType: "user" | "group", principalId: string, role: "editor" | "commenter" | "viewer") =>
  db.insert(schema.pageGrants).values({ id: randomUUID(), companyId: world.companyId, ...target, principalType, principalId, role }).onConflictDoNothing();
/** Role of every person on every page that was there before, and whether they may bring it back from the archive. */
async function access(db: Database, worlds: World[], ids: string[]) {
  const people = worlds.flatMap(world => world.people), rows: Record<string, unknown> = {};
  for (const { companyId } of worlds) for (const person of people) {
    const visible = await visibleRoles(db, companyId, person);
    for (const id of ids) rows[`${companyId} ${person} ${id}`] = [await effectiveRole(db, companyId, person, id), visible.get(id) ?? null, await canRestore(db, companyId, person, id)];
  }
  return rows;
}
const pageRows = (db: Database) => db.select().from(schema.pages).orderBy(asc(schema.pages.id));

test("spaces become main pages: nobody gains or loses access in any combination", async context => {
  const store = await open(context), { db } = store;
  // Always the same choices, so a failure can be repeated.
  let seed = 20261230;
  const random = (below: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % below; };
  const roles = ["editor", "commenter", "viewer"] as const, worlds = [await company(db, "One"), await company(db, "Two")], ids: string[] = [];
  const before = new Map<string, Map<string, unknown>>();
  for (const world of worlds) {
    const spaces: (string | null)[] = [null], archived = new Set<string>();
    for (let index = 0; index < 10; index++) {
      const put = index % 5 === 4, id = await space(db, world, `Space ${index}`, put, world.people[index % 4]);
      spaces.push(id); if (put) archived.add(id);
      // Open to all, one person, one group, a mix, only people who left, an empty group.
      const lists = [[], [["user", 2]], [["group", 0]], [["user", 3], ["group", 1], ["user", 4]], [["user", 7]], [["group", 2]], [["user", 5], ["group", 0], ["user", 0]]][index % 7] as ["user" | "group", number][];
      for (const [type, which] of lists) await grant(db, world, { spaceId: id }, type, type === "user" ? world.people[which] : world.groups[which], roles[random(3)]);
    }
    for (const spaceId of spaces) {
      const made: string[] = [], rootOf = new Map<string, string>();
      for (let index = 0; index < 5; index++) {
        const parentId = made.length && random(3) ? made[random(made.length)] : null, above = parentId && rootOf.get(parentId);
        const own = !random(4), put = above || (spaceId && archived.has(spaceId) || !random(6) ? "self" : undefined);
        const id = await page(db, world, { spaceId, parentId, owner: world.people[random(9)], title: `Page ${index}`, position: random(5), inherits: !own, archivedRoot: put || undefined });
        if (put) rootOf.set(id, put === "self" ? id : put);
        made.push(id); ids.push(id);
        if (own) for (let count = random(4); count > 0; count--) { const type = random(2) ? "user" as const : "group" as const; await grant(db, world, { pageId: id }, type, type === "user" ? world.people[random(9)] : world.groups[random(3)], roles[random(3)]); }
      }
    }
    for (const spaceId of spaces.slice(1)) before.set(spaceId!, new Map(await Promise.all(world.people.map(async person => [person, archived.has(spaceId!) ? null : await spaceRole(db, world.companyId, person, spaceId)] as const))));
  }
  const was = await access(db, worlds, ids), old = await pageRows(db), oldGrants = await db.select().from(schema.pageGrants);
  await store.convert();
  const now = await access(db, worlds, ids);
  assert.equal(Object.keys(was).length, worlds.length * 18 * ids.length);
  assert.deepEqual(now, was);
  // The new page is seen by exactly the people who could open the space, with the same role.
  for (const row of await db.select().from(schema.spaces)) for (const [person, role] of before.get(row.id)!) assert.equal(await effectiveRole(db, row.companyId, person, row.pageId!), role);
  // Nothing about the pages themselves changed, except that the top pages of a space have a parent.
  const pagesNow = new Map((await pageRows(db)).map(row => [row.id, row])), spacePages = new Map((await db.select().from(schema.spaces)).map(row => [row.id, row.pageId]));
  for (const row of old) assert.deepEqual(pagesNow.get(row.id), { ...row, parentId: row.parentId ?? (row.spaceId ? spacePages.get(row.spaceId) : null) });
  const grantsNow = new Map((await db.select().from(schema.pageGrants)).map(row => [row.id, row]));
  for (const row of oldGrants) assert.deepEqual(grantsNow.get(row.id), row);
  // Again changes nothing.
  const once = [await pageRows(db), await db.select().from(schema.spaces), await db.select().from(schema.pageGrants), await db.select().from(schema.pageRevisions), await db.select().from(schema.pageActivity)];
  await store.convert();
  assert.deepEqual([await pageRows(db), await db.select().from(schema.spaces), await db.select().from(schema.pageGrants), await db.select().from(schema.pageRevisions), await db.select().from(schema.pageActivity)], once);
});

test("spaces become main pages: names, order, empty and archived spaces", async context => {
  const store = await open(context), { db } = store, world = await company(db, "Names"), { companyId, people } = world;
  const first = await page(db, world, { title: "Handbook", position: 4 });
  const handbook = await space(db, world, "Handbook"), signs = await space(db, world, "人事 & 法務"), empty = await space(db, world, "Empty"), away = await space(db, world, "Put away", true), used = await space(db, world, "Still used", true);
  await grant(db, world, { spaceId: empty }, "user", people[2], "commenter");
  const many = [];
  for (let index = 0; index < 300; index++) many.push(await page(db, world, { spaceId: handbook, title: `Page ${index}`, position: index }));
  const inside = await page(db, world, { spaceId: handbook, parentId: many[0] }), old = await page(db, world, { spaceId: away, archivedRoot: "self" });
  await page(db, world, { spaceId: used });
  await store.convert();
  const spaces = new Map((await db.select().from(schema.spaces)).map(row => [row.id, row])), pages = new Map((await pageRows(db)).map(row => [row.id, row]));
  const main = (id: string) => pages.get(spaces.get(id)!.pageId!)!;
  assert.equal(main(handbook).title, "Handbook"); assert.notEqual(main(handbook).slug, pages.get(first)!.slug); assert.match(main(handbook).slug, /^handbook-[0-9a-f]{12}$/);
  assert.equal(main(signs).title, "人事 & 法務"); assert.match(main(signs).slug, /^untitled-/);
  assert.ok(main(handbook).position > 4, "main pages stand after the pages that were at the top already");
  const below = await db.select({ id: schema.pages.id }).from(schema.pages).where(and(eq(schema.pages.companyId, companyId), eq(schema.pages.parentId, main(handbook).id))).orderBy(asc(schema.pages.position));
  assert.deepEqual(below.map(row => row.id), many); assert.equal(pages.get(inside)!.parentId, many[0]);
  // An empty space keeps its name and its people as an empty page.
  assert.equal(main(empty).inherits, false); assert.equal(await effectiveRole(db, companyId, people[2], main(empty).id), "commenter"); assert.equal(await effectiveRole(db, companyId, people[3], main(empty).id), null);
  // An archived space waits in the archive; its pages do as well, each on its own as before.
  assert.equal(main(away).archivedRootId, main(away).id); assert.equal(pages.get(old)!.archivedRootId, old); assert.equal(await canRestore(db, companyId, people[2], main(away).id), true);
  assert.equal(main(used).archivedAt, null, "a space with pages in use is not put away with them");
  assert.equal((await db.select().from(schema.spaces).where(isNull(schema.spaces.archivedAt))).length, 0, "an older version adds nothing to a former space");
});
