/**
 * An existing install upgrading to the breakpoint removal's tables and to the
 * composition graph lock's row put in place by migration, with the command a
 * deployment runs, on every configured dialect: from a release before the
 * removal's runs table (schema 4), from one with it but before the table
 * keeping what each removal took out (schema 5), from one with both but
 * before a run could mark the removal it undoes (schema 7), and from one
 * whose starts put the lock's row in place (schema 10), and from one before
 * the index of where documents bind a Single (schema 10, with the lock's
 * module).
 *
 * The install is made the way a site at that release made it: a scratch
 * project configured with this plugin as that release shipped it (its first
 * migration modules, without the later tables), with the app's migration
 * from `nextly migrate:create` (it creates the tables of the collections and
 * Singles the plugin declares, which the plugin's own modules do not),
 * migrated with `nextly migrate`. A row is stored in one of its tables. The project is then
 * configured with the plugin as it ships now and migrated again. Exactly the
 * modules after it must run: the runs table takes one open run at a time and
 * a run marks the removal it undoes, a run stored before the upgrade undoes
 * nothing, the fragments table keeps a row with its JSON (the shared styles'
 * with no host), the earlier row and the earlier modules' records are
 * untouched, each
 * new module is recorded applied once, and migrating again does nothing. On
 * PostgreSQL and MySQL the options table then holds the graph lock's row,
 * once, and the one a start of the earlier release put there is kept as it
 * was; SQLite keeps none. The index's table is there after every upgrade,
 * and an upgrade from a release with the bindings report forgets the index's
 * filled mark and the report's current check. The down steps of the index's
 * reset and its table (`nextly migrate:down --plugin`) drop the table and
 * only it, and migrating again puts it back. A database whose schema sync
 * made every table takes `nextly plugins install --all`, which records the
 * schema modules and still runs the reset, once.
 *
 * The database is one of the test's own on Postgres and MySQL (created beside
 * the integration database and dropped after), and a scratch file on SQLite,
 * because the command builds core's tables from nothing.
 *
 * @module __tests__/breakpoint-removals-migration.integration.test
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import type { createAdapter } from "nextly/database";
import { describe, expect, it } from "vitest";

import { BINDING_USES_FORMAT } from "../bindings-report/uses";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { migrations } from "../schema/migrations";
import {
  bindingReportRuns,
  bindingUses,
  breakpointRemovalFragments,
  breakpointRemovals,
  SCHEMA_PREFIX,
  siteOptions,
} from "../schema/tables";

import {
  openAdapter,
  scratchDatabase,
  type ScratchDatabase,
} from "./scratch-database";

const run = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The tables as the database names them. */
const REMOVALS_TABLE = `${SCHEMA_PREFIX}__${breakpointRemovals.name}`;
const FRAGMENTS_TABLE = `${SCHEMA_PREFIX}__${breakpointRemovalFragments.name}`;
const OPTIONS_TABLE = `${SCHEMA_PREFIX}__${siteOptions.name}`;
const USES_TABLE = `${SCHEMA_PREFIX}__${bindingUses.name}`;
/** The module that creates the index of where documents bind a Single. */
const BINDING_USES_MODULE = "20261117_054612_570_create_binding_uses_table";
const RUNS_TABLE = `${SCHEMA_PREFIX}__${bindingReportRuns.name}`;

/** How many modules ship before the one named `suffix`. */
function shippedBefore(suffix: string): number {
  const index = migrations.findIndex(module => module.name.endsWith(suffix));
  if (index < 1) throw new Error(`no module ${suffix} after the first`);
  return index;
}

