/**
 * A delete that takes other entries with it keeps them in the trash, whatever shape the keys
 * that take them have.
 *
 * A Schema Builder relationship set to delete its entries with their target (`onDelete:
 * "cascade"`) carries a foreign key that does so: deleting the target removes every entry pointing
 * at it. The trash keeps those entries in the deleted entry's record, and one restore brings them
 * all back.
 *
 * What would separate a sound capture from a broken one: entries the database deleted that do not
 * come back (a key it missed: one on a table whose name a statement must quote, one read on a
 * table whose name has capitals, one of several in one collection), an entry kept twice because two
 * of its fields point at the target, an entry taken through a relationship that only empties, and
 * an entry pointing only at itself treated as something else the delete takes.
 *
 * @module domains/trash/__tests__/trash-cascade-key-shapes.integration.test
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

/** Rename `collection`'s table to `renamed`, in the database and in the registry. */
async function renameTable(
  t: TestNextly,
  collection: string,
  renamed: string
): Promise<void> {
  await statement(
    t,
    sql`ALTER TABLE ${sql.identifier(`dc_${collection}`)} RENAME TO ${sql.identifier(renamed)}`
  );
  await statement(
    t,
    sql`UPDATE ${sql.identifier("dynamic_collections")}
        SET ${sql.identifier("table_name")} = ${renamed}
        WHERE ${sql.identifier("slug")} = ${collection}`
  );
}

/** How many rows of `table` have `id`, read past every service. */
async function rowsWithId(
  t: TestNextly,
  table: string,
  id: string
): Promise<number> {
  const [row] = await querySqlRows<{ n: number | string }>(
    t.adapter.getDrizzle(),
    t.adapter.dialect,
    sql`SELECT COUNT(*) AS n FROM ${sql.identifier(table)} WHERE ${sql.identifier("id")} = ${id}`
  );
  return Number(row?.n ?? 0);
}

/** The ids of `collection`'s entries in the trash. */
async function trashed(t: TestNextly, collection: string): Promise<string[]> {
  const { items } = await t.nextly.trash.list({
    collection,
    overrideAccess: true,
  });
  return items.map(item => String(item.itemId));
}

/** How many entries the trash record of `id` keeps beside it, as an emptying names them. */
async function keptBeside(t: TestNextly, id: string): Promise<number> {
  const { removed } = (await t.nextly.trash.empty({ describe: true })).item;
  const record = removed.find(item => String(item.itemId) === id);
  return record?.deletedWith ?? 0;
}

