/**
 * How a lifecycle status is compared in SQL, on each database, and that every condition on one is
 * written that way: rendered to the statement and the parameters the database receives.
 */
import { sql, type SQL } from "drizzle-orm";
import { MySqlDialect, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { PgDialect } from "drizzle-orm/pg-core";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";

import { prepareFilterCondition } from "../../domains/collections/query/filter-condition";
import {
  buildLocalizedOrderExpr,
  buildTranslationStatusCondition,
} from "../../domains/i18n/companion-join";
import { publishedInLanguageCondition } from "../../domains/i18n/read-in-language";
import type { CompanionSchema } from "../../domains/i18n/runtime/companion-io";
import { partLiveCondition } from "../../domains/versions/part-liveness";
import { buildDrizzleCondition } from "../../services/collections/drizzle-condition";
import { buildWhereClause } from "../../services/collections/query-operators";
import { statusesDiffer, statusIs } from "../exact-status";
import { statusCondition } from "../status-condition";

const posts = mysqlTable("dc_posts", {
  id: varchar("id", { length: 36 }).primaryKey(),
  status: varchar("status", { length: 20 }),
  title: varchar("title", { length: 255 }),
});

const onMysql = (condition: unknown) => {
  if (condition === undefined) throw new Error("no condition");
  return new MySqlDialect().sqlToQuery(condition as SQL);
};

describe("statusIs", () => {
  const column = sql.identifier("status");
  const plain = [
    ["postgresql", new PgDialect()],
    ["sqlite", new SQLiteDialect()],
  ] as const;

  it.each(plain)("is the plain comparison on %s", (name, dialect) => {
    const one = dialect.sqlToQuery(
      statusIs(sql`${column}`, ["published"], name)
    );
    expect(one.sql).toMatch(/^"status" = (\$1|\?)$/);
    expect(one.params).toEqual(["published"]);
    const two = dialect.sqlToQuery(statusIs(sql`${column}`, ["a", "b"], name));
    expect(two.sql).toMatch(/^"status" in \((\$1, \$2|\?, \?)\)$/);
    expect(two.params).toEqual(["a", "b"]);
  });

  it("compares the bytes beside the plain comparison on MySQL", () => {
    const one = onMysql(statusIs(posts.status, ["published"], "mysql"));
    expect(one.sql).toBe(
      "(`dc_posts`.`status` = ? AND CAST(CONVERT(`dc_posts`.`status` USING utf8mb4) AS BINARY) = CAST(CONVERT(? USING utf8mb4) AS BINARY))"
    );
    expect(one.params).toEqual(["published", "published"]);
    const two = onMysql(statusIs(posts.status, ["a", "b"], "mysql"));
    expect(two.sql).toBe(
      "(`dc_posts`.`status` in (?, ?) AND CAST(CONVERT(`dc_posts`.`status` USING utf8mb4) AS BINARY) IN (CAST(CONVERT(? USING utf8mb4) AS BINARY), CAST(CONVERT(? USING utf8mb4) AS BINARY)))"
    );
    expect(two.params).toEqual(["a", "b", "a", "b"]);
  });

  it.each(["postgresql", "mysql", "sqlite"] as const)(
    "matches no row for no states on %s",
    dialect => {
      expect(onMysql(statusIs(posts.status, [], dialect)).sql).toBe("1 = 0");
    }
  );
});

describe("statusesDiffer", () => {
  const other = sql`${sql.identifier("_status")}`;

  it("compares the two columns, by their bytes on MySQL", () => {
    expect(
      new PgDialect().sqlToQuery(
        statusesDiffer(sql`${sql.identifier("status")}`, other, "postgresql")
      ).sql
    ).toBe('"status" <> "_status"');
    expect(onMysql(statusesDiffer(posts.status, other, "mysql")).sql).toBe(
      "CAST(CONVERT(`dc_posts`.`status` USING utf8mb4) AS BINARY) <> CAST(CONVERT(`_status` USING utf8mb4) AS BINARY)"
    );
  });
});

describe("a condition on a lifecycle status, on MySQL", () => {
  const companion = {
    companionTableName: "dc_posts_locales",
    localizedFields: [{ name: "title", column: "title" }],
    hasStatus: true,
  } as unknown as CompanionSchema;
  const dialect = "mysql" as const;
  const ofRow = "CAST(CONVERT(`dc_posts`.`status` USING utf8mb4) AS BINARY)";
  const ofLanguage =
    "CAST(CONVERT(`dc_posts_locales`.`_status` USING utf8mb4) AS BINARY)";
  const where = (filter: object, lifecycle?: boolean) =>
    onMysql(
      buildDrizzleCondition(
        buildWhereClause(filter as never),
        posts,
        dialect,
        null,
        undefined,
        undefined,
        lifecycle
      )
    ).sql;

  it("is exact on a read's own bound", () => {
    const { sql: text } = onMysql(
      statusCondition({
        filter: { values: ["published"], isPublicRead: true },
        statusColumn: posts.status,
        idColumn: posts.id,
        decisions: { reveal: [], hide: [] },
        dialect,
      })
    );
    expect(text).toContain(ofRow);
  });

  it("is exact on a language's status", () => {
    const base = {
      companionTableName: "dc_posts_locales",
      mainIdColumn: posts.id,
      dialect,
    };
    for (const condition of [
      publishedInLanguageCondition({
        companion,
        statusFilter: { values: ["published"], isPublicRead: true },
        localeChain: ["de"],
        mainIdColumn: posts.id,
        dialect,
      }),
      buildLocalizedOrderExpr({
        ...base,
        column: "title",
        localeChain: ["de"],
        statusValues: ["published"],
      }),
      buildTranslationStatusCondition({
        ...base,
        localizedColumns: ["title"],
        hasStatus: true,
        defaultLocale: "en",
        filter: { locale: "de", state: "published" },
      }),
    ]) {
      expect(onMysql(condition).sql).toContain(ofLanguage);
    }
  });

  it("is exact on both where a part is asked whether it is live", () => {
    const language = (name: string) =>
      sql`${sql.identifier("dc_posts_locales")}.${sql.identifier(name)}`;
    const { sql: text } = onMysql(
      partLiveCondition({
        lifecycle: true,
        part: "de",
        defaultLocale: "en",
        id: posts.id,
        status: posts.status,
        perLanguageStatus: true,
        languages: {
          table: sql.identifier("dc_posts_locales"),
          parent: language("_parent"),
          locale: language("_locale"),
          status: language("_status"),
        },
        decisions: { reveal: [], hide: [] },
        dialect,
      })
    );
    expect(text).toContain(ofRow);
    expect(text).toContain(ofLanguage);
  });

  it("is exact on a filter that asks for the whole value", () => {
    for (const filter of [
      { status: { equals: "published" } },
      { status: { in: ["published", "draft"] } },
      { and: [{ status: { equals: "published" } }] },
    ]) {
      expect(where(filter, true)).toContain(ofRow);
    }
    for (const filter of [
      { status: { not_equals: "published" } },
      { status: { not_in: ["published", "draft"] } },
    ]) {
      const text = where(filter, true);
      expect(text).toContain(ofRow);
      expect(text).toMatch(/^not \(/);
    }
  });

  it("is exact on a filter of a collection with the lifecycle, and on no other's", async () => {
    const built = async (status: boolean) => {
      const prepared = await prepareFilterCondition(
        {
          collectionName: "posts",
          filter: { status: { equals: "published" } },
        },
        {
          getCollection: () => Promise.resolve({ status, fields: [] }),
          adapter: { dialect } as never,
        }
      );
      return onMysql(prepared.condition(posts as never, null)).sql;
    };
    expect(await built(true)).toContain(ofRow);
    expect(await built(false)).toBe("`dc_posts`.`status` = ?");
  });

  it("CONTROL: leaves every other filter as it is", () => {
    expect(where({ status: { contains: "pub" } }, true)).not.toContain(ofRow);
    expect(where({ title: { equals: "published" } }, true)).not.toContain(
      "BINARY"
    );
    // Without the lifecycle, `status` is a field of the author's own.
    expect(where({ status: { equals: "published" } }, false)).toBe(
      "`dc_posts`.`status` = ?"
    );
  });
});
