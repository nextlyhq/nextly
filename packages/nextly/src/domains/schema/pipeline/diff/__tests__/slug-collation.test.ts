/**
 * A MySQL `slug` column compares exactly (`utf8mb4_0900_bin`, binary and NO
 * PAD), as PostgreSQL and SQLite compare text, so two addresses that differ
 * only in accent marks, case or a trailing space are two addresses. MySQL's
 * default collation (`utf8mb4_0900_ai_ci`) ignores accents and case, and its
 * unique index refused `cafe` beside `café`; `utf8mb4_bin` ignores trailing
 * spaces, and its unique index refuses `tail ` beside `tail`. A server that
 * names its exact collation otherwise (MariaDB's `utf8mb4_nopad_bin`) has the
 * slug declared with that name, everywhere a slug column is written.
 *
 * What separates a correct pipeline from a plausible broken one: the desired
 * table states the collation on MySQL alone; the diff moves a live slug that
 * compares otherwise and leaves every other column, and a side that states
 * none, alone; the statement restates the whole column with the collation;
 * a table created new has it from the start; and an installation whose
 * snapshot predates collations gets the change in its first migration file,
 * with a DOWN that puts the table's default back.
 */
import { afterEach, describe, expect, it } from "vitest";

import { useServerCollation } from "../../../../../lib/system-columns";
import { receivingColumnDefinition } from "../../../../i18n/migration/carried-definition";
import type { LocalizedColumnSpec } from "../../../../i18n/migration/types";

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

/** A MySQL server's adapter, reporting `exactCollation` (or nothing, before it connects). */
const serverReporting = (
  exactCollation: { name: string; padsTrailingSpaces: boolean } | undefined
) => ({
  getCapabilities: () => ({
    dialect: "mysql",
    ...(exactCollation === undefined ? {} : { exactCollation }),
  }),
});