describe.each(getConfiguredTestDialects())(
  "a delete that takes other entries with it (%s)",
  dialect => {
    it("keeps the entries of every collection it takes, and one restore brings them all back", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Ada" });
      const books = [
        await make(t, BOOKS, { title: "One", writtenBy: author }),
        await make(t, BOOKS, { title: "Two", writtenBy: author }),
      ];
      const review = await make(t, REVIEWS, { body: "Fine", of: author });

      await t.nextly.delete({ collection: AUTHORS, id: author });
      for (const book of books)
        expect(await stillThere(t, BOOKS, book)).toBe(false);
      expect(await stillThere(t, REVIEWS, review)).toBe(false);
      expect(await trashed(t, AUTHORS)).toEqual([author]);
      expect(await keptBeside(t, author)).toBe(3);

      await t.nextly.trash.restore({ id: author });
      expect(await stillThere(t, AUTHORS, author)).toBe(true);
      for (const book of books)
        expect(await stillThere(t, BOOKS, book)).toBe(true);
      expect(await stillThere(t, REVIEWS, review)).toBe(true);
    });

    it("keeps an entry once where two of its fields point at the deleted entry", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Grace" });
      const book = await make(t, BOOKS, {
        title: "Both",
        writtenBy: author,
        editedBy: author,
      });

      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await keptBeside(t, author)).toBe(1);

      await t.nextly.trash.restore({ id: author });
      expect(
        await t.nextly.findByID({ collection: BOOKS, id: book, depth: 0 })
      ).toMatchObject({ title: "Both", writtenBy: author, editedBy: author });
    });

    it("takes nothing where only a relationship that empties points at it", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Lin" });
      const note = await make(t, NOTES, { body: "Hi", about: author });

      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await trashed(t, AUTHORS)).toEqual([author]);
      expect(await keptBeside(t, author)).toBe(0);
      expect(await stillThere(t, NOTES, note)).toBe(true);
    });

    it("keeps each entry in its own record where the linked ones were deleted first", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Mae" });
      const book = await make(t, BOOKS, { title: "Gone", writtenBy: author });

      await t.nextly.delete({ collection: BOOKS, id: book });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await trashed(t, AUTHORS)).toEqual([author]);
      expect(await trashed(t, BOOKS)).toEqual([book]);
      expect(await keptBeside(t, author)).toBe(0);
    });

    it("keeps the parts that belong to a deleted part, and not a part that belongs only to itself", async () => {
      const t = await boot(dialect);
      const whole = await make(t, PARTS, { name: "Whole" });
      const piece = await make(t, PARTS, { name: "Piece", partOf: whole });
      await t.nextly.delete({ collection: PARTS, id: whole });
      expect(await stillThere(t, PARTS, piece)).toBe(false);
      expect(await keptBeside(t, whole)).toBe(1);
      await t.nextly.trash.restore({ id: whole });
      expect(
        await t.nextly.findByID({ collection: PARTS, id: piece, depth: 0 })
      ).toMatchObject({ name: "Piece", partOf: whole });

      const alone = await make(t, PARTS, { name: "Alone" });
      await t.nextly.update({
        collection: PARTS,
        id: alone,
        // Written over whatever is stored: the test made it a line above.
        data: { partOf: alone, _overwrite: true },
      });
      await t.nextly.delete({ collection: PARTS, id: alone });
      expect(await trashed(t, PARTS)).toEqual([alone]);
      expect(await keptBeside(t, alone)).toBe(0);
    });

    it("keeps an entry whose collection's table has a name a statement must quote", async () => {
      const t = await boot(dialect);
      // A table name with a hyphen, as a collection's own table name may be:
      // PostgreSQL's catalogue spells it quoted, the registry keeps it bare.
      // Renamed before its entries are written, so the site reads it by that name.
      const renamed = `dc_${BOOKS}-items`;
      await renameTable(t, BOOKS, renamed);
      const author = await make(t, AUTHORS, { name: "Ida" });
      const book = await make(t, BOOKS, { title: "Quoted", writtenBy: author });

      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await rowsWithId(t, renamed, book)).toBe(0);
      expect(await keptBeside(t, author)).toBe(1);

      await t.nextly.trash.restore({ id: author });
      expect(await rowsWithId(t, renamed, book)).toBe(1);
    });

    it("is refused, changing nothing, where an entry it would take cannot be read", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Una" });
      const book = await make(t, BOOKS, { title: "Unread", writtenBy: author });
      // Its table renamed behind the site's back, after the site last read
      // it: the delete would still take the book, which the trash cannot read.
      const renamed = `dc_${BOOKS}_moved`;
      await renameTable(t, BOOKS, renamed);

      const refused = await t.nextly
        .delete({ collection: AUTHORS, id: author })
        .then(
          () => undefined,
          (error: unknown) => error as { code?: unknown; message?: unknown }
        );
      expect(refused).toMatchObject({
        code: "CONFLICT",
        message: `Deleting this entry would also delete an entry of "${BOOKS}" that the trash cannot read, so nothing was deleted.`,
      });
      expect(await stillThere(t, AUTHORS, author)).toBe(true);
      expect(await rowsWithId(t, renamed, book)).toBe(1);
    });

    it("reads the keys of an entry's own table whose name has capitals", async () => {
      const t = await boot(dialect);
      // A table name with capitals, as a collection's own table name may be:
      // PostgreSQL folds an unquoted name to lower case.
      await renameTable(t, AUTHORS, "dc_TrashRef_Writers");
      const free = await make(t, AUTHORS, { name: "Free" });
      const linked = await make(t, AUTHORS, { name: "Linked" });
      const book = await make(t, BOOKS, { title: "Held", writtenBy: linked });

      await t.nextly.delete({ collection: AUTHORS, id: free });
      await t.nextly.delete({ collection: AUTHORS, id: linked });
      expect([...(await trashed(t, AUTHORS))].sort()).toEqual(
        [free, linked].sort()
      );
      expect(await keptBeside(t, free)).toBe(0);
      expect(await keptBeside(t, linked)).toBe(1);
      expect(await stillThere(t, BOOKS, book)).toBe(false);
    });

    it("keeps what each entry of a bulk delete takes with that entry", async () => {
      const t = await boot(dialect);
      const linked = await make(t, AUTHORS, { name: "Kept" });
      const book = await make(t, BOOKS, { title: "Holds", writtenBy: linked });
      const alone = await make(t, AUTHORS, { name: "Free" });

      const result = await t.nextly.bulkDelete({
        collection: AUTHORS,
        ids: [linked, alone],
      });
      expect(result.failures).toEqual([]);
      expect(await stillThere(t, BOOKS, book)).toBe(false);
      expect(await keptBeside(t, linked)).toBe(1);
      expect(await keptBeside(t, alone)).toBe(0);

      await t.nextly.trash.restore({ id: linked });
      expect(await stillThere(t, BOOKS, book)).toBe(true);
    });
  }
);
