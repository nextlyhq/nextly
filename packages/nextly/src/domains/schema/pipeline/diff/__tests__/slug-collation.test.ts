/**
 * A MySQL `slug` column compares byte for byte (`utf8mb4_bin`), as PostgreSQL
 * and SQLite compare text, so two addresses that differ only in accent marks
 * or case are two addresses. MySQL's default collation (`utf8mb4_0900_ai_ci`)
 * ignores both, and its unique index refused `cafe` beside `café`.
 *
 * What separates a correct pipeline from a plausible broken one: the desired
 * table states the collation on MySQL alone; the diff moves a live slug that
 * compares otherwise and leaves every other column, and a side that states
 * none, alone; the statement restates the whole column with the collation;
 * a table created new has it from the start; and an installation whose
 * snapshot predates collations gets the change in its first migration file,
 * with a DOWN that puts the table's default back.
 */
import { describe, expect, it } from "vitest";

import { buildInverseOperations } from "../../../migrate-create/down-generator";
import {
  withoutUnrecordedCollations,
  withUnrecordedCollations,
} from "../../../migrate-create/snapshot-collations";
import { renderSystemColumnSql } from "../../../services/field-column-descriptor";
import { getSystemColumnDescriptors } from "../../../services/field-column-descriptor";
import { generateSQL } from "../../sql-templates";
import { buildDesiredTableFromFields } from "../build-from-fields";
import { diffSnapshots } from "../diff";
import type { ColumnSpec, TableSpec } from "../types";

const slugOf = (table: TableSpec): ColumnSpec | undefined =>
  table.columns.find(column => column.name === "slug");

const desired = (dialect: "mysql" | "postgresql" | "sqlite") =>
  buildDesiredTableFromFields("dc_pages", [], dialect, {
    builtBy: "codeFirst",
  });

