/**
 * The check a MySQL collation change meets before any statement runs: each
 * unique index over the column is asked which of its keys repeat once the
 * column compares by the new collation, and any that do refuse the apply,
 * naming the stored values.
 *
 * What separates a correct check from a plausible broken one: the grouping is
 * the index's whole key (a slug unique within a parent groups by the parent
 * too), the changing column alone is read under the new collation, rows with a
 * NULL in the key are left out (a unique index never holds two NULLs equal),
 * names are the ones the table and column have before the apply's renames,
 * an index with an expression part is not restated, and the refusal quotes the
 * values so a trailing space shows. Run on MySQL against real data in
 * `slug-collation-mysql.integration.test.ts`.
 */
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import type { ChangeColumnCollationOp, Operation } from "../../diff/types";
import { assertCollationsKeepValuesApart } from "../collation-keeps-values-apart";

const mysql = new MySqlDialect();

const hex = (value: string) => Buffer.from(value, "utf8").toString("hex");

/** A database answering the check's two reads from `indexes` and `repeats`. */
function database(
  indexes: Array<{ indexName: string; columnName: string | null }>,
  repeats: Array<{ total: number; rows: number; first: string; last: string }>
) {
  const asked: Array<{ sql: string; params: unknown[] }> = [];
  return {
    asked,
    execute: vi.fn((query: SQL) => {
      const { sql, params } = mysql.sqlToQuery(query);
      asked.push({ sql, params });
      if (sql.includes("information_schema.STATISTICS")) {
        return Promise.resolve([indexes, []]);
      }
      if (sql.includes("information_schema.TABLES")) {
        return Promise.resolve([[{ name: "utf8mb4_0900_ai_ci" }], []]);
      }
      return Promise.resolve([repeats, []]);
    }),
  };
}

const toExact = (
  overrides: Partial<ChangeColumnCollationOp> = {}
): ChangeColumnCollationOp => ({
  type: "change_column_collation",
  tableName: "dc_pages",
  columnName: "slug",
  column: { name: "slug", type: "varchar(255)", nullable: false },
  fromCollation: "utf8mb4_0900_ai_ci",
  toCollation: "utf8mb4_bin",
  ...overrides,
});

describe("a MySQL collation change that would make stored values one", () => {
  it("groups by the index's whole key, the changing column under the new collation, without NULLs", async () => {
    const db = database(
      [
        { indexName: "PRIMARY", columnName: "id" },
        { indexName: "idx_pages_parent_slug", columnName: "parent_id" },
        { indexName: "idx_pages_parent_slug", columnName: "slug" },
      ],
      []
    );
    await assertCollationsKeepValuesApart(db, [toExact()], "mysql");
    const grouped = db.asked.filter(q => q.sql.includes("GROUP BY"));
    // The primary key does not cover the slug, so only the one index is asked.
    expect(grouped).toHaveLength(1);
    const [query] = grouped;
    expect(query.sql).toContain(
      "GROUP BY `parent_id`, CONVERT(`slug` USING utf8mb4) COLLATE utf8mb4_bin"
    );
    expect(query.sql).toContain(
      "WHERE `parent_id` IS NOT NULL AND `slug` IS NOT NULL"
    );
    expect(query.sql).toContain("FROM `dc_pages`");
  });

  it("refuses, quoting the values so a trailing space shows, and counting the rest", async () => {
    const db = database(
      [{ indexName: "idx_pages_slug", columnName: "slug" }],
      [{ total: 7, rows: 2, first: hex("tail"), last: hex("tail ") }]
    );
    const refusal = await assertCollationsKeepValuesApart(
      db,
      [toExact()],
      "mysql"
    ).catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      publicData: {
        errors: [
          expect.objectContaining({
            code: "COLLATION_WOULD_MERGE_VALUES",
            path: "schema.dc_pages.slug",
            message: expect.stringContaining(
              '"tail" and "tail ", and 6 more. Nothing has been changed.'
            ),
          }),
        ],
      },
    });
  });

  it("asks under the names the table and column have before the apply's renames", async () => {
    const db = database([{ indexName: "idx", columnName: "address" }], []);
    const ops: Operation[] = [
      { type: "rename_table", fromName: "dc_old_pages", toName: "dc_pages" },
      {
        type: "rename_column",
        tableName: "dc_pages",
        fromColumn: "address",
        toColumn: "slug",
        fromType: "varchar(255)",
        toType: "varchar(255)",
      },
      toExact(),
    ];
    await assertCollationsKeepValuesApart(db, ops, "mysql");
    expect(db.asked[0].params).toContain("dc_old_pages");
    const grouped = db.asked.find(q => q.sql.includes("GROUP BY"));
    expect(grouped?.sql).toContain("FROM `dc_old_pages`");
    expect(grouped?.sql).toContain("CONVERT(`address` USING utf8mb4)");
  });

  it("leaves out an index with an expression part, and asks nothing on another dialect", async () => {
    const db = database(
      [
        { indexName: "idx_expr", columnName: "slug" },
        { indexName: "idx_expr", columnName: null },
      ],
      []
    );
    await assertCollationsKeepValuesApart(db, [toExact()], "mysql");
    expect(db.asked.some(q => q.sql.includes("GROUP BY"))).toBe(false);

    const other = database([], []);
    await assertCollationsKeepValuesApart(other, [toExact()], "postgresql");
    expect(other.execute).not.toHaveBeenCalled();
  });

  it("reads a change back to the table's default as the table's collation", async () => {
    const db = database([{ indexName: "idx", columnName: "slug" }], []);
    await assertCollationsKeepValuesApart(
      db,
      [toExact({ fromCollation: "utf8mb4_bin", toCollation: "" })],
      "mysql"
    );
    const grouped = db.asked.find(q => q.sql.includes("GROUP BY"));
    expect(grouped?.sql).toContain("COLLATE utf8mb4_0900_ai_ci");
  });

  it("never writes a collation name that is not one into the statement", async () => {
    const db = database([{ indexName: "idx", columnName: "slug" }], []);
    await assertCollationsKeepValuesApart(
      db,
      [toExact({ toCollation: "utf8mb4_bin; DROP TABLE x" })],
      "mysql"
    );
    expect(db.asked.some(q => q.sql.includes("GROUP BY"))).toBe(false);
  });
});
