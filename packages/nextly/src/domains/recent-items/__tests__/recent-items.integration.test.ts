/**
 * A person's recent items against a real database, as people with different
 * rights.
 *
 * What only a database can settle: that opening three entries twice each
 * keeps three records, the last opened first, however close together the
 * opens arrive; that a 21st item trims the oldest; that one person's records
 * are theirs alone; that an item its person may no longer read is left out,
 * title and all, kept, and shown again when access returns; that recording
 * needs read access; that deleting an entry, several entries, a collection or
 * a Single takes every person's records of it and no others, also inside a
 * transaction the caller holds on a pool of one connection; that deleting a
 * person takes their records; and that before `nextly migrate` creates the
 * table, a person has none, an open records nothing, and a delete still
 * succeeds (on PostgreSQL, a statement against a missing table would abort
 * the delete's whole transaction).
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import {
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../../config";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { RECENT_ITEMS_TABLE } from "../../../schemas/recent-items/table-name";
import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import { UserMutationService } from "../../users/services/user-mutation-service";
import { MAX_RECENT_PER_PERSON } from "../recent-items";
import { recentItemsService } from "../recent-items-service";

// Prefixed for this file: on PostgreSQL and MySQL the tables outlive a run.
const NOTES = "ri_notes";
const OTHER = "ri_other";
const SITE = "ri_site";

/** People the notes' own read rule refuses, changed by a test. */
const refused = new Set<string>();

let current: TestNextly | undefined;

afterEach(async () => {
  refused.clear();
  await current?.destroy();
  current = undefined;
  delete process.env.DB_POOL_MAX;
});

const silentLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * `work`, or a rejection once `ms` pass: on a pool of one, a read that waits
 * for a second connection never settles, and the test fails rather than hangs.
 */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`did not settle within ${ms} ms`)),
      ms
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const as = (id: string): ReadCaller => ({ user: { id } }) as ReadCaller;

