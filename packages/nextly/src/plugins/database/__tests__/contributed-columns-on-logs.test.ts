/**
 * A plugin's column on a log is read, never set, through `ctx.db.contributed`.
 *
 * A plugin may add a column to `audit_log` or `activity_log` and read it back,
 * but a log row is written once: nothing but the retention pass, erasing a
 * person and a collection's rename changes one, and the database permissions
 * operators are given hold the site to that. So `set` on either log is refused
 * before any statement is sent, while the same `set` on `users` (another
 * extendable core table) writes, which is the control: a surface that refused
 * every write would pass the refusal alone.
 *
 * Run against a real in-memory SQLite database through Drizzle, on toy tables
 * carrying the names and a contributed column, not copies of the production
 * ones.
 */
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { col } from "../../../domains/schema/extension/dsl";
import type { SchemaOwner } from "../../../domains/schema/extension/types";
import { NextlyError } from "../../../errors/nextly-error";
import type { ContributedColumn } from "../access";
import { createPluginDatabase } from "../plugin-database";

const FX: SchemaOwner = { kind: "plugin", id: "fx" };

const TABLES = {
  audit_log: sqliteTable("audit_log", {
    id: text("id").primaryKey(),
    kind: text("kind"),
    fx_flag: text("fx_flag"),
  }),
  activity_log: sqliteTable("activity_log", {
    id: text("id").primaryKey(),
    action: text("action"),
    fx_flag: text("fx_flag"),
  }),
  users: sqliteTable("users", {
    id: text("id").primaryKey(),
    email: text("email"),
    fx_flag: text("fx_flag"),
  }),
};

const columns = { fxFlag: col.text({ nullable: true }) };

const CONTRIBUTIONS = new Map<string, readonly ContributedColumn[]>(
  Object.keys(TABLES).map(table => [
    table,
    [
      {
        name: "fx_flag",
        key: "fxFlag",
        contributedBy: FX,
        spec: {
          key: "fxFlag",
          name: "fx_flag",
          kind: "text",
          nullable: true,
          hidden: true,
        },
      },
    ],
  ])
);

let sqlite: Database.Database;

beforeEach(() => {
  sqlite = new Database(":memory:");
  // Toy tables for this test, not copies of the production ones.
  sqlite.exec(
    "CREATE TABLE audit_log (id TEXT PRIMARY KEY, kind TEXT, fx_flag TEXT);" +
      "CREATE TABLE activity_log (id TEXT PRIMARY KEY, action TEXT, fx_flag TEXT);" +
      "CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, fx_flag TEXT);" +
      "INSERT INTO audit_log VALUES ('r1', 'login-succeeded', 'written');" +
      "INSERT INTO activity_log VALUES ('r1', 'update', 'written');" +
      "INSERT INTO users VALUES ('r1', 'a@example.com', 'written');"
  );
});

afterEach(() => {
  sqlite.close();
});

function surface() {
  const db = drizzle({ client: sqlite });
  return createPluginDatabase({
    dialect: "sqlite",
    owner: FX,
    dependsOn: new Set(),
    owners: () => new Map(),
    tables: () => ({}),
    tableList: () => [],
    db: () => db,
    relationalDb: () => db,
    transaction: async fn =>
      fn({ db, relationalDb: db, afterCommit: () => undefined }),
    contributions: () => CONTRIBUTIONS,
    entityTable: name => TABLES[name as keyof typeof TABLES],
  });
}

function flagOf(table: string): unknown {
  return (
    sqlite.prepare(`SELECT fx_flag FROM ${table} WHERE id = 'r1'`).get() as {
      fx_flag: unknown;
    }
  ).fx_flag;
}

async function refusal(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe.each(["audit_log", "activity_log"])(
  "a plugin's column on %s",
  table => {
    it("is read", async () => {
      expect(await surface().contributed(table, columns).get("r1")).toEqual({
        id: "r1",
        fxFlag: "written",
      });
    });

    it("is never set, and the refusal names the log", async () => {
      const error = await refusal(() =>
        surface().contributed(table, columns).set("r1", { fxFlag: "edited" })
      );
      expect(NextlyError.is(error)).toBe(true);
      expect((error as NextlyError).code).toBe("INVALID_INPUT");
      expect((error as NextlyError).logContext).toMatchObject({
        reason: "contributed-set-on-log-table",
        table,
      });
      expect(String((error as Error).message)).toContain(table);
      // Nothing was sent.
      expect(flagOf(table)).toBe("written");
    });

    it("is refused even when the write names nothing", async () => {
      await expect(
        surface().contributed(table, columns).set("r1", {})
      ).rejects.toMatchObject({
        logContext: { reason: "contributed-set-on-log-table" },
      });
    });
  }
);

describe("the same plugin's column on users", () => {
  it("is set, so the refusal above is the log's and not every write's", async () => {
    expect(
      await surface()
        .contributed("users", columns)
        .set("r1", { fxFlag: "edited" })
    ).toBe(1);
    expect(flagOf("users")).toBe("edited");
  });
});
