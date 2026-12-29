/**
 * The plugin's migration, applied by the command a deployment runs: `nextly
 * migrate` in a scratch project that configures the plugin with sign-in
 * served, against a database made for this test alone, on every configured
 * dialect. A development start creates the tables from their definition
 * instead, so the other suites show the tables, not the migrations; this shows
 * the migration, and `migrations-current.integration.test.ts` holds it to the
 * definition.
 *
 * SQLite gets a file; PostgreSQL and MySQL get a database this test creates
 * on the server `TEST_POSTGRES_URL` or `TEST_MYSQL_URL` names, and drops.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { createAdapter } from "nextly/database";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** What the migration must create: each table's columns, as SQL names them. */
const APPS_COLUMNS = [
  "client_id",
  "client_key",
  "created_at",
  "created_by",
  "host",
  "id",
  "kind",
  "last_connected_at",
  "metadata_expires_at",
  "metadata_fetched_at",
  "metadata_hash",
  "name",
  "name_key",
  "redirect_uris",
  "removed_at",
];
const CONNECTIONS_COLUMNS = [
  "app_host",
  "app_name",
  "client_id",
  "client_key",
  "collections",
  "connection_id",
  "created_at",
  "details_hash",
  "ended_at",
  "ended_because",
  "ended_by_block",
  "ends_at",
  "id",
  "level",
  "on_this_computer",
  "picked_up_at",
  "renewed_at",
  "resource",
  "unused_ends_at",
  "user_id",
];

const BLOCKED_APPS_COLUMNS = [
  "blocked_at",
  "blocked_by",
  "client_id",
  "client_key",
  "host",
  "id",
  "name",
];

type Adapter = Awaited<ReturnType<typeof createAdapter>>;

/** A database for this test on `dialect`: its URL, and how to give it back. */
async function scratchDatabase(
  dialect: TestDialect,
  scratch: string
): Promise<{ url: string; drop: () => Promise<void> }> {
  if (dialect === "sqlite") {
    return {
      url: `file:${join(scratch, "site.sqlite")}`,
      drop: async () => {},
    };
  }
  const serverUrl =
    dialect === "postgresql"
      ? process.env.TEST_POSTGRES_URL
      : process.env.TEST_MYSQL_URL;
  if (serverUrl === undefined) throw new Error(`${dialect} is not configured`);
  // Random, so two runs on one server can never name the same database.
  const name = `nextly_mcp_mig_${randomBytes(8).toString("hex")}`;
  const server = await createAdapter({ type: dialect, url: serverUrl });
  await server.executeQuery(`CREATE DATABASE ${name}`);
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      try {
        await server.executeQuery(`DROP DATABASE IF EXISTS ${name}`);
      } finally {
        await server.disconnect();
      }
    },
  };
}