describe.each(getConfiguredTestDialects())(
  "a person's recent items (%s)",
  (dialect: TestDialect) => {
    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: NOTES,
            fields: [text({ name: "title" })],
            admin: { useAsTitle: "title" },
            // A rule only narrows a grant: who holds read-ri_notes still may
            // not read while their id is refused here.
            access: {
              read: ({ user }: { user?: { id?: string } | null }) =>
                !refused.has(user?.id ?? ""),
            },
          }),
          defineCollection({
            slug: OTHER,
            fields: [text({ name: "title" })],
            admin: { useAsTitle: "title" },
          }),
        ],
        singles: [
          defineSingle({
            slug: SITE,
            label: { singular: "Site settings" },
            fields: [],
          }),
        ],
      });
      return current;
    }

    async function note(
      t: TestNextly,
      title: string,
      collection = NOTES
    ): Promise<string> {
      const created = await t.nextly.create({ collection, data: { title } });
      return String(created.item.id);
    }

    /** Every stored record, as `userId:slug/entry`, whoever holds it. */
    async function stored(t: TestNextly): Promise<string[]> {
      const rows = await t.adapter.select<{
        userId: string;
        targetSlug: string;
        entryId: string;
      }>(RECENT_ITEMS_TABLE);
      return rows
        .map(row => `${row.userId}:${row.targetSlug}/${row.entryId}`)
        .sort();
    }

    const entry = (entryId: string, targetSlug = NOTES) => ({
      targetType: "entry" as const,
      targetSlug,
      entryId,
    });
    const site = { targetType: "single" as const, targetSlug: SITE };
    const titles = async (caller: ReadCaller, limit = MAX_RECENT_PER_PERSON) =>
      (await recentItemsService().list(caller, limit)).map(item => item.title);

    it("keeps three records of three entries opened twice each, the last opened first, by title", async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ri-ana"));
      const first = await note(t, "First");
      const second = await note(t, "Second");
      const third = await note(t, "Third");
      const recent = recentItemsService();

      // Opened back to back, as fast as the database takes them: the order
      // must not depend on the clock telling two opens apart.
      for (const id of [first, second, third, first, second, third]) {
        await recent.record(ana, entry(id));
      }
      expect(await titles(ana)).toEqual(["Third", "Second", "First"]);
      expect(await stored(t)).toHaveLength(3);

      // Opening one again moves it to the top, still once.
      await recent.record(ana, entry(first));
      expect(await titles(ana)).toEqual(["First", "Third", "Second"]);
      // A Single is recorded too, named by its label.
      await recent.record(ana, site);
      expect(await titles(ana, 2)).toEqual(["Site settings", "First"]);
      expect(await stored(t)).toHaveLength(4);
    });

    it(`keeps a person's last ${MAX_RECENT_PER_PERSON}, trimming the oldest`, async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ri-ana"));
      const ids: string[] = [];
      for (let i = 0; i <= MAX_RECENT_PER_PERSON; i++) {
        ids.push(await note(t, `Note ${i}`));
      }
      const recent = recentItemsService();
      for (const id of ids) await recent.record(ana, entry(id));

      expect(await stored(t)).toHaveLength(MAX_RECENT_PER_PERSON);
      // The first one opened is the one that went.
      expect(await stored(t)).not.toContain(`ri-ana:${NOTES}/${ids[0]}`);
      const shown = await titles(ana);
      expect(shown).toHaveLength(MAX_RECENT_PER_PERSON);
      expect(shown[0]).toBe(`Note ${MAX_RECENT_PER_PERSON}`);
      expect(shown.at(-1)).toBe("Note 1");
    });

    it("keeps each person's records their own", async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ri-ana"));
      const ben = as(await userWhoMay(t, "ri-ben", "read", [NOTES]));
      const first = await note(t, "First");
      const second = await note(t, "Second");
      const recent = recentItemsService();

      await recent.record(ana, entry(first));
      await recent.record(ana, entry(second));
      expect(await titles(ben)).toEqual([]);

      await recent.record(ben, entry(first));
      expect(await titles(ben)).toEqual(["First"]);
      expect(await titles(ana)).toEqual(["Second", "First"]);
    });

    it("leaves out an item its person may no longer read, title and all, keeps it, and shows it again when access returns", async () => {
      const t = await boot();
      const ben = as(await userWhoMay(t, "ri-ben", "read", [NOTES, OTHER]));
      const gated = await note(t, "Gated");
      const open = await note(t, "Open", OTHER);
      const recent = recentItemsService();
      await recent.record(ben, entry(gated));
      await recent.record(ben, entry(open, OTHER));
      expect(await titles(ben)).toEqual(["Open", "Gated"]);

      refused.add("ri-ben");
      const shown = await recentItemsService().list(ben, MAX_RECENT_PER_PERSON);
      expect(shown.map(item => item.title)).toEqual(["Open"]);
      // Nothing of the closed item is answered: not its title, not its id.
      expect(JSON.stringify(shown)).not.toContain("Gated");
      expect(JSON.stringify(shown)).not.toContain(gated);
      // Kept, though: it is still his record.
      expect(await stored(t)).toContain(`ri-ben:${NOTES}/${gated}`);

      refused.delete("ri-ben");
      expect(await titles(ben)).toEqual(["Open", "Gated"]);
    });

    it("still lists the rest when one collection's items cannot be read", async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ri-ana"));
      const broken = await note(t, "Broken");
      const kept = await note(t, "Kept", OTHER);
      const recent = recentItemsService();
      await recent.record(ana, entry(broken));
      await recent.record(ana, entry(kept, OTHER));
      // The notes' table gone behind the registry's back, as a failed
      // migration can leave it: reading those entries throws.
      const notes = await t
        .getService("collectionRegistryService")
        .getCollectionBySlug(NOTES);
      await t.adapter.dropTable(notes!.tableName, { ifExists: true });

      expect(await titles(ana)).toEqual(["Kept"]);
    });

    it("refuses to record what the person may not read or what does not exist, writing nothing", async () => {
      const t = await boot();
      const ben = as(await userWhoMay(t, "ri-ben", "read", [OTHER]));
      const closed = await note(t, "Closed");
      const recent = recentItemsService();

      await expect(recent.record(ben, entry(closed))).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(
        recent.record(ben, entry(randomUUID(), OTHER))
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await stored(t)).toEqual([]);
    });

    it("deletes every person's records of a deleted entry, deleted entries, a deleted collection and a deleted Single, and no others", async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ri-ana"));
      const ben = as(await superAdminUser(t, "ri-ben"));
      const one = await note(t, "One");
      const two = await note(t, "Two");
      const three = await note(t, "Three");
      const kept = await note(t, "Kept");
      const other = await note(t, "Other", OTHER);
      const recent = recentItemsService();
      for (const person of [ana, ben]) {
        for (const id of [one, two, three, kept])
          await recent.record(person, entry(id));
        await recent.record(person, entry(other, OTHER));
        await recent.record(person, site);
      }

      // One entry, then two at once by query.
      await t.nextly.delete({ collection: NOTES, id: one });
      await t.nextly.delete({
        collection: NOTES,
        where: { id: { in: [two, three] } },
      });
      expect(await stored(t)).toEqual(
        [
          `ri-ana:${NOTES}/${kept}`,
          `ri-ana:${OTHER}/${other}`,
          `ri-ana:${SITE}/`,
          `ri-ben:${NOTES}/${kept}`,
          `ri-ben:${OTHER}/${other}`,
          `ri-ben:${SITE}/`,
        ].sort()
      );

      // A whole collection, then the Single itself.
      await t
        .getService("collectionRegistryService")
        .deleteCollection(OTHER, { force: true });
      await container
        .get<{
          deleteSingle(slug: string, o: { force: true }): Promise<void>;
        }>("singleRegistryService")
        .deleteSingle(SITE, { force: true });

      expect(await stored(t)).toEqual([
        `ri-ana:${NOTES}/${kept}`,
        `ri-ben:${NOTES}/${kept}`,
      ]);
    });

    it("deletes an entry and its records inside the caller's own transaction, on a pool of one connection", async () => {
      // One connection: the caller's transaction holds it, so anything that
      // asks the pool from inside waits for ever. SQLite has no pool, and the
      // delete must still sweep there.
      process.env.DB_POOL_MAX = "1";
      const t = await boot();
      const ana = await superAdminUser(t, "ri-ana");
      const doomed = await note(t, "Doomed");
      // Written straight to the table, so nothing has asked whether the
      // table exists yet: the delete is the first to ask.
      await t.adapter.insert(RECENT_ITEMS_TABLE, {
        id: randomUUID(),
        userId: ana,
        targetType: "entry",
        targetSlug: NOTES,
        entryId: doomed,
        openedAt: new Date(),
      });
      const entries = t.getService("collectionsHandler").getEntryService();

      const result = await within(
        t.adapter.transaction(tx =>
          entries.deleteEntryInTransaction(tx, {
            collectionName: NOTES,
            entryId: doomed,
            overrideAccess: true,
          })
        ),
        15_000
      );

      expect((result.data as { deleted?: boolean } | null)?.deleted).toBe(true);
      expect(await stored(t)).toEqual([]);
    }, 60_000);

    it("deletes a person's records with the person, and no one else's", async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ri-ana"));
      const ben = as(await superAdminUser(t, "ri-ben"));
      const first = await note(t, "First");
      const recent = recentItemsService();
      await recent.record(ana, entry(first));
      await recent.record(ben, entry(first));

      await new UserMutationService(t.adapter, silentLogger).deleteUser(
        "ri-ben"
      );

      expect(await stored(t)).toEqual([`ri-ana:${NOTES}/${first}`]);
    });

    it("before nextly migrate: no records, an open records nothing, and a delete still succeeds", async () => {
      const t = await boot();
      const ana = as(await superAdminUser(t, "ri-ana"));
      const first = await note(t, "First");
      // As a site that has not run `nextly migrate` since the table was added.
      await t.adapter.dropTable(RECENT_ITEMS_TABLE, { ifExists: true });
      const recent = recentItemsService();

      expect(await titles(ana)).toEqual([]);
      await expect(recent.record(ana, entry(first))).resolves.toBeUndefined();
      // 🔴 On PostgreSQL a sweep against the missing table would abort this
      // delete's transaction; asked first, it is skipped.
      await t.nextly.delete({ collection: NOTES, id: first });
      const left = await t.nextly.find({ collection: NOTES, limit: 10 });
      expect(left.items).toEqual([]);
    });
  }
);
