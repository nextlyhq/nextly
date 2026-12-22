/**
 * The instructions collection's table, made the way a deployed site makes
 * the tables of the collections a package contributes: by the app's own
 * migration. A scratch project configured with the package runs `nextly
 * migrate:create`, whose migration creates the collection's table with its
 * unique key, then `nextly migrate`, which applies it; a second
 * `migrate:create` finds nothing left to write. On each configured
 * dialect, the database one of the test's own (created beside the
 * integration database on PostgreSQL and MySQL and dropped after, a file on
 * SQLite), because the commands build core's tables from nothing.
 *
 * A development start creates the table from the definition instead, which
 * `instructions.integration.test.ts` relies on; this shows the migration.
 */
import { execFile } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { openAdapter, scratchDatabase } from "./__tests__/scratch-database";

const run = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The collection's table, as core names a collection's: `dc_` and its slug. */
const TABLE = "dc_ai_instructions";

/** Every `.sql` file under `folder`, by its path from it. */
function sqlFiles(folder: string, under = ""): string[] {
  return readdirSync(join(folder, under), { withFileTypes: true }).flatMap(
    entry => {
      const path = join(under, entry.name);
      if (entry.isDirectory()) {
        return entry.name === "node_modules" ? [] : sqlFiles(folder, path);
      }
      return entry.name.endsWith(".sql") ? [path] : [];
    }
  );
}

/** The table's column names, as the database lists them. */
async function columnsOf(
  dialect: TestDialect,
  execute: (sql: string) => Promise<Record<string, unknown>[]>
): Promise<string[]> {
  const rows =
    dialect === "sqlite"
      ? await execute(`PRAGMA table_info(${TABLE})`)
      : await execute(
          dialect === "postgresql"
            ? `SELECT column_name AS name FROM information_schema.columns WHERE table_name = '${TABLE}'`
            : `SELECT column_name AS name FROM information_schema.columns WHERE table_name = '${TABLE}' AND table_schema = DATABASE()`
        );
  return rows
    .map(row => String(row["name"] ?? row["NAME"] ?? row["COLUMN_NAME"]))
    .sort();
}

describe.each(getConfiguredTestDialects())(
  "the instructions collection's table, by the app's migration (%s)",
  (dialect: TestDialect) => {
    it("is created by the migration migrate:create writes and migrate applies, and nothing is left to write", async () => {
      const folder = mkdtempSync(join(tmpdir(), "ai-instructions-migrate-"));
      const database = await scratchDatabase(dialect, folder);
      try {
        symlinkSync(
          join(packageRoot, "node_modules"),
          join(folder, "node_modules")
        );
        writeFileSync(
          join(folder, "nextly.config.ts"),
          [
            'import { defineConfig } from "nextly/config";',
            `import { ai } from ${JSON.stringify(join(packageRoot, "src/index.ts"))};`,
            "export default defineConfig({",
            "  plugins: [",
            '    ai({ providers: [{ kind: "openai-compatible", id: "unused", baseURL: "http://localhost:9/v1" }] }),',
            "  ],",
            "});",
            "",
          ].join("\n"),
          { flag: "wx" }
        );
        const environment: NodeJS.ProcessEnv = {
          ...process.env,
          DATABASE_URL: database.url,
          DB_DIALECT: dialect,
        };
        delete environment["NEXTLY_AI"];
        const nextly = (...args: string[]) =>
          run(join(packageRoot, "node_modules/.bin/nextly"), args, {
            cwd: folder,
            env: environment,
            timeout: 120_000,
          });

        const created = await nextly(
          "migrate:create",
          "--name",
          "initial",
          "--non-interactive"
        );
        expect(created.stdout).toContain("Created migration");
        const written = sqlFiles(folder);
        const sql = written
          .map(path => readFileSync(join(folder, path), "utf8"))
          .join("\n");
        // The table, with the column that holds one row per part, unique.
        expect(sql).toContain(TABLE);
        // Unique as a column constraint or as an index on the column alone,
        // in this table's statements, not merely somewhere in the file.
        const statements = sql
          .split(";")
          .filter(statement => statement.includes(TABLE));
        expect(
          statements.some(statement =>
            /"?part_key"?[^,]*\bunique\b|unique[^;(]*\([^)]*"?part_key"?[^)]*\)/i.test(
              statement
            )
          ),
          statements.join(";\n")
        ).toBe(true);

        await nextly("migrate");
        const opened = await openAdapter(database);
        try {
          const columns = await columnsOf(dialect, statement =>
            opened.adapter.executeQuery<Record<string, unknown>>(statement)
          );
          for (const column of [
            "id",
            "part_key",
            "kind",
            "content_type",
            "field",
            "text",
            "terms",
          ]) {
            expect(columns, column).toContain(column);
          }
        } finally {
          await opened.close();
        }

        // The migration holds everything the collection declares.
        const again = await nextly(
          "migrate:create",
          "--name",
          "again",
          "--non-interactive"
        );
        expect(again.stdout).not.toContain("Created migration");
        expect(sqlFiles(folder)).toEqual(written);
      } finally {
        await database.drop();
        rmSync(folder, { recursive: true, force: true });
      }
    }, 300_000);
  }
);
