/**
 * What turning translation off asks first: whether a language's status differs from its entry's, by
 * the one condition for that (`statusesDiffer`), on each database.
 */
import { sql, type SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { PgDialect } from "drizzle-orm/pg-core";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import { statusesDiffer } from "../../../../lib/exact-status";
import { assertLanguageStatesAgreeWithEntry } from "../language-states-agree";

vi.mock("../companion-io", async importOriginal => ({
  ...(await importOriginal<object>()),
  companionHasStatusColumn: () => Promise.resolve(true),
}));

const entity = {
  kind: "collection",
  slug: "posts",
  tableName: "dc_posts",
} as const;

describe("assertLanguageStatesAgreeWithEntry", () => {
  it.each([
    ["postgresql", new PgDialect()],
    ["mysql", new MySqlDialect()],
    ["sqlite", new SQLiteDialect()],
  ] as const)("asks by statusesDiffer on %s", async (dialect, renderer) => {
    const asked: SQL[] = [];
    const adapterFinding = (n: number) =>
      ({
        dialect,
        tableExists: () => Promise.resolve(true),
        queryStatement: (statement: SQL) => {
          asked.push(statement);
          return Promise.resolve([{ n }]);
        },
      }) as unknown as Parameters<typeof assertLanguageStatesAgreeWithEntry>[0];

    await assertLanguageStatesAgreeWithEntry(adapterFinding(0), entity);
    const condition = statusesDiffer(
      sql`${sql.identifier("dc_posts_locales")}.${sql.identifier("_status")}`,
      sql`${sql.identifier("dc_posts")}.${sql.identifier("status")}`,
      dialect
    );
    expect(renderer.sqlToQuery(asked[0] as SQL).sql).toContain(
      renderer.sqlToQuery(condition).sql
    );
    await expect(
      assertLanguageStatesAgreeWithEntry(adapterFinding(2), entity)
    ).rejects.toSatisfy(
      error => NextlyError.is(error) && error.statusCode === 409
    );
  });
});
