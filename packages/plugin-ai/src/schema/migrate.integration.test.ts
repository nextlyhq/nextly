/**
 * The package's migration, applied by the commands a deployment runs, in the
 * order the install guide gives them: `nextly migrate:create` in a scratch
 * project that configures the package, which writes the app's migration for
 * the collection the package contributes (its instructions), then `nextly
 * migrate`, which applies it and the package's own modules, on a SQLite file.
 * `migrate` alone refuses while the configuration holds a collection no
 * migration records, and changes nothing. A development start creates a
 * plugin's tables from its definition instead, so the start-up suite shows
 * the tables, not the migration; this shows the migration.
 *
 * SQLite only: the command and the reads after it must reach the same
 * database, and a file is the one this test can make and remove without a
 * server. Each module's SQL for the other dialects is what core's own
 * generator wrote, and `migrations-current.integration.test.ts` holds it to
 * the tables.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import { describe, expect, it } from "vitest";

import { AI_TABLES, SCHEMA_PREFIX } from "./tables";

const run = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("the AI package's migration, by nextly migrate", () => {
  it("creates every one of the package's tables, and no other under its prefix", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "ai-migrate-"));
    const database = `file:${join(scratch, "site.sqlite")}`;
    try {
      symlinkSync(
        join(packageRoot, "node_modules"),
        join(scratch, "node_modules")
      );
      writeFileSync(
        join(scratch, "nextly.config.ts"),
        [
          'import { defineConfig } from "nextly/config";',
          `import { ai } from ${JSON.stringify(join(packageRoot, "src/index.ts"))};`,
          "export default defineConfig({",
          "  plugins: [",
          '    ai({ providers: [{ kind: "openai-compatible", id: "unused", baseURL: "http://localhost:9/v1" }] }),',
          "  ],",
          "});",
          "",
        ].join("\n")
      );
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        DATABASE_URL: database,
      };
      delete environment["DB_DIALECT"];
      delete environment["NEXTLY_AI"];

      const nextly = (...args: string[]) =>
        run(join(packageRoot, "node_modules/.bin/nextly"), args, {
          cwd: scratch,
          env: environment,
          timeout: 120_000,
        });
      // The app's migration first, which holds the instructions collection's
      // table (`instructions/migration.integration.test.ts` shows its table).
      const created = await nextly(
        "migrate:create",
        "--name",
        "initial",
        "--non-interactive"
      );
      expect(created.stdout).toContain("Created migration");
      const { stdout } = await nextly("migrate");
      // One module for the first tables, one for the keys table, one for
      // the spend counters, one for what a suggestion says of itself, one for
      // what AI made versions with, one for the job a suggestion is of.
      expect(stdout).toContain("Plugin migrations: 6 applied");

      // Read the file the command wrote, through an adapter of this test's own.
      const adapter = createSqliteAdapter({ url: database });
      await adapter.connect();
      try {
        const rows = await adapter.executeQuery<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
        );
        const prefix = `${SCHEMA_PREFIX}__`;
        const ours = rows
          .map(row => row.name)
          .filter(name => name.startsWith(prefix))
          .map(name => name.slice(prefix.length));
        expect(ours).toEqual(AI_TABLES.map(table => table.name).sort());
      } finally {
        await adapter.disconnect();
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 180_000);
});
