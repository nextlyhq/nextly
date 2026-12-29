/**
 * Which sorted reads join their rows to their keys, by the SQL the driver is
 * handed: one of a table that holds JSON, on a server that sorts JSON in
 * memory. Every other read is held to its exact text.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { json, mysqlTable, primaryKey, varchar } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { describe, expect, it } from "vitest";

import {
  runReadsInTransaction,
  type ReadingAdapter,
} from "../read-transaction-scope";
import { sortedByKeys } from "../sorted-by-keys";

const pages = mysqlTable("pages", {
  id: varchar("id", { length: 36 }).primaryKey(),
  title: varchar("title", { length: 255 }),
  layout: json("layout"),
});
const plainRows = mysqlTable("plain_rows", {
  id: varchar("id", { length: 36 }).primaryKey(),
  title: varchar("title", { length: 255 }),
});
const twoKeys = mysqlTable(
  "two_keys",
  {
    a: varchar("a", { length: 36 }).notNull(),
    b: varchar("b", { length: 36 }).notNull(),
    layout: json("layout"),
  },
  table => [primaryKey({ columns: [table.a, table.b] })]
);

const db = drizzle({ client: { config: {} } as never });
const adapter = (sortsJsonInMemory: boolean | undefined): ReadingAdapter =>
  ({
    transactionOpenInFlow: () => true,
    getCapabilities: () => ({ dialect: "mysql", sortsJsonInMemory }),
  }) as unknown as ReadingAdapter;

const sqlOf = (query: unknown): string =>
  (query as { toSQL(): { sql: string } }).toSQL().sql;

const joined = (sortsJson: boolean | undefined, table: unknown = pages) =>
  sortedByKeys(
    db.select().from(table as typeof pages),
    db,
    table,
    adapter(sortsJson)
  );

describe("a sorted read whose rows are joined to their keys", () => {
  it("filters, sorts and pages the table by its own name, and takes the rows from the second", () => {
    const read = joined(true)
      .where(
        and(
          eq(pages.title, "x"),
          sql`exists (select 1 from ${sql.identifier("tr")} where ${sql.identifier("_parent")} = ${pages.id})`
        )
      )
      .orderBy(sql`${pages.title} is null`, desc(pages.title), asc(pages.id))
      .limit(10)
      .offset(20);
    expect(sqlOf(read)).toBe(
      "select `nx_sorted_rows`.`id`, `nx_sorted_rows`.`title`, `nx_sorted_rows`.`layout` from `pages` left join `pages` `nx_sorted_rows` on `nx_sorted_rows`.`id` = `pages`.`id` where ((`pages`.`title` = ?) and (exists (select 1 from `tr` where `_parent` = `pages`.`id`))) order by `pages`.`title` is null, `pages`.`title` desc, `pages`.`id` asc limit ? offset ?"
    );
  });
});

describe("a read that stays as it is", () => {
  const ALL = "select `id`, `title`, `layout` from `pages`";

  it.each([
    ["on a server that sorts JSON of any size", false],
    ["on one that isn't known yet", undefined],
  ])("%s", (_, sortsJson) => {
    expect(sqlOf(joined(sortsJson))).toBe(ALL);
  });

  it("of a table with no JSON", () => {
    expect(sqlOf(joined(true, plainRows))).toBe(
      "select `id`, `title` from `plain_rows`"
    );
  });

  it("of a table whose key is two columns", () => {
    expect(sqlOf(joined(true, twoKeys))).toBe(
      "select `a`, `b`, `layout` from `two_keys`"
    );
  });

  it("that locks its rows, inside a transaction its reads are routed to", async () => {
    const inside = (lock: "share" | "none") =>
      runReadsInTransaction({} as never, async () => sqlOf(joined(true)), lock);
    expect(await inside("share")).toBe(ALL);
    // The control: the same read there without a lock is joined.
    expect(await inside("none")).toContain("left join");
  });
});
