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

import { afterEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import type { ServiceContainer } from "../../../services";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

// Integration files share fixed system-table names, so this file keeps its own slugs.
const AUTHORS = "trashcas_authors";
const BOOKS = "trashcas_books";
const NOTES = "trashcas_notes";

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
  fields: Record<string, unknown>[]
): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    { name, label: name, fields }
  );
}

/** Authors, and books each deleted with its author. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  vi.stubEnv("NODE_ENV", "development");
  current = await createTestNextly({ dialect });
  await builderCollection(AUTHORS, [{ name: "name", type: "text" }]);
  await builderCollection(BOOKS, [
    { name: "title", type: "text" },
    { name: "isbn", type: "text", unique: true },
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
  ]);
  return current;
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
  }
);