/** The releases an install upgrades from, by how many modules they shipped. */
const RELEASES = [
  {
    release: "before the removal's runs (schema 4)",
    shipped: shippedBefore("_create_breakpoint_removals"),
  },
  {
    release: "before the removal's fragments (schema 5)",
    shipped: shippedBefore("_create_breakpoint_removal_fragments"),
  },
  {
    release: "before a run marks the removal it undoes (schema 7)",
    shipped: shippedBefore("_add_breakpoint_removal_undoes"),
  },
  {
    release: "whose starts put the graph lock's row in place (schema 10)",
    shipped: shippedBefore("_seed_composition_graph_lock"),
    startedLockRow: true,
  },
  {
    release: "before the index of where documents bind a Single (schema 10)",
    shipped: shippedBefore("_create_binding_uses_table"),
  },
];

/** The composition graph lock's row's name in the options table. */
const GRAPH_LOCK_ROW = "composition-graph-lock";

/** What a ledger entry of this plugin's modules reads as. */
interface LedgerEntry {
  filename: string;
  status: string;
  appliedAt: string | null;
}

/**
 * A scratch project configured with this plugin, its migration modules cut to
 * the first `PB_MODULES` when that is set (the plugin as an earlier release
 * shipped it, without the tables later modules create), and the `nextly`
 * command run in it against `database`.
 */
function project(database: ScratchDatabase): {
  nextly: (
    modules: number | undefined,
    ...args: string[]
  ) => Promise<{ stdout: string; stderr: string }>;
  close: () => void;
} {
  const folder = mkdtempSync(join(tmpdir(), "pb-upgrade-"));
  symlinkSync(join(packageRoot, "node_modules"), join(folder, "node_modules"));
  writeFileSync(
    join(folder, "nextly.config.ts"),
    [
      'import { defineConfig } from "nextly/config";',
      `import { pageBuilder } from ${JSON.stringify(join(packageRoot, "src/plugin.ts"))};`,
      `import { migrations } from ${JSON.stringify(join(packageRoot, "src/schema/migrations/index.ts"))};`,
      "",
      "const kept = Number(process.env.PB_MODULES ?? migrations.length);",
      "const plugin = pageBuilder();",
      "const schema = plugin.contributes?.schema;",
      "// The plugin as the release shipping `kept` modules declared it: the",
      "// tables its newest module's snapshot holds, and no others.",
      "const known = kept >= migrations.length ? undefined : new Set(",
      "  migrations[kept - 1].snapshot.sqlite.tables.map(table => table.name)",
      ");",
      "const shipped = known === undefined || schema === undefined ? plugin : {",
      "  ...plugin,",
      "  schemaVersion: migrations[kept - 1].schemaVersion,",
      "  contributes: {",
      "    ...plugin.contributes,",
      "    schema: {",
      "      ...schema,",
      "      migrations: migrations.slice(0, kept),",
      `      tables: (schema.tables ?? []).filter(table => known.has(${JSON.stringify(`${SCHEMA_PREFIX}__`)} + table.name)),`,
      "    },",
      "  },",
      "};",
      "export default defineConfig({ plugins: [shipped] });",
      "",
    ].join("\n"),
    { flag: "wx" }
  );
  return {
    nextly: (modules, ...args) => {
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        DATABASE_URL: database.url,
        DB_DIALECT: database.dialect,
      };
      delete environment.PB_MODULES;
      if (modules !== undefined) environment.PB_MODULES = String(modules);
      return run(join(packageRoot, "node_modules/.bin/nextly"), args, {
        cwd: folder,
        env: environment,
        timeout: 120_000,
      });
    },
    close: () => rmSync(folder, { recursive: true, force: true }),
  };
}

/** This plugin's ledger, as `nextly migrate:status` reads it. */
async function ledger(
  nextly: ReturnType<typeof project>["nextly"]
): Promise<LedgerEntry[]> {
  const { stdout } = await nextly(
    undefined,
    "migrate:status",
    "--json",
    "--plugin",
    PAGE_BUILDER_PLUGIN_NAME
  );
  const read = JSON.parse(stdout) as { migrations: LedgerEntry[] };
  return read.migrations.map(({ filename, status, appliedAt }) => ({
    filename,
    status,
    appliedAt,
  }));
}

