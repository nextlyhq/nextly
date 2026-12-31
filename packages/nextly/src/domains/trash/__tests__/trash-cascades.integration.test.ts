/**
 * The entries a relation set to delete them with their target (`cascade`) takes with an entry
 * moved to the trash.
 *
 * Such a relation is a Schema Builder collection's, the only kind whose relations carry a
 * foreign key: deleting the target removes every entry pointing at it through the key. The trash
 * keeps those entries in the target's own trash record, so one restore brings them all back.
 *
 * What would separate a sound trash from a broken one: a restore that brings back the target but
 * not what its deletion took with it, and a restore that brings back an entry the deletion never
 * took (a `set null` relation's, which is only emptied and put back as it was).
 *
 * @module domains/trash/__tests__/trash-cascades.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import type { ServiceContainer } from "../../../services";
import { getDialectTables } from "../../../database/index";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { CollectionService } from "../../collections/services/collection-service";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { DASHBOARD_PINS_TABLE } from "../../../schemas/dashboard-pins/table-name";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../releases/releases-repository";

perLanguageStorageSuite();

// Integration files share fixed system-table names, so this file keeps its own slugs.
const AUTHORS = "trashcas_authors";
const BOOKS = "trashcas_books";
const NOTES = "trashcas_notes";
const PUBLISHERS = "trashcas_publishers";
const PARTS = "trashcas_parts";
const DRAFTS = "trashcas_drafts";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

/**
 * A collection made in the Schema Builder, through the Builder's own route: in development the
 * save applies its table, with its relations' foreign keys, at once.
 */
async function builderCollection(
  name: string,
  fields: Record<string, unknown>[],
  more: Record<string, unknown> = {}
): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    { name, label: name, fields, ...more }
  );
}

