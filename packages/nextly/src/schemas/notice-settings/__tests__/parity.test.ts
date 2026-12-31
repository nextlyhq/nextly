/**
 * The notice settings table is hand-mirrored across three dialects, so a
 * column added to one and forgotten in another is the failure to catch, and
 * declaring a table does not create it: it reaches a database only through
 * the core schema snapshot, `CORE_TABLE_NAMES` and the dialect bundle that the
 * push creates.
 *
 * @module schemas/notice-settings/__tests__/parity.test
 */
import { Column, getTableName, is, isTable, type Table } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDialectTables } from "../../../database";
import { loadDialectTables } from "../../../database/dialect-tables";
import { CORE_TABLE_NAMES, getCoreSchema } from "../../index";
import { NOTICE_SETTINGS_TABLE } from "../index";
import * as my from "../mysql";
import * as pg from "../postgres";
import * as sl from "../sqlite";

// Every dialect's tables this file reads; the unit setup loads only the
// run's own dialect, as an app's adapter would, and a run may name any.
beforeAll(async () => {
  await Promise.all(
    ["postgresql", "mysql", "sqlite"].map(d => loadDialectTables(d))
  );
});

/** Property and column name of every column. */
const columnNames = (table: Table): string[] =>
  Object.entries(table)
    .filter((entry): entry is [string, Column] => is(entry[1], Column))
    .map(([property, column]) => `${property}:${column.name}`)
    .sort();

describe("the notice settings table is identical across dialects", () => {
  it("has the same columns everywhere, the two switches among them", () => {
    const canonical = columnNames(pg.nextlyNoticeSettingsPg);
    expect(canonical).toEqual([
      "email:email",
      "id:id",
      "inApp:in_app",
      "kind:kind",
      "updatedAt:updated_at",
      "userId:user_id",
    ]);
    expect(columnNames(my.nextlyNoticeSettingsMysql)).toEqual(canonical);
    expect(columnNames(sl.nextlyNoticeSettingsSqlite)).toEqual(canonical);
  });
});

describe("the notice settings switches follow the kind's default where empty", () => {
  it.each([
    ["postgresql", pg.nextlyNoticeSettingsPg],
    ["mysql", my.nextlyNoticeSettingsMysql],
    ["sqlite", sl.nextlyNoticeSettingsSqlite],
  ] as const)(
    "leaves in_app and email nullable on %s, and the rest required",
    (_, table) => {
      const required = Object.entries(table)
        .filter((entry): entry is [string, Column] => is(entry[1], Column))
        .filter(([, column]) => column.notNull)
        .map(([property]) => property)
        .sort();
      expect(required).toEqual(["id", "kind", "updatedAt", "userId"]);
    }
  );
});

describe("the notice settings table is registered as a core table", () => {
  it("is named in CORE_TABLE_NAMES", () => {
    expect(CORE_TABLE_NAMES).toContain(NOTICE_SETTINGS_TABLE);
  });

  it.each(["postgresql", "mysql", "sqlite"] as const)(
    "is in the %s core schema snapshot and in the bundle the push creates",
    dialect => {
      const names = getCoreSchema(dialect).tables.map(t => t.name);
      expect(names.length).toBeGreaterThan(0);
      expect(names).toContain(NOTICE_SETTINGS_TABLE);
      // The bundle is what actually creates tables; a table only in the
      // snapshot is proposed on every reconcile and created by none.
      const bundled = Object.values(getDialectTables(dialect))
        .filter(isTable)
        .map(table => getTableName(table));
      expect(bundled).toContain(NOTICE_SETTINGS_TABLE);
    }
  );
});