/**
 * Rows written and read with SQL. An adapter made outside a booted site has
 * no registry of the plugin's tables, so its typed `insert` and `selectOne`
 * cannot address them. Every name here is a constant of this file; values
 * travel as parameters, and identifiers are quoted because MySQL reserves
 * `before`.
 */
function rowsOn(
  dialect: TestDialect,
  adapter: Awaited<ReturnType<typeof createAdapter>>
): {
  insert: (table: string, row: Record<string, string | null>) => Promise<void>;
  column: (table: string, id: string, column: string) => Promise<unknown>;
  /** The id and value of each row of `table` named `name`, by id. */
  named: (table: string, name: string) => Promise<string[]>;
} {
  const quote = (name: string) =>
    dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
  const slot = (index: number) =>
    dialect === "postgresql" ? `$${String(index + 1)}` : "?";
  return {
    insert: async (table, row) => {
      const names = Object.keys(row);
      await adapter.executeQuery(
        `INSERT INTO ${quote(table)} (${names.map(quote).join(", ")}) VALUES (${names.map((_, index) => slot(index)).join(", ")})`,
        names.map(name => row[name] ?? null)
      );
    },
    column: async (table, id, column) => {
      const found = await adapter.executeQuery<Record<string, unknown>>(
        `SELECT ${quote(column)} AS ${quote("read")} FROM ${quote(table)} WHERE ${quote("id")} = ${slot(0)}`,
        [id]
      );
      return found[0]?.read;
    },
    named: async (table, name) => {
      const found = await adapter.executeQuery<Record<string, unknown>>(
        `SELECT ${quote("id")}, ${quote("value")} FROM ${quote(table)} WHERE ${quote("name")} = ${slot(0)}`,
        [name]
      );
      return found.map(row => `${String(row.id)} ${String(row.value)}`).sort();
    },
  };
}

/** A module's ledger name. */
const ledgerName = (name: string) =>
  `plugin:${PAGE_BUILDER_PLUGIN_NAME}/${name}`;

/** A JSON column's value as a driver hands it back: parsed, or its text. */
function json(value: unknown): unknown {
  return typeof value === "string" ? (JSON.parse(value) as unknown) : value;
}

