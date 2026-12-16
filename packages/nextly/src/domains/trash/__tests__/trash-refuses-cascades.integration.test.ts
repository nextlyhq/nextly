/**
 * A delete that would take other entries with it is refused.
 *
 * A Schema Builder relationship set to delete its entries with their target (`onDelete:
 * "cascade"`) carries a foreign key that does so: deleting the target removes every entry pointing
 * at it. The trash keeps only the entry deleted, so such a delete could not be undone whole; it is
 * refused, naming how many entries would go and where, and nothing changes.
 *
 * What would separate a sound refusal from a broken one: a delete that goes ahead and removes the
 * linked entries (no refusal), one refused over a relationship that only empties (`set null`) or
 * over the entry's own rows, one that counts an entry twice because two of its fields point at the
 * target, and one that refuses an entry pointing only at itself.
 *
 * @module domains/trash/__tests__/trash-refuses-cascades.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { sql, type SQL } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { querySqlRows } from "../../schema/pipeline/classifier/count-helpers";
import type { ServiceContainer } from "../../../services";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

// Integration files share fixed system-table names, so this file keeps its own slugs.
const AUTHORS = "trashref_authors";
const BOOKS = "trashref_books";
const REVIEWS = "trashref_reviews";
const NOTES = "trashref_notes";
const PARTS = "trashref_parts";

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
  plural: string,
  fields: Record<string, unknown>[]
): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    { name, label: name, labels: { singular: name, plural }, fields }
  );
}

/** A relationship to `target` that deletes its entry with the target, or only empties. */
function pointsAt(
  name: string,
  target: string,
  onDelete: "cascade" | "set null"
): Record<string, unknown> {
  return {
    name,
    type: "relationship",
    options: { target, relationType: "manyToOne", onDelete },
  };
}

