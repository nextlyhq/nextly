/**
 * The recent items table is hand-mirrored across three dialects, so a column
 * added to one and forgotten in another is the failure to catch. And
 * declaring a table does not create it: it reaches a database only through
 * the core schema snapshot, `CORE_TABLE_NAMES` and the dialect bundle that the
 * push creates. A table in some of those and not others works on one dialect
 * and is absent on the rest.
 *
 * @module schemas/recent-items/__tests__/parity.test
 */
import { Column, getTableName, is, isTable, type Table } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDialectTables } from "../../../database";
import { loadDialectTables } from "../../../database/dialect-tables";
import { CORE_TABLE_NAMES, getCoreSchema } from "../../index";
import * as recentMy from "../mysql";
import * as recentPg from "../postgres";
import * as recentSl from "../sqlite";
import { RECENT_ITEMS_TABLE } from "../table-name";

// The postgresql and mysql tables this file reads; the unit setup loads only
// the run's own dialect, as an app's adapter would.
beforeAll(async () => {
  await Promise.all(["postgresql", "mysql"].map(d => loadDialectTables(d)));
});

/** Property and column name of every column, as the pins' parity test reads them. */
const columnNames = (table: Table): string[] =>
  Object.entries(table)
    .filter((entry): entry is [string, Column] => is(entry[1], Column))
    .map(([property, column]) => `${property}:${column.name}`)
    .sort();

describe("the recent items table is identical across dialects", () => {
  it("has the same columns everywhere", () => {
    const canonical = columnNames(recentPg.nextlyRecentItemsPg);
    // The control: an empty list would satisfy both comparisons by absence.
    expect(canonical.length).toBeGreaterThan(0);
    expect(columnNames(recentMy.nextlyRecentItemsMysql)).toEqual(canonical);
    expect(columnNames(recentSl.nextlyRecentItemsSqlite)).toEqual(canonical);
  });

  it("keys a record by its person and item, a Single's entry included", () => {
    expect(columnNames(recentPg.nextlyRecentItemsPg)).toEqual([
      "entryId:entry_id",
      "id:id",
      "openedAt:opened_at",
      "targetSlug:target_slug",
      "targetType:target_type",
      "userId:user_id",
    ]);
  });
});

describe("the recent items table is registered as a core table", () => {
  it("is named in CORE_TABLE_NAMES", () => {
    expect(CORE_TABLE_NAMES).toContain(RECENT_ITEMS_TABLE);
  });

  it.each(["postgresql", "mysql", "sqlite"] as const)(
    "is in the %s core schema snapshot and in the bundle the push creates",
    dialect => {
      const names = getCoreSchema(dialect).tables.map(t => t.name);
      expect(names.length).toBeGreaterThan(0);
      // The bundle is what actually creates tables; a table only in the
      // snapshot is proposed on every reconcile and created by none.
      const bundled = Object.values(getDialectTables(dialect))
        .filter(isTable)
        .map(table => getTableName(table));
      expect(names).toContain(RECENT_ITEMS_TABLE);
      expect(bundled).toContain(RECENT_ITEMS_TABLE);
    }
  );
});
