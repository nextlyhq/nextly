/**
 * A type change into a decimal column judges a value whose rounding carries into one more whole
 * digit as out of range, as the database holds it, not as merely rounded.
 *
 * `99999999.995` rounds to `100000000.00` in a `decimal(10,2)` column: nine whole digits where the
 * column holds eight, which PostgreSQL and MySQL refuse when the value is written. Judged as only
 * rounded, the change was let through with the rounding agreed to, and then failed part way on
 * those databases. `99999999.994` rounds to `99999999.99` and stays rounded.
 *
 * Read through the real entry write, so each dialect stores the text as its writer does.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { describeEachDialect } from "../../../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../../../plugins/test-nextly";
import type { FieldDefinition } from "../../../../../schemas/dynamic-collections";
import {
  fieldTypeChangesOf,
  judgeFieldTypeChanges,
} from "../field-type-changes";

interface CollectionsHandler {
  createCollection(
    data: Record<string, unknown>
  ): Promise<{ success: boolean; message?: string }>;
  getEntryService(): {
    createEntry(
      params: { collectionName: string; overrideAccess?: boolean },
      data: Record<string, unknown>
    ): Promise<{ success: boolean; message?: string }>;
  };
}

describeEachDialect("a type change into a decimal column", dialect => {
  let current: TestNextly;

  beforeEach(async () => {
    vi.stubEnv("NODE_ENV", "development");
    current = await createTestNextly({ dialect, collections: [] });
  });

  afterEach(async () => {
    await current?.destroy();
    vi.unstubAllEnvs();
  });

  /** The reasons a text field holding `price` gives, judged into a decimal(10,2) number field. */
  async function reasonsFor(slug: string, price: string): Promise<string[]> {
    const handler = current.getService(
      "collectionsHandler"
    ) as unknown as CollectionsHandler;
    const created = await handler.createCollection({
      name: slug,
      label: slug,
      fields: [{ name: "price", type: "text" }],
    });
    expect(created.success, JSON.stringify(created)).toBe(true);
    const entry = await handler
      .getEntryService()
      .createEntry(
        { collectionName: slug, overrideAccess: true },
        { title: slug, price }
      );
    expect(entry.success, JSON.stringify(entry)).toBe(true);

    const judged = await judgeFieldTypeChanges({
      db: current.adapter.getDrizzle(),
      dialect,
      builtBy: "collection",
      table: `dc_${slug}`,
      changes: fieldTypeChangesOf({
        previous: [{ name: "price", type: "text" }] as FieldDefinition[],
        // A decimal number field with no precision is decimal(10,2).
        next: [
          { name: "price", type: "number", dbType: "decimal" },
        ] as FieldDefinition[],
        renamed: new Map(),
        dialect,
        builtBy: "collection",
      }),
    });
    return judged.flatMap(j => j.result.judgement.reasons.map(r => r.kind));
  }

  it("judges a value whose rounding carries a digit as out of range", async () => {
    expect(await reasonsFor("dcarry_over", "99999999.995")).toEqual([
      "out-of-range",
    ]);
  }, 120_000);

  it("judges a value that rounds within the column as rounded", async () => {
    expect(await reasonsFor("dcarry_round", "99999999.994")).toEqual([
      "rounded",
    ]);
  }, 120_000);

  // The databases that bound a decimal column refuse the carried value and round the other, as
  // the judgement says. SQLite's numeric column holds either as written.
  it.skipIf(dialect === "sqlite")(
    "matches what the database holds in a decimal(10,2) column",
    async () => {
      const q = (name: string) =>
        dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
      await current.adapter.executeQuery(
        `CREATE TABLE ${q("dcarry_column")} (${q("id")} integer PRIMARY KEY, ${q("price")} decimal(10,2))`
      );
      await expect(
        current.adapter.executeQuery(
          `INSERT INTO ${q("dcarry_column")} (${q("id")}, ${q("price")}) VALUES (1, 99999999.995)`
        )
      ).rejects.toBeDefined();
      await current.adapter.executeQuery(
        `INSERT INTO ${q("dcarry_column")} (${q("id")}, ${q("price")}) VALUES (2, 99999999.994)`
      );
      const rows = await current.adapter.executeQuery<{ price: unknown }>(
        `SELECT ${q("price")} FROM ${q("dcarry_column")}`
      );
      expect(rows.map(row => String(row.price))).toEqual(["99999999.99"]);
    },
    120_000
  );
});
