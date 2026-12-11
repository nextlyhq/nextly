/**
 * Every core table, column and stored setting carries a label.
 *
 * A writer of exports, backups and pulls lets a value go only when its label
 * says it may (`domains/data/secrets/core-labels.ts`). A core table or column
 * added without a label is one nobody has looked at, so this fails, naming
 * it, until it has one. The reverse is checked too: a label for a table core
 * no longer has, or for a column a dialect does not have, is a rule that
 * silently stops matching anything.
 */

import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../database/dialect-tables";
import { CORE_LABELS } from "../../domains/data/secrets/core-labels";
import { DATA_LABELS } from "../../domains/data/secrets/labels";
import { getCoreSchema, getCoreTableNames } from "../index";

// The unit setup loads only the run's own dialect; this file reads all three.
beforeAll(async () => {
  await Promise.all(
    ["postgresql", "mysql", "sqlite"].map(d => loadDialectTables(d))
  );
});

const DIALECTS = ["postgresql", "mysql", "sqlite"] as const;

/** Each core table's column names on one dialect. */
function columnsOn(dialect: (typeof DIALECTS)[number]): Map<string, string[]> {
  return new Map(
    getCoreSchema(dialect).tables.map(table => [
      table.name,
      table.columns.map(column => column.name),
    ])
  );
}

describe("every core table carries labels", () => {
  it("labels every core table", () => {
    const missing = getCoreTableNames().filter(
      name => !Object.hasOwn(CORE_LABELS, name)
    );
    // Named rather than counted, so the failure says which table to label.
    expect(missing).toEqual([]);
  });

  it("labels no table core does not have", () => {
    const core = new Set(getCoreTableNames());
    expect(Object.keys(CORE_LABELS).filter(name => !core.has(name))).toEqual(
      []
    );
  });

  it("uses only the six labels", () => {
    const known = new Set<string>(DATA_LABELS);
    const strange: string[] = [];
    for (const [table, labels] of Object.entries(CORE_LABELS)) {
      for (const [column, label] of Object.entries(labels.columns ?? {})) {
        if (!known.has(label)) strange.push(`${table}.${column}: ${label}`);
      }
      if (labels.rest !== undefined && !known.has(labels.rest)) {
        strange.push(`${table}: ${labels.rest}`);
      }
    }
    expect(strange).toEqual([]);
  });

  it.each(DIALECTS)(
    "labels every column %s has, on a table that names its columns",
    dialect => {
      const unlabelled: string[] = [];
      for (const [table, columns] of columnsOn(dialect)) {
        const labels = CORE_LABELS[table];
        if (labels === undefined || labels.rest !== undefined) continue;
        for (const column of columns) {
          if (!Object.hasOwn(labels.columns ?? {}, column)) {
            unlabelled.push(`${table}.${column}`);
          }
        }
      }
      expect(unlabelled).toEqual([]);
    }
  );

  it.each(DIALECTS)("names only columns %s has", dialect => {
    const columns = columnsOn(dialect);
    const absent: string[] = [];
    for (const [table, labels] of Object.entries(CORE_LABELS)) {
      const named = [
        ...Object.keys(labels.columns ?? {}),
        ...(labels.rows ? [labels.rows.decidedBy] : []),
        ...(labels.siteSpecific ?? []),
      ];
      const has = new Set(columns.get(table) ?? []);
      for (const column of named) {
        if (!has.has(column)) absent.push(`${table}.${column}`);
      }
    }
    expect(absent).toEqual([]);
  });
});