describe.each(getConfiguredTestDialects())(
  "an install upgrading to the breakpoint removal's tables (%s)",
  (dialect: TestDialect) => {
    it.each(RELEASES)(
      "applies only the modules after the release $release, keeps what was stored, and does nothing the second time",
      async ({ shipped, startedLockRow }) => {
        const folder = mkdtempSync(join(tmpdir(), "pb-upgrade-db-"));
        const database = await scratchDatabase(dialect, folder);
        const site = project(database);
        let opened: Awaited<ReturnType<typeof openAdapter>> | undefined;
        try {
          // The earlier release's install: the app's migration for the
          // collections and Singles the plugin declares, whose tables the
          // app's migrations create, then the deploy's migrate.
          const created = await site.nextly(
            shipped,
            "migrate:create",
            "initial"
          );
          expect(created.stdout).toContain("Created migration");
          const first = await site.nextly(shipped, "migrate");
          expect(first.stdout).toContain(
            `Plugin migrations: ${String(shipped)} applied`
          );
          // Read with the current release's list: the earlier modules
          // applied, the new ones listed and not applied.
          const before = await ledger(site.nextly);
          expect(before.map(entry => entry.filename)).toEqual(
            migrations.map(module => ledgerName(module.name))
          );
          expect(
            before.slice(0, shipped).every(entry => entry.status === "applied")
          ).toBe(true);
          expect(
            before.slice(shipped).every(entry => entry.status !== "applied")
          ).toBe(true);
          opened = await openAdapter(database);
          let { adapter } = opened;
          // CONTROL: the runs table only from schema 5, the fragments
          // table only from schema 6.
          const hadRuns =
            shipped > shippedBefore("_create_breakpoint_removals");
          expect(await adapter.tableExists(FRAGMENTS_TABLE)).toBe(
            shipped > shippedBefore("_create_breakpoint_removal_fragments")
          );
          expect(await adapter.tableExists(REMOVALS_TABLE)).toBe(hadRuns);
          // A removal stored before the upgrade, where the release had runs.
          if (hadRuns) {
            await rowsOn(dialect, adapter).insert(REMOVALS_TABLE, {
              id: "stored-before",
              removed_ids: '["mobile"]',
              before: "null",
              started_by: "user:upgrade",
              open_key: null,
            });
          }
          await rowsOn(dialect, adapter).insert(OPTIONS_TABLE, {
            id: "kept-option",
            name: "upgrade-probe",
            value: "kept",
          });
          // Where the release had the bindings report's tables: an index
          // mark set and a report check current, which the upgrade's reset
          // must forget, since the index's table it creates starts empty.
          const hadReport =
            shipped > shippedBefore("_create_binding_report_tables");
          if (hadReport) {
            await rowsOn(dialect, adapter).insert(OPTIONS_TABLE, {
              id: "filled-mark",
              name: "binding-uses-filled",
              value: "2",
            });
            await rowsOn(dialect, adapter).insert(RUNS_TABLE, {
              id: "full-run",
              name: "full",
              checked: "fingerprint-before",
            });
          }
          // CONTROL: migrating a release before the lock's module put no
          // lock row in place; one with it put one, where the dialect takes
          // a row lock.
          const seeded =
            shipped > shippedBefore("_seed_composition_graph_lock") &&
            dialect !== "sqlite";
          expect(
            await rowsOn(dialect, adapter).named(OPTIONS_TABLE, GRAPH_LOCK_ROW)
          ).toHaveLength(seeded ? 1 : 0);
          // The row a start of the earlier release put in place, where it
          // takes a row lock.
          const started = startedLockRow === true && dialect !== "sqlite";
          if (started) {
            await rowsOn(dialect, adapter).insert(OPTIONS_TABLE, {
              id: "lock-from-a-start",
              name: GRAPH_LOCK_ROW,
              value: "from-a-start",
            });
          }
          await opened.close();
          opened = undefined;

          // The upgrade.
          const upgrade = await site.nextly(undefined, "migrate");
          expect(upgrade.stdout).toContain(
            `Plugin migrations: ${String(migrations.length - shipped)} applied, 0 adopted, ${String(shipped)} already recorded`
          );

          opened = await openAdapter(database);
          adapter = opened.adapter;
          expect(await adapter.tableExists(REMOVALS_TABLE)).toBe(true);
          expect(await adapter.tableExists(FRAGMENTS_TABLE)).toBe(true);
          expect(await adapter.tableExists(USES_TABLE)).toBe(true);
          // One open run at a time: a second open row is refused, and any
          // number of closed ones are kept.
          const row = (id: string, openKey: string | null) => ({
            id,
            removed_ids: '["mobile"]',
            before: "null",
            started_by: "user:upgrade",
            open_key: openKey,
          });
          const rows = rowsOn(dialect, adapter);
          await rows.insert(REMOVALS_TABLE, row("open-1", "site"));
          await expect(
            rows.insert(REMOVALS_TABLE, row("open-2", "site"))
          ).rejects.toBeDefined();
          await rows.insert(REMOVALS_TABLE, row("done-1", null));
          await rows.insert(REMOVALS_TABLE, row("done-2", null));
          expect(await rows.column(REMOVALS_TABLE, "done-2", "open_key")).toBe(
            null
          );
          expect(await rows.column(REMOVALS_TABLE, "open-1", "phase")).toBe(
            "converting"
          );
          // A run marks the removal it undoes; any other run undoes nothing,
          // the one stored before the upgrade included.
          // A run's id, as every run is named: the column holds one whole.
          const undone = "0190a000-0000-7000-8000-0000000000d1";
          await rows.insert(REMOVALS_TABLE, {
            ...row("undo-1", null),
            undoes: undone,
          });
          expect(await rows.column(REMOVALS_TABLE, "undo-1", "undoes")).toBe(
            undone
          );
          expect(await rows.column(REMOVALS_TABLE, "done-1", "undoes")).toBe(
            null
          );
          if (hadRuns) {
            expect(
              await rows.column(REMOVALS_TABLE, "stored-before", "undoes")
            ).toBe(null);
          }
          // What a removal took out, with its JSON kept whole, and the shared
          // styles' row with no host.
          const fragment = {
            nodes: {
              t1: { styles: { base: { mobile: { color: "#1155cc" } } } },
            },
          };
          await rows.insert(FRAGMENTS_TABLE, {
            id: "fragment-1",
            run_id: "0190a000-0000-7000-8000-000000000001",
            document_key: "collection\u001fpages\u001fp1",
            host: JSON.stringify({
              kind: "collection",
              slug: "pages",
              id: "p1",
              path: ["content"],
            }),
            form: "draft",
            fragment: JSON.stringify(fragment),
          });
          await rows.insert(FRAGMENTS_TABLE, {
            id: "fragment-2",
            run_id: "0190a000-0000-7000-8000-000000000001",
            document_key: "site-style",
            host: null,
            form: "site",
            fragment: JSON.stringify({ classes: {}, overridden: [] }),
          });
          expect(
            json(await rows.column(FRAGMENTS_TABLE, "fragment-1", "fragment"))
          ).toEqual(fragment);
          expect(
            await rows.column(FRAGMENTS_TABLE, "fragment-2", "host")
          ).toBeNull();
          expect(
            await rows.column(FRAGMENTS_TABLE, "fragment-1", "created_at")
          ).not.toBeNull();
          // The row stored before the upgrade is as it was.
          expect(await rows.column(OPTIONS_TABLE, "kept-option", "value")).toBe(
            "kept"
          );
          // The index's mark and the report's current check forgotten, so
          // the next jobs pass fills the new table.
          if (hadReport) {
            expect(
              await rows.column(OPTIONS_TABLE, "filled-mark", "value")
            ).toBe("0");
            expect(await rows.column(RUNS_TABLE, "full-run", "checked")).toBe(
              null
            );
          }
          // The graph lock's row, once, where the dialect takes a row lock:
          // the one a start put there kept as it was, or else a new one.
          const lockRows = await rows.named(OPTIONS_TABLE, GRAPH_LOCK_ROW);
          if (dialect === "sqlite") {
            expect(lockRows).toEqual([]);
          } else if (started) {
            expect(lockRows).toEqual(["lock-from-a-start from-a-start"]);
          } else {
            expect(lockRows).toHaveLength(1);
          }

          // The earlier modules' records untouched, each new one applied once.
          const after = await ledger(site.nextly);
          expect(after.slice(0, shipped)).toEqual(before.slice(0, shipped));
          for (const module of migrations.slice(shipped)) {
            expect(
              after.filter(entry => entry.filename === ledgerName(module.name))
            ).toEqual([expect.objectContaining({ status: "applied" })]);
          }
          expect(after).toHaveLength(migrations.length);

          // Migrating again does nothing.
          const again = await site.nextly(undefined, "migrate");
          expect(again.stdout).toContain("Nothing to migrate");
          expect(await ledger(site.nextly)).toEqual(after);
          expect(await rows.named(OPTIONS_TABLE, GRAPH_LOCK_ROW)).toEqual(
            lockRows
          );
        } finally {
          await opened?.close();
          site.close();
          await database.drop();
          rmSync(folder, { recursive: true, force: true });
        }
      },
      300_000
    );

    it("drops the index of where documents bind a Single with its down step, and only it, and puts it back", async () => {
      const folder = mkdtempSync(join(tmpdir(), "pb-down-db-"));
      const database = await scratchDatabase(dialect, folder);
      const site = project(database);
      let opened: Awaited<ReturnType<typeof openAdapter>> | undefined;
      try {
        await site.nextly(undefined, "migrate:create", "initial");
        await site.nextly(undefined, "migrate");
        opened = await openAdapter(database);
        expect(await opened.adapter.tableExists(USES_TABLE)).toBe(true);
        const seeded = rowsOn(dialect, opened.adapter);
        await seeded.insert(OPTIONS_TABLE, {
          id: "kept-option",
          name: "down-probe",
          value: "kept",
        });
        // A site whose index was filled, and whose report's check is current.
        await seeded.insert(OPTIONS_TABLE, {
          id: "filled-mark",
          name: "binding-uses-filled",
          value: "1",
        });
        await seeded.insert(RUNS_TABLE, {
          id: "full-run",
          name: "full",
          checked: "fingerprint-before",
        });
        await opened.close();
        opened = undefined;

        // Back to before the table's own module, newest first: any module
        // added since, the reset's own data module, then the table's. Counted
        // from the list, so a module added later doesn't leave the table up.
        const tableModule = migrations.findIndex(
          module => module.name === BINDING_USES_MODULE
        );
        expect(tableModule).toBeGreaterThanOrEqual(0);
        await site.nextly(
          undefined,
          "migrate:down",
          "--plugin",
          PAGE_BUILDER_PLUGIN_NAME,
          "--step",
          String(migrations.length - tableModule),
          "--accept-data-loss"
        );
        opened = await openAdapter(database);
        expect(await opened.adapter.tableExists(USES_TABLE)).toBe(false);
        // The modules before it, and what they hold, are untouched.
        const rolled = rowsOn(dialect, opened.adapter);
        expect(await rolled.column(OPTIONS_TABLE, "kept-option", "value")).toBe(
          "kept"
        );
        // Forgotten with the index: the mark it was filled, and the report's
        // current check, so a table made again is filled again.
        expect(await rolled.column(OPTIONS_TABLE, "filled-mark", "value")).toBe(
          "0"
        );
        expect(await rolled.column(RUNS_TABLE, "full-run", "checked")).toBe(
          null
        );
        // Filled again, as the older release would, before migrating up.
        await opened.adapter.executeQuery(
          dialect === "mysql"
            ? "UPDATE `page_builder__site_options` SET `value` = '1' WHERE `id` = 'filled-mark'"
            : `UPDATE "page_builder__site_options" SET "value" = '1' WHERE "id" = 'filled-mark'`
        );
        const rolledBack = migrations
          .slice(tableModule)
          .map(module => module.name);
        expect(rolledBack[0]).toMatch(/_create_binding_uses_table$/);
        expect(rolledBack[1]).toMatch(/_reset_binding_uses_fill$/);
        const down = await ledger(site.nextly);
        for (const name of rolledBack) {
          expect(
            down.find(entry => entry.filename === ledgerName(name))?.status
          ).not.toBe("applied");
        }
        await opened.close();
        opened = undefined;

        const again = await site.nextly(undefined, "migrate");
        expect(again.stdout).toContain(
          `Plugin migrations: ${rolledBack.length} applied`
        );
        opened = await openAdapter(database);
        expect(await opened.adapter.tableExists(USES_TABLE)).toBe(true);
        // Made again, empty: not filled until a check fills it.
        expect(
          await rowsOn(dialect, opened.adapter).column(
            OPTIONS_TABLE,
            "filled-mark",
            "value"
          )
        ).toBe("0");
      } finally {
        await opened?.close();
        site.close();
        await database.drop();
        rmSync(folder, { recursive: true, force: true });
      }
    }, 300_000);

    // A database whose schema sync made every table, the plugin's own
    // included, as a development site's start and the browser suites' seed
    // make it, then `nextly plugins install --all`. The install must take
    // it: each schema module recorded as applied, and the index's reset, a
    // data module, run all the same. A module doing both, which this
    // plugin's table module once was, is refused there, since it can be
    // neither recorded nor run.
    it("installs over a database whose schema sync made the index's table, and still resets the index", async () => {
      const folder = mkdtempSync(join(tmpdir(), "pb-sync-db-"));
      const database = await scratchDatabase(dialect, folder);
      const site = project(database);
      let opened: Awaited<ReturnType<typeof openAdapter>> | undefined;
      try {
        await site.nextly(undefined, "db:sync");
        opened = await openAdapter(database);
        // CONTROL: sync made the index's table, and recorded no module.
        expect(await opened.adapter.tableExists(USES_TABLE)).toBe(true);
        const synced = await ledger(site.nextly);
        expect(synced.some(entry => entry.status === "applied")).toBe(false);
        // An index mark set and a report check current, as a start filling
        // the index leaves them.
        const seeded = rowsOn(dialect, opened.adapter);
        await seeded.insert(OPTIONS_TABLE, {
          id: "filled-mark",
          name: "binding-uses-filled",
          value: "2",
        });
        await seeded.insert(RUNS_TABLE, {
          id: "full-run",
          name: "full",
          checked: "fingerprint-before",
        });
        await opened.close();
        opened = undefined;

        const install = await site.nextly(
          undefined,
          "plugins",
          "install",
          "--all"
        );
        const installed = await ledger(site.nextly);
        expect(installed.map(entry => entry.filename)).toEqual(
          migrations.map(module => ledgerName(module.name))
        );
        expect(installed.every(entry => entry.status === "applied")).toBe(true);
        // Every module recorded, some run: the reset, a data module, among
        // them, where a schema module whose tables sync made is adopted,
        // recorded without running. Which of the others run differs by
        // dialect, so the count is read, not fixed.
        const counted = /Plugin migrations: (\d+) applied, (\d+) adopted/.exec(
          install.stdout
        );
        expect(counted, install.stdout).not.toBe(null);
        const ran = Number(counted?.[1]);
        expect(ran).toBeGreaterThan(0);
        expect(ran + Number(counted?.[2])).toBe(migrations.length);
        opened = await openAdapter(database);
        const rows = rowsOn(dialect, opened.adapter);
        // And nothing still says the index was filled before it. The same
        // command's start seeds the starter header and footer on this site,
        // and those writes start the bindings report's check of every
        // document, which may finish before the command ends: then the mark
        // is the one a complete check writes, and the check is recorded
        // against this site's schema, not the one seeded above.
        const mark = await rows.column(OPTIONS_TABLE, "filled-mark", "value");
        const checked = await rows.column(RUNS_TABLE, "full-run", "checked");
        if (mark === "0") {
          expect(checked).toBe(null);
        } else {
          expect(mark).toBe(String(BINDING_USES_FORMAT));
          expect(checked).not.toBe(null);
          expect(checked).not.toBe("fingerprint-before");
        }
        // Filled again, as the next jobs pass would.
        await opened.adapter.executeQuery(
          dialect === "mysql"
            ? "UPDATE `page_builder__site_options` SET `value` = '2' WHERE `id` = 'filled-mark'"
            : `UPDATE "page_builder__site_options" SET "value" = '2' WHERE "id" = 'filled-mark'`
        );
        await opened.close();
        opened = undefined;

        // Installing again runs nothing, the reset included: the mark the
        // jobs pass set stays.
        await site.nextly(undefined, "plugins", "install", "--all");
        expect(await ledger(site.nextly)).toEqual(installed);
        opened = await openAdapter(database);
        expect(
          await rowsOn(dialect, opened.adapter).column(
            OPTIONS_TABLE,
            "filled-mark",
            "value"
          )
        ).toBe("2");
      } finally {
        await opened?.close();
        site.close();
        await database.drop();
        rmSync(folder, { recursive: true, force: true });
      }
    }, 300_000);
  }
);