/**
 * Authors; books and reviews each deleted with their author; notes only emptied with it; parts
 * each deleted with the part they belong to.
 */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  vi.stubEnv("NODE_ENV", "development");
  current = await createTestNextly({ dialect });
  await builderCollection(AUTHORS, "Authors", [{ name: "name", type: "text" }]);
  await builderCollection(BOOKS, "Books", [
    { name: "title", type: "text" },
    pointsAt("writtenBy", AUTHORS, "cascade"),
    pointsAt("editedBy", AUTHORS, "cascade"),
  ]);
  await builderCollection(REVIEWS, "Reviews", [
    { name: "body", type: "text" },
    pointsAt("of", AUTHORS, "cascade"),
  ]);
  await builderCollection(NOTES, "Notes", [
    { name: "body", type: "text" },
    pointsAt("about", AUTHORS, "set null"),
  ]);
  await builderCollection(PARTS, "Parts", [
    { name: "name", type: "text" },
    pointsAt("partOf", PARTS, "cascade"),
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

/** Run one statement that answers no rows, as each dialect's handle runs one. */
async function statement(t: TestNextly, query: SQL): Promise<void> {
  const db = t.adapter.getDrizzle() as unknown as {
    run?: (q: SQL) => unknown;
    execute?: (q: SQL) => Promise<unknown>;
  };
  if (t.adapter.dialect === "sqlite") await db.run?.(query);
  else await db.execute?.(query);
}

/** The ids of `collection`'s entries in the trash. */
async function trashed(t: TestNextly, collection: string): Promise<string[]> {
  const { items } = await t.nextly.trash.list({
    collection,
    overrideAccess: true,
  });
  return items.map(item => String(item.itemId));
}

/** The error a delete fails with; undefined where it succeeds. */
async function deleteRefusal(
  t: TestNextly,
  collection: string,
  id: string
): Promise<{ code?: unknown; message?: unknown } | undefined> {
  try {
    await t.nextly.delete({ collection, id });
    return undefined;
  } catch (error) {
    return error as { code?: unknown; message?: unknown };
  }
}

describe.each(getConfiguredTestDialects())(
  "a delete that would take other entries with it (%s)",
  dialect => {
    it("is refused, naming how many entries and where, and changes nothing", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const books = [
        await make(t, BOOKS, { title: "One", writtenBy: author }),
        await make(t, BOOKS, { title: "Two", writtenBy: author }),
      ];
      const review = await make(t, REVIEWS, { body: "Fine", of: author });

      const refused = await deleteRefusal(t, AUTHORS, author);
      expect(refused?.code).toBe("CONFLICT");
      expect(refused?.message).toBe(
        "This entry has 2 linked entries in Books and 1 in Reviews that would be deleted with it. Delete or unlink them first."
      );
      expect(await stillThere(t, AUTHORS, author)).toBe(true);
      for (const book of books)
        expect(await stillThere(t, BOOKS, book)).toBe(true);
      expect(await stillThere(t, REVIEWS, review)).toBe(true);
      expect(await trashed(t, AUTHORS)).toEqual([]);
    });

    it("counts an entry once where two of its fields point at the entry", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Grace" });
      await make(t, BOOKS, {
        title: "Both",
        writtenBy: author,
        editedBy: author,
      });

      expect((await deleteRefusal(t, AUTHORS, author))?.message).toBe(
        "This entry has 1 linked entry in Books that would be deleted with it. Delete or unlink them first."
      );
    });

    it("goes to the trash where only a relationship that empties points at it", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Lin" });
      const note = await make(t, NOTES, { body: "Hi", about: author });

      expect(await deleteRefusal(t, AUTHORS, author)).toBeUndefined();
      expect(await trashed(t, AUTHORS)).toEqual([author]);
      expect(await stillThere(t, NOTES, note)).toBe(true);
    });

    it("goes to the trash once the linked entries are deleted first", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Mae" });
      const book = await make(t, BOOKS, { title: "Gone", writtenBy: author });
      expect(await deleteRefusal(t, AUTHORS, author)).toBeDefined();

      expect(await deleteRefusal(t, BOOKS, book)).toBeUndefined();
      expect(await deleteRefusal(t, AUTHORS, author)).toBeUndefined();
      expect(await trashed(t, AUTHORS)).toEqual([author]);
      expect(await trashed(t, BOOKS)).toEqual([book]);
    });

    it("is refused for a part other parts belong to, and not for one that belongs only to itself", async () => {
      const t = await boot(dialect);
      const whole = await make(t, PARTS, { name: "Whole" });
      const piece = await make(t, PARTS, { name: "Piece", partOf: whole });
      expect((await deleteRefusal(t, PARTS, whole))?.message).toBe(
        "This entry has 1 linked entry in Parts that would be deleted with it. Delete or unlink them first."
      );
      expect(await stillThere(t, PARTS, piece)).toBe(true);

      const alone = await make(t, PARTS, { name: "Alone" });
      await t.nextly.update({
        collection: PARTS,
        id: alone,
        // Written over whatever is stored: the test made it a line above.
        data: { partOf: alone, _overwrite: true },
      });
      expect(await deleteRefusal(t, PARTS, alone)).toBeUndefined();
      expect(await trashed(t, PARTS)).toEqual([alone]);
    });

    it("is refused where the linked collection's table has a name a statement must quote", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ida" });
      const book = await make(t, BOOKS, { title: "Quoted", writtenBy: author });
      // A table name with a hyphen, as a collection's own table name may be:
      // PostgreSQL's catalogue spells it quoted, the registry keeps it bare.
      const renamed = `dc_${BOOKS}-items`;
      await statement(
        t,
        sql`ALTER TABLE ${sql.identifier(`dc_${BOOKS}`)} RENAME TO ${sql.identifier(renamed)}`
      );
      await statement(
        t,
        sql`UPDATE ${sql.identifier("dynamic_collections")}
            SET ${sql.identifier("table_name")} = ${renamed}
            WHERE ${sql.identifier("slug")} = ${BOOKS}`
      );

      expect((await deleteRefusal(t, AUTHORS, author))?.message).toBe(
        "This entry has 1 linked entry in Books that would be deleted with it. Delete or unlink them first."
      );
      const [kept] = await querySqlRows<{ n: number | string }>(
        t.adapter.getDrizzle(),
        t.adapter.dialect,
        sql`SELECT COUNT(*) AS n FROM ${sql.identifier(renamed)} WHERE ${sql.identifier("id")} = ${book}`
      );
      expect(Number(kept?.n)).toBe(1);
    });

    it("reads the keys of an entry's own table whose name has capitals", async () => {
      const t = await boot(dialect);
      // A table name with capitals, as a collection's own table name may be:
      // PostgreSQL folds an unquoted name to lower case.
      const renamed = "dc_TrashRef_Writers";
      await statement(
        t,
        sql`ALTER TABLE ${sql.identifier(`dc_${AUTHORS}`)} RENAME TO ${sql.identifier(renamed)}`
      );
      await statement(
        t,
        sql`UPDATE ${sql.identifier("dynamic_collections")}
            SET ${sql.identifier("table_name")} = ${renamed}
            WHERE ${sql.identifier("slug")} = ${AUTHORS}`
      );
      const free = await make(t, AUTHORS, { name: "Free" });
      const linked = await make(t, AUTHORS, { name: "Linked" });
      await make(t, BOOKS, { title: "Held", writtenBy: linked });

      expect(await deleteRefusal(t, AUTHORS, free)).toBeUndefined();
      expect(await trashed(t, AUTHORS)).toEqual([free]);
      expect((await deleteRefusal(t, AUTHORS, linked))?.message).toBe(
        "This entry has 1 linked entry in Books that would be deleted with it. Delete or unlink them first."
      );
    });

    it("is refused for that entry alone in a bulk delete, which deletes the rest", async () => {
      const t = await boot(dialect);
      const linked = await make(t, AUTHORS, { name: "Kept" });
      await make(t, BOOKS, { title: "Holds", writtenBy: linked });
      const alone = await make(t, AUTHORS, { name: "Free" });

      const result = await t.nextly.bulkDelete({
        collection: AUTHORS,
        ids: [linked, alone],
      });
      expect(result.successes.map(s => String(s.id))).toEqual([alone]);
      expect(result.failures).toEqual([
        {
          id: linked,
          code: "CONFLICT",
          message:
            "This entry has 1 linked entry in Books that would be deleted with it. Delete or unlink them first.",
        },
      ]);
      expect(await stillThere(t, AUTHORS, linked)).toBe(true);
      expect(await trashed(t, AUTHORS)).toEqual([alone]);
    });
  }
);