/** Authors, and books each deleted with its author. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  vi.stubEnv("NODE_ENV", "development");
  current = await createTestNextly({ dialect });
  await builderCollection(AUTHORS, [{ name: "name", type: "text" }]);
  await builderCollection(PUBLISHERS, [{ name: "name", type: "text" }]);
  // Parts each deleted with the part they belong to: a chain of any depth.
  await builderCollection(PARTS, [
    { name: "name", type: "text" },
    {
      name: "partOf",
      type: "relationship",
      options: {
        target: PARTS,
        relationType: "manyToOne",
        onDelete: "cascade",
      },
    },
  ]);
  await builderCollection(BOOKS, [
    { name: "title", type: "text" },
    { name: "isbn", type: "text", unique: true },
    {
      name: "publishedBy",
      type: "relationship",
      options: {
        target: PUBLISHERS,
        relationType: "manyToOne",
        onDelete: "set null",
      },
    },
    {
      name: "writtenBy",
      type: "relationship",
      options: {
        target: AUTHORS,
        relationType: "manyToOne",
        onDelete: "cascade",
      },
    },
  ]);
  // Notes only lose their author with it (`set null`): the delete takes none.
  await builderCollection(NOTES, [
    { name: "body", type: "text" },
    {
      name: "about",
      type: "relationship",
      options: {
        target: AUTHORS,
        relationType: "manyToOne",
        onDelete: "set null",
      },
    },
    {
      name: "aboutBook",
      type: "relationship",
      options: {
        target: BOOKS,
        relationType: "manyToOne",
        onDelete: "set null",
      },
    },
  ]);
  return current;
}

/** A person of the site, made directly, for a record of theirs to name. */
async function person(t: TestNextly): Promise<string> {
  const id = `reader-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  const db = t.adapter.getDrizzle() as unknown as {
    insert(table: unknown): { values(row: unknown): Promise<unknown> };
  };
  await db.insert(getDialectTables(t.adapter.dialect).users).values({
    id,
    email: `${id}@example.test`,
    name: id,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

async function make(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  return String((await t.nextly.create({ collection, data })).item.id);
}

async function stillThere(
  t: TestNextly,
  collection: string,
  id: string
): Promise<boolean> {
  try {
    await t.nextly.findByID({ collection, id });
    return true;
  } catch {
    return false;
  }
}

/**
 * Drafts (with Draft/Published, so a release can publish one), each deleted with its author, and
 * one of them held by a release scheduled for an instant already past and ready: no hard problem
 * until the case makes one. The release is owned and filled by the site's first person, whom
 * every rule admits.
 */
async function draftInDueRelease(
  t: TestNextly,
  author: string
): Promise<{ draft: string; releaseId: string }> {
  await builderCollection(
    DRAFTS,
    [
      { name: "title", type: "text" },
      {
        name: "writtenBy",
        type: "relationship",
        options: {
          target: AUTHORS,
          relationType: "manyToOne",
          onDelete: "cascade",
        },
      },
    ],
    { status: true }
  );
  const draft = await make(t, DRAFTS, { title: "Soon", writtenBy: author });
  const owner = await seedLiveAuthor(t);
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({
    title: "Launch",
    createdBy: owner,
  });
  await repo.addMember(
    {
      releaseId: release.id,
      scopeKind: "collection",
      scopeSlug: DRAFTS,
      entryId: draft,
      locale: null,
      action: "publish",
      createdBy: owner,
    },
    ANY_EDITABLE_STATE
  );
  await scheduleAsItStands(
    repo,
    release.id,
    new Date("2020-01-01T00:00:00Z"),
    "UTC"
  );
  expect(
    (await t.nextly.releases.readiness({ releaseId: release.id })).hard
  ).toEqual([]);
  return { draft, releaseId: release.id };
}

async function releaseState(t: TestNextly, releaseId: string): Promise<string> {
  const [row] = await new ReleasesRepository(t.adapter).findReleases({
    ids: [releaseId],
  });
  return row?.state ?? "missing";
}

describe.each(getConfiguredTestDialects())(
  "what a cascade takes with an entry moved to the trash (%s)",
  dialect => {
    it("brings back with the restored entry the entries its deletion took with it", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const book = await make(t, BOOKS, {
        title: "Notes",
        writtenBy: author,
      });

      await t.nextly.delete({ collection: AUTHORS, id: author });
      // The key took the book with its author.
      expect(await stillThere(t, BOOKS, book)).toBe(false);

      const restored = (await t.nextly.trash.restore({ id: author })).item;
      expect(restored).toMatchObject({ restored: true });
      expect(await stillThere(t, AUTHORS, author)).toBe(true);
      expect(await stillThere(t, BOOKS, book)).toBe(true);
      const back = await t.nextly.findByID({
        collection: BOOKS,
        id: book,
        depth: 0,
      });
      expect(back).toMatchObject({ title: "Notes" });
    });

    it("stops a release holding an entry the delete took with it", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const { draft, releaseId } = await draftInDueRelease(t, author);

      await t.nextly.delete({ collection: AUTHORS, id: author });

      expect(await stillThere(t, DRAFTS, draft)).toBe(false);
      expect(await releaseState(t, releaseId)).toBe("blocked");
    });

    it("stops a release holding an entry a batch delete took with it", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const { draft, releaseId } = await draftInDueRelease(t, author);

      const deleted = await (
        t.getService("collectionsHandler") as CollectionsHandler
      )
        .getEntryService()
        .deleteEntries(
          {
            collectionName: AUTHORS,
            user: { id: await superAdminUser(t, "trashcas-batch-admin") },
          },
          [author]
        );

      expect(deleted.successful).toBe(1);
      expect(await stillThere(t, DRAFTS, draft)).toBe(false);
      expect(await releaseState(t, releaseId)).toBe("blocked");
    });

    it("stops a release holding an entry a delete in a caller's transaction took with it", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const { draft, releaseId } = await draftInDueRelease(t, author);
      const collections = t.getService(
        "collectionService"
      ) as CollectionService;

      await collections.withTransaction(tx =>
        collections.deleteEntryInTransaction(tx, AUTHORS, author, {
          overrideAccess: true,
        })
      );

      expect(await stillThere(t, DRAFTS, draft)).toBe(false);
      expect(await releaseState(t, releaseId)).toBe("blocked");
    });

    it("takes nothing through a relation that only empties, which comes back pointing at it again", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Grace" });
      const note = await make(t, NOTES, { body: "Hi", about: author });

      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await stillThere(t, NOTES, note)).toBe(true);

      expect((await t.nextly.trash.restore({ id: author })).item).toMatchObject(
        { restored: true }
      );
      const back = (await t.nextly.findByID({
        collection: NOTES,
        id: note,
        depth: 0,
      })) as Record<string, unknown>;
      expect(String(back.about)).toBe(author);
    });

    it("refuses, writing nothing, where a unique value of what the deletion took is taken since", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      await make(t, BOOKS, {
        title: "Notes",
        isbn: "isbn-1",
        writtenBy: author,
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // Another book takes the value meanwhile.
      await make(t, BOOKS, { title: "Copy", isbn: "isbn-1" });

      expect((await t.nextly.trash.restore({ id: author })).item).toEqual({
        restored: false,
        // Per language where the site keeps text per language, as any conflict is named.
        conflicts: [
          expect.objectContaining({ field: `${BOOKS}.isbn`, value: "isbn-1" }),
        ],
      });
      expect(await stillThere(t, AUTHORS, author)).toBe(false);
    });

    it("keeps one copy of what it took through a delete, a restore, and a second of each", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const book = await make(t, BOOKS, { title: "Notes", writtenBy: author });
      for (let round = 0; round < 2; round += 1) {
        await t.nextly.delete({ collection: AUTHORS, id: author });
        expect(
          (await t.nextly.trash.restore({ id: author })).item
        ).toMatchObject({ restored: true });
      }
      const books = await t.nextly.find({ collection: BOOKS, depth: 0 });
      expect(books.items.map(item => String(item.id))).toEqual([book]);
      expect((await t.nextly.trash.list({})).items).toEqual([]);
    });

    it("says, before an emptying, how many entries each takes with it for good", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      await make(t, BOOKS, { title: "One", writtenBy: author });
      await make(t, BOOKS, { title: "Two", writtenBy: author });
      await t.nextly.delete({ collection: AUTHORS, id: author });

      const { removed } = (await t.nextly.trash.empty({ describe: true })).item;
      expect(removed).toEqual([
        expect.objectContaining({ itemId: author, deletedWith: 2 }),
      ]);
    });

    it("empties what it took's relation to an entry deleted since, and says so", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const publisher = await make(t, PUBLISHERS, { name: "Press" });
      const book = await make(t, BOOKS, {
        title: "Notes",
        writtenBy: author,
        publishedBy: publisher,
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      await t.nextly.delete({ collection: PUBLISHERS, id: publisher });
      await t.nextly.trash.empty({ collection: PUBLISHERS });

      expect((await t.nextly.trash.restore({ id: author })).item).toMatchObject(
        {
          restored: true,
          notPutBack: { relationsCleared: [`${BOOKS}.publishedBy`] },
        }
      );
      const back = (await t.nextly.findByID({
        collection: BOOKS,
        id: book,
        depth: 0,
      })) as Record<string, unknown>;
      expect(back.publishedBy ?? null).toBeNull();
    });

    it("points another entry back at what it took, where that entry was emptied by the delete", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const book = await make(t, BOOKS, { title: "Notes", writtenBy: author });
      const note = await make(t, NOTES, { body: "On it", aboutBook: book });
      await t.nextly.delete({ collection: AUTHORS, id: author });

      await t.nextly.trash.restore({ id: author });
      const back = (await t.nextly.findByID({
        collection: NOTES,
        id: note,
        depth: 0,
      })) as Record<string, unknown>;
      expect(String(back.aboutBook)).toBe(book);
    });

    /** A part with `levels` parts below it, each belonging to the one above. */
    async function chain(t: TestNextly, levels: number): Promise<string[]> {
      const ids = [await make(t, PARTS, { name: "level 0" })];
      for (let level = 1; level <= levels; level += 1) {
        ids.push(
          await make(t, PARTS, { name: `level ${level}`, partOf: ids.at(-1) })
        );
      }
      return ids;
    }

    it("takes a chain exactly as deep as the trash keeps whole, and brings it all back", async () => {
      const t = await boot(dialect);
      // Thirteen levels below the one deleted: the most every database
      // deletes through, and so the most the trash keeps whole.
      const ids = await chain(t, 13);
      await t.nextly.delete({ collection: PARTS, id: ids[0] });
      expect(await stillThere(t, PARTS, ids[13])).toBe(false);

      expect((await t.nextly.trash.restore({ id: ids[0] })).item).toMatchObject(
        { restored: true }
      );
      for (const id of ids) expect(await stillThere(t, PARTS, id)).toBe(true);
    });

    it("refuses, deleting nothing, a chain one level deeper than the trash keeps whole", async () => {
      const t = await boot(dialect);
      const ids = await chain(t, 14);

      await expect(
        t.nextly.delete({ collection: PARTS, id: ids[0] })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "Deleting this entry would also delete more than 500 other entries, or entries more than 13 relations away, which the trash does not keep whole. Delete some of them first.",
      });
      for (const id of ids) expect(await stillThere(t, PARTS, id)).toBe(true);
    });

    it("leaves alone a record of what it took that the database kept, and restores without a clash", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const book = await make(t, BOOKS, { title: "Notes", writtenBy: author });
      // A reader's pin of the book: no key reaches it, so the cascade leaves it.
      await t.adapter.insert(DASHBOARD_PINS_TABLE, {
        id: randomUUID(),
        userId: await person(t),
        targetType: "collection",
        targetSlug: BOOKS,
        entryId: book,
        pinnedAt: new Date(),
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });

      expect((await t.nextly.trash.restore({ id: author })).item).toMatchObject(
        { restored: true }
      );
      const pins = await t.adapter.select<{ entryId: string }>(
        DASHBOARD_PINS_TABLE,
        { where: { and: [{ column: "entryId", op: "=", value: book }] } }
      );
      expect(pins).toHaveLength(1);
    });
  }
);
