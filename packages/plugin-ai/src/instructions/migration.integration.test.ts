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
 * An installed site upgrading to the instructions: a site migrated with the
 * package as it was before them (its collection left out of the config)
 * runs `migrate:create` again with the package as it ships, and the
 * migration written adds that one table and nothing else; `migrate` applies
 * it, and `migrate:down` takes it back out, leaving the rest as it was.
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

import {
  openAdapter,
  scratchDatabase,
  type ScratchDatabase,
} from "./__tests__/scratch-database";
import { AI_INSTRUCTIONS_SLUG } from "./collection";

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

/** Whether `table` is in the database `database` names. */
async function hasTable(
  database: ScratchDatabase,
  table: string
): Promise<boolean> {
  const opened = await openAdapter(database);
  try {
    const rows = await opened.adapter.executeQuery<Record<string, unknown>>(
      database.dialect === "sqlite"
        ? `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${table}'`
        : database.dialect === "postgresql"
          ? `SELECT table_name AS name FROM information_schema.tables WHERE table_name = '${table}'`
          : `SELECT table_name AS name FROM information_schema.tables WHERE table_name = '${table}' AND table_schema = DATABASE()`
    );
    return rows.length > 0;
  } finally {
    await opened.close();
  }
}

/**
 * A scratch project configured with the package, on a database of its own,
 * and the `nextly` command run in it. With `withoutInstructions`, the
 * package is configured as it was before the instructions: their
 * collection, and its archive label, left out.
 */
async function scratchProject(dialect: TestDialect) {
  const folder = mkdtempSync(join(tmpdir(), "ai-instructions-migrate-"));
  const database = await scratchDatabase(dialect, folder);
  symlinkSync(join(packageRoot, "node_modules"), join(folder, "node_modules"));
  writeFileSync(
    join(folder, "nextly.config.ts"),
    [
      'import { defineCollection, defineConfig, text } from "nextly/config";',
      `import { ai } from ${JSON.stringify(join(packageRoot, "src/index.ts"))};`,
      'const plugin = ai({ providers: [{ kind: "openai-compatible", id: "unused", baseURL: "http://localhost:9/v1" }] });',
      "// The package as it was before the instructions, when asked.",
      'const before = process.env.AI_WITHOUT_INSTRUCTIONS === "1";',
      "const shipped = !before ? plugin : {",
      "  ...plugin,",
      "  contributes: {",
      "    ...plugin.contributes,",
      `    collections: (plugin.contributes?.collections ?? []).filter(each => each.slug !== ${JSON.stringify(AI_INSTRUCTIONS_SLUG)}),`,
      "    archive: { ...plugin.contributes?.archive, collections: {} },",
      "  },",
      "};",
      "// The site's own content, which an upgrade's migration leaves alone.",
      'const notes = defineCollection({ slug: "notes", fields: [text({ name: "title" })] });',
      "export default defineConfig({ collections: [notes], plugins: [shipped] });",
      "",
    ].join("\n"),
    { flag: "wx" }
  );
  const nextly = (
    options: { withoutInstructions?: boolean },
    ...args: string[]
  ) => {
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: database.url,
      DB_DIALECT: dialect,
    };
    delete environment["NEXTLY_AI"];
    delete environment["AI_WITHOUT_INSTRUCTIONS"];
    if (options.withoutInstructions === true) {
      environment["AI_WITHOUT_INSTRUCTIONS"] = "1";
    }
    return run(join(packageRoot, "node_modules/.bin/nextly"), args, {
      cwd: folder,
      env: environment,
      timeout: 120_000,
    });
  };
  return {
    folder,
    database,
    nextly,
    close: async () => {
      try {
        await database.drop();
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}

/** This table's statements in `sql`, split where a statement ends. */
function statementsOf(sql: string): string[] {
  return sql.split(";").filter(statement => statement.includes(TABLE));
}

/** Whether one of `statements` makes `part_key` unique, as a constraint or an index. */
function keyIsUnique(statements: readonly string[]): boolean {
  return statements.some(statement =>
    /"?part_key"?[^,]*\bunique\b|unique[^;(]*\([^)]*"?part_key"?[^)]*\)/i.test(
      statement
    )
  );
}

const COLUMNS = [
  "id",
  "part_key",
  "kind",
  "content_type",
  "field",
  "text",
  "terms",
];

describe.each(getConfiguredTestDialects())(
  "the instructions collection's table, by the app's migration (%s)",
  (dialect: TestDialect) => {
    it("is created by the migration migrate:create writes and migrate applies, and nothing is left to write", async () => {
      const project = await scratchProject(dialect);
      try {
        const { folder, nextly } = project;
        const created = await nextly(
          {},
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
        // The table, with the column that holds one row per part unique, in
        // this table's statements, not merely somewhere in the file.
        expect(sql).toContain(TABLE);
        const statements = statementsOf(sql);
        expect(keyIsUnique(statements), statements.join(";\n")).toBe(true);

        await nextly({}, "migrate");
        const opened = await openAdapter(project.database);
        try {
          const columns = await columnsOf(dialect, statement =>
            opened.adapter.executeQuery<Record<string, unknown>>(statement)
          );
          for (const column of COLUMNS) {
            expect(columns, column).toContain(column);
          }
        } finally {
          await opened.close();
        }

        // The migration holds everything the collection declares.
        const again = await nextly(
          {},
          "migrate:create",
          "--name",
          "again",
          "--non-interactive"
        );
        expect(again.stdout).not.toContain("Created migration");
        expect(sqlFiles(folder)).toEqual(written);
      } finally {
        await project.close();
      }
    }, 300_000);

    it("adds only its own table to a site migrated before it, and migrate:down takes that table back out", async () => {
      const project = await scratchProject(dialect);
      try {
        const { folder, nextly, database } = project;
        // The site as it was before the instructions.
        await nextly(
          { withoutInstructions: true },
          "migrate:create",
          "--name",
          "initial",
          "--non-interactive"
        );
        await nextly({ withoutInstructions: true }, "migrate");
        expect(await hasTable(database, TABLE)).toBe(false);
        expect(await hasTable(database, "dc_notes")).toBe(true);
        const before = sqlFiles(folder);

        // Upgraded: the migration written holds the new table alone.
        const created = await nextly(
          {},
          "migrate:create",
          "--name",
          "add_ai_instructions",
          "--non-interactive"
        );
        expect(created.stdout).toContain("Created migration");
        const added = sqlFiles(folder).filter(path => !before.includes(path));
        expect(added.length).toBeGreaterThan(0);
        const sql = added
          .map(path => readFileSync(join(folder, path), "utf8"))
          .join("\n");
        const tables = [
          ...sql.matchAll(
            /\b(?:create|alter|drop)\s+table\s+(?:if\s+(?:not\s+)?exists\s+)?[`"]?([A-Za-z0-9_]+)/gi
          ),
        ].map(match => match[1]);
        expect(tables.length).toBeGreaterThan(0);
        expect(new Set(tables), sql).toEqual(new Set([TABLE]));
        expect(keyIsUnique(statementsOf(sql)), sql).toBe(true);

        await nextly({}, "migrate");
        expect(await hasTable(database, TABLE)).toBe(true);

        // Rolled back: the table goes, and migrating again brings it back.
        await nextly({}, "migrate:down", "--step", "1", "--accept-data-loss");
        expect(await hasTable(database, TABLE)).toBe(false);
        expect(await hasTable(database, "dc_notes")).toBe(true);
        await nextly({}, "migrate");
        expect(await hasTable(database, TABLE)).toBe(true);
      } finally {
        await project.close();
      }
    }, 300_000);
  }
);
