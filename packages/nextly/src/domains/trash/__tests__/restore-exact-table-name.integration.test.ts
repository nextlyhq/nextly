/**
 * A table is found by its exact name, whatever letters it is spelled with.
 *
 * A collection's own table may be named in code (`dbName`) with capitals or a hyphen. PostgreSQL
 * folds an unquoted name to lower case, so a lookup that resolves the name unquoted asks for
 * another table, finds none, and answers that the table is not there. The trash's restore asks
 * that question of every table it kept rows in, and refuses to restore an entry whose table it
 * believes gone, so such an entry could never come back and the daily clean-up would remove it
 * for good.
 *
 * What would separate a sound lookup from a broken one: a table spelled with capitals, or with a
 * hyphen, reported absent; and, on PostgreSQL, a name differing only in case reported present.
 *
 * @module domains/trash/__tests__/restore-exact-table-name.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { sql, type SQL } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

// Integration files share fixed system-table names, so this file keeps its own names.
const NOTES = "trashcase_notes";
const NOTES_TABLE = "TrashCase_Notes";
const CAPITALS = "TrashCase_Probe";
const HYPHEN = "trashcase-probe";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A site with one code-first collection whose own table is named with capitals. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: NOTES,
        dbName: NOTES_TABLE,
        fields: [text({ name: "title" })],
      }),
    ],
  });
  return current;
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

describe.each(getConfiguredTestDialects())(
  "a table named with capitals or a hyphen (%s)",
  dialect => {
    it("is found by its exact name, on the pool and inside a transaction", async () => {
      const t = await boot(dialect);
      for (const name of [CAPITALS, HYPHEN]) {
        await statement(
          t,
          sql`CREATE TABLE ${sql.identifier(name)} (${sql.identifier("id")} INT PRIMARY KEY)`
        );
      }

      for (const name of [CAPITALS, HYPHEN]) {
        expect(await t.adapter.tableExists(name)).toBe(true);
        expect(
          await t.adapter.transaction(tx =>
            t.adapter.tableExistsThrough(tx, name)
          )
        ).toBe(true);
      }
      expect(await t.adapter.tableExists(`${CAPITALS}_missing`)).toBe(false);
    });

    it.runIf(dialect === "postgresql")(
      "is told apart from a table whose name differs only in case",
      async () => {
        const t = await boot(dialect);
        await statement(
          t,
          sql`CREATE TABLE ${sql.identifier(CAPITALS)} (${sql.identifier("id")} INT PRIMARY KEY)`
        );

        expect(await t.adapter.tableExists(CAPITALS.toLowerCase())).toBe(false);
      }
    );

    it("restores an entry from the trash into it", async () => {
      const t = await boot(dialect);
      const id = String(
        (
          await t.nextly.create({
            collection: NOTES,
            data: { title: "Kept" },
          })
        ).item.id
      );
      await t.nextly.delete({ collection: NOTES, id });

      expect((await t.nextly.trash.restore({ id })).item).toMatchObject({
        restored: true,
      });
      expect(
        await t.nextly.findByID({ collection: NOTES, id, depth: 0 })
      ).toMatchObject({ title: "Kept" });
    });
  }
);