describe("the slug column's collation", () => {
  afterEach(() => {
    useServerCollation(serverReporting(undefined));
  });

  it("is stated exactly, without padding, on MySQL, and nowhere else", () => {
    expect(slugOf(desired("mysql"))?.collation).toBe("utf8mb4_0900_bin");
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
    expect(slugOf(table)?.collation).toBe("utf8mb4_0900_bin");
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
        toCollation: "utf8mb4_0900_bin",
      }),
    ]);
  });

  it("moves a live slug an earlier release made utf8mb4_bin, which pads trailing spaces", () => {
    const want = desired("mysql");
    const live: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, collation: "utf8mb4_bin" }
          : column
      ),
    };
    const ops = diffSnapshots({ tables: [live] }, { tables: [want] });
    expect(ops).toEqual([
      expect.objectContaining({
        type: "change_column_collation",
        columnName: "slug",
        fromCollation: "utf8mb4_bin",
        toCollation: "utf8mb4_0900_bin",
      }),
    ]);
    expect(generateSQL(ops[0], "mysql")).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) COLLATE utf8mb4_0900_bin NOT NULL"
    );
  });

  it("plans nothing once the live slug compares exactly, or where a side states none", () => {
    const want = desired("mysql");
    const live: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, collation: "utf8mb4_0900_bin" }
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
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) COLLATE utf8mb4_0900_bin NOT NULL"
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
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(191) COLLATE utf8mb4_0900_bin"
    );
  });

  it("never makes NOT NULL a slug that is becoming nullable, so a database a development start already moved keeps its NULLs", () => {
    // An earlier release's slug, NOT NULL under the default collation, that
    // this release makes nullable and exact. A development start applies the
    // schema before the file runs, so the column the file meets may already
    // be nullable and hold NULLs: a collation step restating NOT NULL would
    // stop the file there in strict mode and write '' for them otherwise.
    const want = desired("mysql");
    const nullableWant: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug" ? { ...column, nullable: true } : column
      ),
    };
    const old: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, nullable: false, collation: "utf8mb4_0900_ai_ci" }
          : column
      ),
    };
    const ops = diffSnapshots({ tables: [old] }, { tables: [nullableWant] });
    expect(ops.map(op => op.type)).toEqual([
      "change_column_collation",
      "change_column_nullable",
    ]);
    const [collation] = ops;
    const statement = generateSQL(collation, "mysql");
    // A MySQL column definition without NOT NULL is nullable.
    expect(statement).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) COLLATE utf8mb4_0900_bin"
    );
    expect(statement).not.toContain("NOT NULL");

    // Its DOWN runs after the NOT NULL is put back, and restates it.
    const down = buildInverseOperations(ops, { tables: [old] });
    expect(down.map(op => op.type)).toEqual([
      "change_column_nullable",
      "change_column_collation",
    ]);
    expect(generateSQL(down[1], "mysql")).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) COLLATE utf8mb4_0900_ai_ci NOT NULL"
    );
  });

  it("still makes NOT NULL a slug the schema wants NOT NULL, in its own step after the collation", () => {
    const want = desired("mysql");
    const live: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, nullable: true, collation: "utf8mb4_0900_ai_ci" }
          : column
      ),
    };
    const ops = diffSnapshots({ tables: [live] }, { tables: [want] });
    expect(ops).toEqual([
      expect.objectContaining({ type: "change_column_collation" }),
      expect.objectContaining({
        type: "change_column_nullable",
        columnName: "slug",
        fromNullable: true,
        toNullable: false,
      }),
    ]);
    // And a slug NOT NULL on both sides is restated NOT NULL with its collation.
    const required: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, collation: "utf8mb4_0900_ai_ci" }
          : column
      ),
    };
    const [restated] = diffSnapshots(
      { tables: [required] },
      { tables: [want] }
    );
    expect(generateSQL(restated, "mysql")).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) COLLATE utf8mb4_0900_bin NOT NULL"
    );
  });

  it("plans the same nullability change, and no collation step, on PostgreSQL and SQLite", () => {
    for (const dialect of ["postgresql", "sqlite"] as const) {
      const want = desired(dialect);
      const nullableWant: TableSpec = {
        ...want,
        columns: want.columns.map(column =>
          column.name === "slug" ? { ...column, nullable: true } : column
        ),
      };
      expect(
        diffSnapshots({ tables: [want] }, { tables: [nullableWant] }).map(
          op => op.type
        ),
        dialect
      ).toEqual(["change_column_nullable"]);
    }
  });

  it("keeps a primary key's nullability in the collation step, which no ALTER may relax", () => {
    const key = (nullable: boolean, collation: string): TableSpec => ({
      name: "dc_codes",
      columns: [
        {
          name: "code",
          type: "varchar(64)",
          nullable,
          primaryKey: true,
          collation,
        },
      ],
    });
    const [op] = diffSnapshots(
      { tables: [key(false, "utf8mb4_0900_ai_ci")] },
      { tables: [key(true, "utf8mb4_0900_bin")] }
    );
    expect(op.type).toBe("change_column_collation");
    expect(generateSQL(op, "mysql")).toContain("NOT NULL");
  });

  it("plans no collation statement for a slug that already compares exactly, whatever its nullability does", () => {
    const want = desired("mysql");
    const exactButRequired: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, nullable: false, collation: "utf8mb4_0900_bin" }
          : column
      ),
    };
    const nullableWant: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug" ? { ...column, nullable: true } : column
      ),
    };
    expect(
      diffSnapshots(
        { tables: [exactButRequired] },
        { tables: [nullableWant] }
      ).map(op => op.type)
    ).toEqual(["change_column_nullable"]);
  });

  it("is kept when the column's type changes on MySQL", () => {
    const want = desired("mysql");
    const narrower: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, type: "varchar(191)", collation: "utf8mb4_0900_bin" }
          : column
      ),
    };
    const ops = diffSnapshots({ tables: [narrower] }, { tables: [want] });
    const change = ops.find(op => op.type === "change_column_type");
    expect(change).toBeDefined();
    expect(change && generateSQL(change, "mysql")).toContain(
      "varchar(255) COLLATE utf8mb4_0900_bin"
    );

    // And its DOWN returns the column to the collation it had.
    const [down] = buildInverseOperations(ops, { tables: [narrower] });
    expect(generateSQL(down, "mysql")).toContain(
      "varchar(191) COLLATE utf8mb4_0900_bin"
    );
  });

  it("is written into a table created new, by the pipeline and by the Schema Builder", () => {
    const [create] = diffSnapshots(
      { tables: [] },
      { tables: [desired("mysql")] }
    );
    expect(generateSQL(create, "mysql")).toContain(
      "`slug` varchar(255) COLLATE utf8mb4_0900_bin NOT NULL"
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
      "`slug` varchar(255) COLLATE utf8mb4_0900_bin NOT NULL"
    );
  });

  it("follows the server's own name for it: MariaDB's, in every place a slug column is written", () => {
    useServerCollation(
      serverReporting({ name: "utf8mb4_nopad_bin", padsTrailingSpaces: false })
    );
    const want = desired("mysql");
    expect(slugOf(want)?.collation).toBe("utf8mb4_nopad_bin");
    const [create] = diffSnapshots({ tables: [] }, { tables: [want] });
    expect(generateSQL(create, "mysql")).toContain(
      "`slug` varchar(255) COLLATE utf8mb4_nopad_bin NOT NULL"
    );
    const slug = getSystemColumnDescriptors("mysql", {
      hasTitleField: false,
      hasSlugField: false,
      hasStatus: false,
      isSingle: false,
    }).find(column => column.name === "slug");
    expect(slug?.collation).toBe("utf8mb4_nopad_bin");
    const translated: LocalizedColumnSpec = { name: "slug", kind: "text" };
    expect(receivingColumnDefinition(translated, "mysql")).toContain(
      "COLLATE utf8mb4_nopad_bin"
    );
    // A slug the server already compares by its own name is left alone.
    const live: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, collation: "utf8mb4_nopad_bin" }
          : column
      ),
    };
    expect(diffSnapshots({ tables: [live] }, { tables: [want] })).toEqual([]);
  });

  it("reads MySQL's and MariaDB's exact NO PAD collations of one set as one, and a padding one as another", () => {
    // A MariaDB column (or a file snapshot) against MySQL's name: one
    // comparison under two names, so no move and no drift either way.
    const want = desired("mysql");
    const withSlug = (collation: string): TableSpec => ({
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug" ? { ...column, collation } : column
      ),
    });
    expect(
      diffSnapshots(
        { tables: [withSlug("utf8mb4_nopad_bin")] },
        { tables: [want] }
      )
    ).toEqual([]);
    expect(
      diffSnapshots(
        { tables: [want] },
        { tables: [withSlug("utf8mb4_nopad_bin")] }
      )
    ).toEqual([]);
    // Not across sets, and not with the one that pads.
    expect(
      diffSnapshots(
        { tables: [withSlug("latin1_nopad_bin")] },
        { tables: [want] }
      ).map(op => op.type)
    ).toEqual(["change_column_collation"]);
    expect(
      diffSnapshots(
        { tables: [withSlug("utf8mb4_bin")] },
        { tables: [withSlug("utf8mb4_nopad_bin")] }
      ).map(op => op.type)
    ).toEqual(["change_column_collation"]);
  });

  it("is MySQL's own name before the server has answered, and after one of another dialect", () => {
    useServerCollation(serverReporting(undefined));
    expect(slugOf(desired("mysql"))?.collation).toBe("utf8mb4_0900_bin");
    useServerCollation({
      getCapabilities: () => ({
        dialect: "postgresql",
        exactCollation: { name: "C", padsTrailingSpaces: false },
      }),
    });
    expect(slugOf(desired("mysql"))?.collation).toBe("utf8mb4_0900_bin");
  });

  it("is utf8mb4_bin on a server with nothing better, as that server reports", () => {
    useServerCollation(
      serverReporting({ name: "utf8mb4_bin", padsTrailingSpaces: true })
    );
    expect(slugOf(desired("mysql"))?.collation).toBe("utf8mb4_bin");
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
        toCollation: "utf8mb4_0900_bin",
      }),
    ]);
    const [down] = buildInverseOperations(ops, { tables: [old] });
    expect(generateSQL(down, "mysql")).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) NOT NULL"
    );
  });

  it("reaches an installation whose snapshot recorded utf8mb4_bin once, with a DOWN back to it", () => {
    const want = desired("mysql");
    // What an earlier release's migrate:create recorded for the slug.
    const recorded: TableSpec = {
      ...want,
      columns: want.columns.map(column =>
        column.name === "slug"
          ? { ...column, collation: "utf8mb4_bin" }
          : column
      ),
    };
    const ops = diffSnapshots(
      withUnrecordedCollations({ tables: [recorded] }, { tables: [want] }),
      { tables: [want] }
    );
    expect(ops).toEqual([
      expect.objectContaining({
        type: "change_column_collation",
        columnName: "slug",
        fromCollation: "utf8mb4_bin",
        toCollation: "utf8mb4_0900_bin",
      }),
    ]);
    expect(generateSQL(ops[0], "mysql")).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) COLLATE utf8mb4_0900_bin NOT NULL"
    );
    const [down] = buildInverseOperations(ops, { tables: [recorded] });
    expect(generateSQL(down, "mysql")).toBe(
      "ALTER TABLE `dc_pages` MODIFY COLUMN `slug` varchar(255) COLLATE utf8mb4_bin NOT NULL"
    );
    // The file's snapshot records the new collation, so the next file plans nothing.
    expect(
      diffSnapshots(
        withUnrecordedCollations({ tables: [want] }, { tables: [want] }),
        { tables: [want] }
      )
    ).toEqual([]);
  });
});
