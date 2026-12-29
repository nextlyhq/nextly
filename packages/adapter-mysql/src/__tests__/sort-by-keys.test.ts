/**
 * Which reads sort their rows' keys apart from the rows, by the SQL the driver
 * is handed: an ordered read that takes a JSON column on MySQL itself, and no
 * other. Every other read is held to its exact text.
 */
import {
  bigint,
  json,
  mysqlTable,
  text,
  varchar,
} from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { describe, expect, it } from "vitest";

import type { SelectOptions } from "@nextlyhq/adapter-drizzle/types";

import { createMySqlAdapter } from "../index";

const things = mysqlTable("things", {
  id: varchar("id", { length: 36 }).primaryKey(),
  title: varchar("title", { length: 255 }),
  body: text("body"),
  data: json("data"),
});
/** No column of its own is its key. */
const keyless = mysqlTable("keyless", {
  at: bigint("at", { mode: "number" }),
  data: json("data"),
});

/** The SQL a read of `table` hands the driver, on MySQL itself unless `server` says otherwise. */
async function sqlOf(
  options: SelectOptions | undefined,
  table: "things" | "keyless" = "things",
  server: "mysql" | "another" = "mysql"
): Promise<string> {
  const adapter = createMySqlAdapter({ url: "mysql://nobody@localhost/none" });
  adapter.setTableResolver({
    getTable: (name: string) => (name === "things" ? things : keyless),
  } as never);
  Object.assign(adapter, { isMySql: server === "mysql" });
  const sent: string[] = [];
  const answer = async ({ sql }: { sql: string }) => {
    sent.push(sql);
    return [[], []];
  };
  const db = drizzle({
    client: { query: answer, execute: answer, config: {} } as never,
  });
  await adapter.select(table, options, db);
  expect(sent).toHaveLength(1);
  return sent[0] ?? "";
}

const BY_TITLE = [{ column: "title", direction: "asc" as const }];
const ALL = "`id`, `title`, `body`, `data`";
const JOINED =
  "from `things` `sorted_rows` left join `things` on `things`.`id` = `sorted_rows`.`id`";

describe("a read that sorts its rows' keys apart from the rows", () => {
  it("filters, orders and pages the keys, and joins their rows", async () => {
    expect(
      await sqlOf({
        where: { and: [{ column: "body", op: "=", value: "x" }] },
        orderBy: [...BY_TITLE, { column: "id", direction: "desc" }],
        limit: 10,
        offset: 5,
      })
    ).toBe(
      `select \`things\`.\`id\`, \`things\`.\`title\`, \`things\`.\`body\`, \`things\`.\`data\` ${JOINED} where \`sorted_rows\`.\`body\` = ? order by \`sorted_rows\`.\`title\` asc, \`sorted_rows\`.\`id\` desc limit ? offset ?`
    );
  });

  it("takes only the columns asked for, the JSON one among them", async () => {
    expect(await sqlOf({ columns: ["data"], orderBy: BY_TITLE })).toBe(
      `select \`things\`.\`data\` ${JOINED} order by \`sorted_rows\`.\`title\` asc`
    );
  });
});

describe("every other read is of the table alone, as it is written", () => {
  it.each<[string, SelectOptions | undefined, string]>([
    ["nothing asked", undefined, `select ${ALL} from \`things\``],
    [
      "a filter and a page, unordered",
      { where: { and: [{ column: "title", op: "=", value: "x" }] }, limit: 3 },
      `select ${ALL} from \`things\` where \`things\`.\`title\` = ? limit ?`,
    ],
    [
      "ordered by the primary key",
      { orderBy: [{ column: "id", direction: "asc" }], limit: 3 },
      `select ${ALL} from \`things\` order by \`things\`.\`id\` asc limit ?`,
    ],
    [
      "ordered, without the JSON column",
      { columns: ["id", "body"], orderBy: BY_TITLE },
      "select `id`, `body` from `things` order by `things`.`title` asc",
    ],
    [
      "ordered by a name the table doesn't have",
      { orderBy: [{ column: "nowhere", direction: "asc" }] },
      `select ${ALL} from \`things\``,
    ],
    [
      "ordered by the JSON column",
      { orderBy: [...BY_TITLE, { column: "data", direction: "asc" }] },
      `select ${ALL} from \`things\` order by \`things\`.\`title\` asc, \`things\`.\`data\` asc`,
    ],
    [
      "filtered by the JSON column, at any depth",
      {
        where: {
          and: [
            { column: "title", op: "=", value: "x" },
            { or: [{ column: "data", op: "IS NOT NULL" }] },
          ],
        },
        orderBy: BY_TITLE,
      },
      `select ${ALL} from \`things\` where ((\`things\`.\`title\` = ?) and ((\`things\`.\`data\` is not null))) order by \`things\`.\`title\` asc`,
    ],
    [
      "distinct rows",
      { distinct: true, orderBy: BY_TITLE },
      `select distinct ${ALL} from \`things\` order by \`things\`.\`title\` asc`,
    ],
    [
      "rows locked to write them",
      { forUpdate: true, orderBy: BY_TITLE },
      `select ${ALL} from \`things\` order by \`things\`.\`title\` asc for update`,
    ],
    [
      "rows locked to keep them",
      { forShare: true, orderBy: BY_TITLE },
      `select ${ALL} from \`things\` order by \`things\`.\`title\` asc for share`,
    ],
  ])("%s", async (_, options, sql) => {
    expect(await sqlOf(options)).toBe(sql);
  });

  it("where no one column is the table's key", async () => {
    expect(
      await sqlOf({ orderBy: [{ column: "at", direction: "asc" }] }, "keyless")
    ).toBe("select `at`, `data` from `keyless` order by `keyless`.`at` asc");
  });

  it("on a server that is not MySQL itself", async () => {
    expect(await sqlOf({ orderBy: BY_TITLE }, "things", "another")).toBe(
      `select ${ALL} from \`things\` order by \`things\`.\`title\` asc`
    );
  });
});