describe("the slug column's collation", () => {
  it("is stated byte for byte on MySQL, and nowhere else", () => {
    expect(slugOf(desired("mysql"))?.collation).toBe("utf8mb4_bin");
    expect(slugOf(desired("postgresql"))?.collation).toBeUndefined();
    expect(slugOf(desired("sqlite"))?.collation).toBeUndefined();
    // No other column states one: only the address must compare exactly.
    const others = desired("mysql").columns.filter(c => c.name !== "slug");
    expect(others.every(c => c.collation === undefined)).toBe(true);
  });

  it("is stated on an author's own slug column too", () => {
    const table = buildDesiredTableFromFields(
      "dc_posts",
      [{ name: "slug", type: "text", required: true, unique: true }],
      "mysql",
      { builtBy: "codeFirst" }
    );
    expect(slugOf(table)?.collation).toBe("utf8mb4_bin");
  });

  it("moves a live slug that compares otherwise, and nothing else", () => {
    const want = desired("mysql");
    const live: TableSpec = {
      ...want,
      columns: want.columns.map(column => ({
        ...column,
        collation:
          column.type.startsWith("varchar") || column.type === "text"
            ? "utf8mb4_0900_ai_ci"
            : undefined,
      })),
    };
    const ops = diffSnapshots({ tables: [live] }, { tables: [want] });
    expect(ops).toEqual([
      expect.objectContaining({
        type: "change_column_collation",
        tableName: "dc_pages",
        columnName: "slug",
        fromCollation: "utf8mb4_0900_ai_ci",
        toCollation: "utf8mb4_bin",
      }),
    ]);
  });

  it("plans nothing once the live slug compares exactly, or where a side states none", () => {
    const want = desired("mysql");
    const live: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, collation: "utf8mb4_bin" }
          : column
      ),
    };
    expect(diffSnapshots({ tables: [live] }, { tables: [want] })).toEqual([]);
    const noneRecorded: TableSpec = {
      ...want,
      columns: want.columns.map(({ collation: _dropped, ...column }) => column),
    };
    expect(
      diffSnapshots({ tables: [noneRecorded] }, { tables: [want] })
    ).toEqual([]);
  });

  it("restates the whole column with the collation on MySQL", () => {
    const want = desired("mysql");
    const [op] = diffSnapshots(
      {
        tables: [
          {
            ...want,
            columns: want.columns.map(column =>
              column.name === "slug"
                ? { ...column, collation: "utf8mb4_0900_ai_ci" }
                : column
            ),
          },
        ],
      },
      { tables: [want] }
    );
    expect(generateSQL(op, "mysql")).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) COLLATE utf8mb4_bin NOT NULL"
    );
  });

  it("restates the live column, changing only its collation, ahead of every other change to it", () => {
    const want = desired("mysql");
    // A slug made nullable and narrower by an earlier release, under the
    // default collation: the collation must not bring the NOT NULL or the
    // type ahead of the steps that decide them.
    const live: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? {
              ...column,
              type: "varchar(191)",
              nullable: true,
              collation: "utf8mb4_0900_ai_ci",
            }
          : column
      ),
    };
    const ops = diffSnapshots({ tables: [live] }, { tables: [want] });
    const kinds = ops.map(op => op.type);
    expect(kinds).toEqual([
      "change_column_collation",
      "change_column_type",
      "change_column_nullable",
    ]);
    const [collation] = ops;
    expect(generateSQL(collation, "mysql")).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(191) COLLATE utf8mb4_bin"
    );
  });

  it("is kept when the column's type changes on MySQL", () => {
    const want = desired("mysql");
    const narrower: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, type: "varchar(191)", collation: "utf8mb4_bin" }
          : column
      ),
    };
    const ops = diffSnapshots({ tables: [narrower] }, { tables: [want] });
    const change = ops.find(op => op.type === "change_column_type");
    expect(change).toBeDefined();
    expect(change && generateSQL(change, "mysql")).toContain(
      "varchar(255) COLLATE utf8mb4_bin"
    );

    // And its DOWN returns the column to the collation it had.
    const [down] = buildInverseOperations(ops, { tables: [narrower] });
    expect(generateSQL(down, "mysql")).toContain(
      "varchar(191) COLLATE utf8mb4_bin"
    );
  });

  it("is written into a table created new, by the pipeline and by the Schema Builder", () => {
    const [create] = diffSnapshots(
      { tables: [] },
      { tables: [desired("mysql")] }
    );
    expect(generateSQL(create, "mysql")).toContain(
      "`slug` varchar(255) COLLATE utf8mb4_bin NOT NULL"
    );
    const [pgCreate] = diffSnapshots(
      { tables: [] },
      { tables: [desired("postgresql")] }
    );
    expect(generateSQL(pgCreate, "postgresql")).not.toContain("COLLATE");
    const slug = getSystemColumnDescriptors("mysql", {
      hasTitleField: false,
      hasSlugField: false,
      hasStatus: false,
      isSingle: false,
    }).find(column => column.name === "slug");
    expect(slug && renderSystemColumnSql(slug, name => `\`${name}\``)).toBe(
      "`slug` varchar(255) COLLATE utf8mb4_bin NOT NULL"
    );
  });

  it("leaves a record-only snapshot as it found the collations, so the next file still moves the slug", () => {
    const want = desired("mysql");
    const old: TableSpec = {
      ...want,
      columns: want.columns.map(({ collation: _dropped, ...column }) => column),
    };
    // What a record run writes: the desired schema, minus collations the
    // snapshot it starts from never recorded.
    const recorded = withoutUnrecordedCollations(
      { tables: [want] },
      { tables: [old] }
    );
    expect(diffSnapshots({ tables: [old] }, recorded)).toEqual([]);
    // The next ordinary file, from that record, plans the change.
    const next = diffSnapshots(
      withUnrecordedCollations(recorded, { tables: [want] }),
      { tables: [want] }
    );
    expect(next.map(op => op.type)).toEqual(["change_column_collation"]);
  });

  it("reaches an installation whose snapshot predates collations, with a DOWN back to the table's default", () => {
    const want = desired("mysql");
    const old: TableSpec = {
      ...want,
      columns: want.columns.map(({ collation: _dropped, ...column }) => column),
    };
    const ops = diffSnapshots(
      withUnrecordedCollations({ tables: [old] }, { tables: [want] }),
      { tables: [want] }
    );
    expect(ops).toEqual([
      expect.objectContaining({
        type: "change_column_collation",
        columnName: "slug",
        fromCollation: "",
        toCollation: "utf8mb4_bin",
      }),
    ]);
    const [down] = buildInverseOperations(ops, { tables: [old] });
    expect(generateSQL(down, "mysql")).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) NOT NULL"
    );
  });
});