/** The table's column names, and the columns of each of its unique indexes. */
async function tableShape(
  dialect: TestDialect,
  adapter: Adapter,
  table: "mcp__apps" | "mcp__connections" | "mcp__blocked_apps"
): Promise<{ columns: string[]; unique: string[][] }> {
  if (dialect === "sqlite") {
    const columns = await adapter.executeQuery<{ name: string }>(
      `PRAGMA table_info("${table}")`
    );
    const indexes = await adapter.executeQuery<{
      name: string;
      unique: number;
      origin: string;
    }>(`PRAGMA index_list("${table}")`);
    const unique: string[][] = [];
    // SQLite keeps a text primary key in an index of its own (origin "pk"),
    // which the other dialects do not list among their unique indexes.
    for (const index of indexes.filter(
      i => Number(i.unique) === 1 && i.origin !== "pk"
    )) {
      const parts = await adapter.executeQuery<{ name: string }>(
        `PRAGMA index_info("${index.name}")`
      );
      unique.push(parts.map(part => part.name));
    }
    return { columns: columns.map(c => c.name).sort(), unique };
  }
  if (dialect === "postgresql") {
    const columns = await adapter.executeQuery<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}'`
    );
    // Read from the catalog rather than from index names: the unique indexes
    // that are not the primary key's, each with its columns in key order.
    const parts = await adapter.executeQuery<{
      index_name: string;
      column_name: string;
    }>(
      `SELECT ic.relname AS index_name, a.attname AS column_name
         FROM pg_index i
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_class ic ON ic.oid = i.indexrelid
         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY (i.indkey)
        WHERE t.relname = '${table}' AND i.indisunique AND NOT i.indisprimary
        ORDER BY ic.relname, array_position(i.indkey::int2[], a.attnum)`
    );
    const unique = new Map<string, string[]>();
    for (const part of parts) {
      unique.set(part.index_name, [
        ...(unique.get(part.index_name) ?? []),
        part.column_name,
      ]);
    }
    return {
      columns: columns.map(c => c.column_name).sort(),
      unique: [...unique.values()],
    };
  }
  const columns = await adapter.executeQuery<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = '${table}'`
  );
  const indexes = await adapter.executeQuery<{
    INDEX_NAME: string;
    NON_UNIQUE: number;
    COLUMN_NAME: string;
  }>(
    `SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = '${table}' AND INDEX_NAME <> 'PRIMARY' ORDER BY INDEX_NAME, SEQ_IN_INDEX`
  );
  const unique = new Map<string, string[]>();
  for (const part of indexes.filter(i => Number(i.NON_UNIQUE) === 0)) {
    unique.set(part.INDEX_NAME, [
      ...(unique.get(part.INDEX_NAME) ?? []),
      part.COLUMN_NAME,
    ]);
  }
  return {
    columns: columns.map(c => c.COLUMN_NAME).sort(),
    unique: [...unique.values()],
  };
}

/** What deleting an account does to the rows of `table` keyed to it. */
async function accountKeyDeletes(
  dialect: TestDialect,
  adapter: Adapter,
  table: "mcp__connections" | "mcp__blocked_apps",
  column: string
): Promise<string | undefined> {
  if (dialect === "sqlite") {
    const keys = await adapter.executeQuery<{
      table: string;
      from: string;
      on_delete: string;
    }>(`PRAGMA foreign_key_list("${table}")`);
    return keys.find(key => key.table === "users" && key.from === column)
      ?.on_delete;
  }
  const schema = dialect === "mysql" ? "DATABASE()" : "current_schema()";
  const keys = await adapter.executeQuery<{ rule: string }>(
    `SELECT delete_rule AS rule FROM information_schema.referential_constraints
      WHERE constraint_schema = ${schema} AND constraint_name = 'fk_${table}_${column}'`
  );
  return keys[0]?.rule;
}

describe.each(getConfiguredTestDialects())(
  "the plugin's migration, by nextly migrate (%s)",
  (dialect: TestDialect) => {
    it("creates every table with its columns, unique keys and keys to the account", async () => {
      const scratch = mkdtempSync(join(tmpdir(), "mcp-migrate-"));
      const database = await scratchDatabase(dialect, scratch);
      try {
        symlinkSync(
          join(packageRoot, "node_modules"),
          join(scratch, "node_modules")
        );
        writeFileSync(
          join(scratch, "nextly.config.ts"),
          [
            'import { defineConfig } from "nextly/config";',
            `import { buildMcpPlugin } from ${JSON.stringify(join(packageRoot, "src/plugin.ts"))};`,
            `import { EVERY_PART } from ${JSON.stringify(join(packageRoot, "src/__tests__/oauth/every-part.ts"))};`,
            "export default defineConfig({",
            '  auth: { aiAppPassPlugins: ["@nextlyhq/plugin-mcp"] },',
            "  plugins: [buildMcpPlugin({ enabled: true }, EVERY_PART)],",
            "});",
            "",
          ].join("\n")
        );
        const environment: NodeJS.ProcessEnv = {
          ...process.env,
          DATABASE_URL: database.url,
        };
        delete environment["TEST_POSTGRES_URL"];
        delete environment["TEST_MYSQL_URL"];
        if (dialect === "sqlite") delete environment["DB_DIALECT"];
        else environment["DB_DIALECT"] = dialect;

        const { stdout } = await run(
          join(packageRoot, "node_modules/.bin/nextly"),
          ["migrate"],
          { cwd: scratch, env: environment, timeout: 120_000 }
        );
        expect(stdout).toContain("Plugin migrations: 1 applied");

        // Read what the command wrote, through an adapter of this test's own.
        const adapter = await createAdapter({
          type: dialect,
          url: database.url,
        });
        try {
          const shape = await tableShape(dialect, adapter, "mcp__apps");
          expect(shape.columns).toEqual(APPS_COLUMNS);
          // Each dialect lists its indexes in an order of its own.
          const unique = [...shape.unique].sort((a, b) =>
            a.join().localeCompare(b.join())
          );
          expect(unique).toEqual([["client_key"], ["name_key"]]);

          const recorded = await tableShape(
            dialect,
            adapter,
            "mcp__connections"
          );
          expect(recorded.columns).toEqual(CONNECTIONS_COLUMNS);
          expect(recorded.unique).toEqual([["connection_id"]]);
          expect(
            await accountKeyDeletes(
              dialect,
              adapter,
              "mcp__connections",
              "user_id"
            )
          ).toBe("CASCADE");

          const blocked = await tableShape(
            dialect,
            adapter,
            "mcp__blocked_apps"
          );
          expect(blocked.columns).toEqual(BLOCKED_APPS_COLUMNS);
          expect(blocked.unique).toEqual([["client_key"]]);
          expect(
            await accountKeyDeletes(
              dialect,
              adapter,
              "mcp__blocked_apps",
              "blocked_by"
            )
          ).toBe("SET NULL");
        } finally {
          await adapter.disconnect();
        }
      } finally {
        await database.drop();
        rmSync(scratch, { recursive: true, force: true });
      }
    }, 180_000);
  }
);
