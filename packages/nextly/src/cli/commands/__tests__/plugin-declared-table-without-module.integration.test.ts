/**
 * A plugin declaring a table its own migration modules do not create, on every configured dialect:
 * every command that runs plugin modules refuses before any of them runs, naming the plugin, the
 * table and the module to generate, rather than let a later module, its own or a dependent
 * plugin's, fail on the missing table with the database's own error. A start goes on and says so,
 * since refusing would leave the app's own pending files unapplied.
 *
 * Plugin A declares two tables and ships one module that creates only one; plugin B depends on A
 * and keys its table to A's missing one. `nextly migrate`, its dry run and `nextly plugins install`
 * each refuse, and no module of either plugin has run; where somebody made the table by hand they
 * go on with a warning.
 * A production start that runs its own migrations logs it as an error and applies the app's files;
 * a development start applies them too, and makes the table. With A's module regenerated for both tables, `nextly migrate` applies both plugins'
 * modules; and a plugin whose second module renames its first module's table to the declared name
 * runs as before, keeping the table's rows.
 *
 * The configuration is what the loader makes of it: the plugin list goes through the resolution
 * the loader and the boot share. The modules come from the real generator, but for the rename,
 * which the generator does not write and is written here as a plugin author writes one.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/** What the config file says now: what `loadConfig` returns for it. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: loaded.config,
    appConfig: loaded.config,
    configPath: "/virtual/nextly.config.ts",
    dependencies: [],
  }),
}));

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineConfig } from "../../../config";
import { shutdownServices } from "../../../di/register";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import { buildExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import { col, defineTable } from "../../../domains/schema/extension/dsl";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import {
  migrationChecksum,
  type MigrationContent,
  type PluginMigration,
} from "../../../domains/schema/migrate/plugin/plugin-migration";
import { buildPluginMigration } from "../../../domains/schema/migrate-create/generate-plugin";
import type { TableSpec } from "../../../domains/schema/pipeline/diff/types";
import { getNextly, shutdownNextly, startSettled } from "../../../init";
import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../init/schema-snapshot-cache";
import { getCoreVersion } from "../../../plugins/core-version";
import { pluginConsentFromConfig } from "../../../plugins/plugin-consent";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  resolveDeclaredPlugins,
  resolveTransformedPlugins,
} from "../../../plugins/resolve";
import { applyPluginSchemaContributions } from "../../../plugins/schema/apply-contributions";
import { getConfiguredTestDialects } from "../../../plugins/test-nextly";
import { CORE_TABLE_NAMES } from "../../../schemas/index";
import { _resetEnvCache } from "../../../shared/lib/env";
import { sanitizeConfig } from "../../../shared/types/config";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { openCollectionRegistry } from "../db-sync-registry";
import { runMigrate } from "../migrate";
import { runPluginInstall } from "../plugin-lifecycle-runner";

const ALL = ["postgresql", "mysql", "sqlite"] as const;
type Dialect = (typeof ALL)[number];
type ByDialect<T> = Record<Dialect, T>;

const A = "@acme/pa";
const B = "@acme/pb";
const C = "@acme/pc";

const notes = defineTable("notes", {
  id: col.id(),
  label: col.shortText({ nullable: true }),
});
const tags = defineTable("tags", {
  id: col.id(),
  label: col.shortText({ nullable: true }),
});
/** B's table, keyed to A's `tags`. */
const links = defineTable(
  "links",
  { id: col.id(), tagId: col.varchar(36, { nullable: true }) },
  {
    foreignKeys: [
      {
        columns: ["tagId"],
        references: { table: "pa__tags", columns: ["id"] },
        onDelete: "set null",
      },
    ],
  }
);
/** C's table under the name its first release gave it, and under the one its second does. */
const oldNamed = defineTable("old", {
  id: col.id(),
  label: col.shortText({ nullable: true }),
});
const freshNamed = defineTable("fresh", {
  id: col.id(),
  label: col.shortText({ nullable: true }),
});

/** Each plugin's tables as `buildExtensionSchema` compiles them, by dialect. */
async function compiled(
  plugins: Array<{ id: string; tables: ReturnType<typeof defineTable>[] }>
): Promise<ByDialect<TableSpec[]>> {
  const out = {} as ByDialect<TableSpec[]>;
  for (const dialect of ALL) {
    out[dialect] = (
      await buildExtensionSchema({
        dialect,
        coreTableNames: CORE_TABLE_NAMES,
        entities: [],
        pluginPrefixes: new Map([
          [A, "pa"],
          [B, "pb"],
          [C, "pc"],
        ]),
        dependencies: new Map([[B, new Set([A])]]),
        plugins: plugins.map(plugin => ({
          owner: { kind: "plugin" as const, id: plugin.id },
          tables: plugin.tables,
        })),
      })
    ).specs;
  }
  return out;
}

/** `specs` of each dialect narrowed to the tables named. */
function only(
  specs: ByDialect<TableSpec[]>,
  ...names: string[]
): ByDialect<TableSpec[]> {
  const out = {} as ByDialect<TableSpec[]>;
  for (const dialect of ALL) {
    out[dialect] = specs[dialect].filter(spec => names.includes(spec.name));
  }
  return out;
}

/** One module, sealed by the generator. */
function generated(args: {
  plugin: string;
  version: number;
  name: string;
  second: number;
  tablesByDialect: ByDialect<TableSpec[]>;
  existing?: PluginMigration[];
}): PluginMigration {
  const built = buildPluginMigration({
    pluginName: args.plugin,
    schemaVersion: args.version,
    name: args.name,
    now: new Date(Date.UTC(2026, 11, 30, 10, 0, args.second)),
    tablesByDialect: args.tablesByDialect,
    existing: args.existing ?? [],
  });
  if (built === null) throw new Error(`no module generated for ${args.name}`);
  return built.module;
}

/**
 * C's second module, written by hand as `migrate:create --plugin --blank` leaves it for the SQL an
 * author writes: the generator refuses to drop a table an earlier module created, and names a
 * rename as the author's to write. Its sides are the first module's tables and the renamed one's.
 */
function renameModule(first: PluginMigration): PluginMigration {
  // Generated alone, only for the renamed table's shape on each dialect.
  const base = generated({
    plugin: C,
    version: 2,
    name: "fresh",
    second: 3,
    tablesByDialect: only(freshSpecs, "pc__fresh"),
  });
  const quoted = (dialect: Dialect, name: string) =>
    dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
  const renameOn = (dialect: Dialect, from: string, to: string) => ({
    up: [
      `ALTER TABLE ${quoted(dialect, from)} RENAME TO ${quoted(dialect, to)}`,
    ],
    down: [
      `ALTER TABLE ${quoted(dialect, to)} RENAME TO ${quoted(dialect, from)}`,
    ],
  });
  const content: MigrationContent = {
    name: base.name,
    schemaVersion: base.schemaVersion,
    dialects: {
      postgresql: renameOn("postgresql", "pc__old", "pc__fresh"),
      mysql: renameOn("mysql", "pc__old", "pc__fresh"),
      sqlite: renameOn("sqlite", "pc__old", "pc__fresh"),
    },
    snapshot: base.snapshot,
    before: first.snapshot,
  };
  return { ...content, checksum: migrationChecksum(content) };
}

/** `module` as an author writes one by hand: each of its tables created `IF NOT EXISTS`. */
function ifAbsent(module: PluginMigration): PluginMigration {
  const { checksum: _sealed, ...content } = module;
  const guarded = (dialect: Dialect) => ({
    ...content.dialects[dialect],
    up: content.dialects[dialect].up.map(statement =>
      statement.replace(/^CREATE TABLE (?!IF )/, "CREATE TABLE IF NOT EXISTS ")
    ),
  });
  const rewritten: MigrationContent = {
    ...content,
    dialects: {
      postgresql: guarded("postgresql"),
      mysql: guarded("mysql"),
      sqlite: guarded("sqlite"),
    },
  };
  return { ...rewritten, checksum: migrationChecksum(rewritten) };
}

let freshSpecs: ByDialect<TableSpec[]>;
let modules: {
  aNotesOnly: PluginMigration;
  aBoth: PluginMigration;
  bLinks: PluginMigration;
  cOld: PluginMigration;
  cRename: PluginMigration;
};

beforeAll(async () => {
  const aSpecs = await compiled([{ id: A, tables: [notes, tags] }]);
  const withB = await compiled([
    { id: A, tables: [notes, tags] },
    { id: B, tables: [links] },
  ]);
  const oldSpecs = await compiled([{ id: C, tables: [oldNamed] }]);
  freshSpecs = await compiled([{ id: C, tables: [freshNamed] }]);
  const cOld = generated({
    plugin: C,
    version: 1,
    name: "old",
    second: 2,
    tablesByDialect: only(oldSpecs, "pc__old"),
  });
  modules = {
    // A's one module, generated while it declared `notes` alone.
    aNotesOnly: generated({
      plugin: A,
      version: 1,
      name: "notes",
      second: 0,
      tablesByDialect: only(aSpecs, "pa__notes"),
    }),
    aBoth: generated({
      plugin: A,
      version: 1,
      name: "notes_and_tags",
      second: 0,
      tablesByDialect: only(aSpecs, "pa__notes", "pa__tags"),
    }),
    bLinks: generated({
      plugin: B,
      version: 1,
      name: "links",
      second: 1,
      tablesByDialect: only(withB, "pb__links"),
    }),
    cOld,
    cRename: renameModule(cOld),
  };
});

/** What `nextly.config.ts` says: the plugins it lists, each with the modules it ships. */
interface Site {
  /** A's modules, and B beside it where given. */
  a?: readonly PluginMigration[];
  /** The tables A declares: both, unless its earlier release's `notes` alone. */
  aTables?: ReturnType<typeof defineTable>[];
  withB?: boolean;
  /** C's modules, and the table its newest release declares. */
  c?: {
    ships: readonly PluginMigration[];
    table: ReturnType<typeof defineTable>;
  };
}

function written(site: Site) {
  const plugins = [
    ...(site.a === undefined
      ? []
      : [
          definePlugin({
            name: A,
            version: "1.0.0",
            nextly: "*",
            schemaVersion: 1,
            contributes: {
              schema: {
                prefix: "pa",
                tables: site.aTables ?? [notes, tags],
                migrations: [...site.a],
              },
            },
          }),
        ]),
    ...(site.withB === true
      ? [
          definePlugin({
            name: B,
            version: "1.0.0",
            nextly: "*",
            schemaVersion: 1,
            dependsOn: { [A]: "^1.0.0" },
            contributes: {
              schema: {
                prefix: "pb",
                tables: [links],
                migrations: [modules.bLinks],
              },
            },
          }),
        ]
      : []),
    ...(site.c === undefined
      ? []
      : [
          definePlugin({
            name: C,
            version: "1.0.0",
            nextly: "*",
            schemaVersion: site.c.ships.at(-1)?.schemaVersion ?? 1,
            contributes: {
              schema: {
                prefix: "pc",
                tables: [site.c.table],
                migrations: [...site.c.ships],
              },
            },
          }),
        ]),
  ];
  return { collections: [], plugins };
}

/** The configuration as the loader hands it to a command. */
function asLoaded(site: Site): unknown {
  const config = defineConfig(written(site) as never);
  const resolution = {
    coreVersion: getCoreVersion(),
    consent: pluginConsentFromConfig(config),
  };
  const declared = resolveDeclaredPlugins(config.plugins ?? [], resolution);
  const { plugins } = resolveTransformedPlugins(
    { plugins: declared.plugins },
    { ...resolution, declared: declared.preSetup }
  ).config;
  const folded = applyPluginSchemaContributions(config as never, plugins);
  return {
    ...config,
    ...folded,
    plugins,
    db: { ...config.db, migrationsDir: "./migrations" },
  };
}

/** The refusal every road gives for A's missing table. */
const REFUSAL =
  /Plugin "@acme\/pa" declares the table pa__tags, which none of its migration modules creates\. Nothing was run[\s\S]*Generate a module for it with `nextly migrate:create --plugin <entry>`[\s\S]*use a release of it that ships a module for it, or the release before/;

for (const dialect of getConfiguredTestDialects()) {
  describe(`a plugin table no module of its own creates (${dialect})`, () => {
    let dir: string;
    let drop: () => Promise<void>;
    let adapter: DrizzleAdapter;
    let close: () => Promise<void>;

    /** Runs a command with nobody to ask; answers what it threw, or undefined where it ran. */
    async function command(
      run: (context: CommandContext) => Promise<void>
    ): Promise<{ thrown: unknown; said: string }> {
      clearCachedSnapshot();
      clearLiveSnapshots();
      setNonInteractive(true);
      const said: string[] = [];
      const say = (message: string) => {
        said.push(message);
      };
      const exit = vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`the command exited ${String(code)}`);
      });
      try {
        await run({
          logger: {
            ...createLogger({ quiet: true }),
            info: say,
            success: say,
            warn: say,
            error: say,
          },
          options: {},
          cwd: dir,
        } as CommandContext);
        return { thrown: undefined, said: said.join("\n") };
      } catch (error) {
        return { thrown: error, said: said.join("\n") };
      } finally {
        exit.mockRestore();
        setNonInteractive(false);
      }
    }

    const migrate = (site: Site, options: Record<string, unknown> = {}) => {
      loaded.config = asLoaded(site);
      return command(context =>
        runMigrate(
          { cwd: dir, throwOnFailure: true, ...options } as never,
          context
        )
      );
    };

    /** What a refused command said and threw, as one text. */
    const told = (ran: { thrown: unknown; said: string }) =>
      `${ran.thrown instanceof Error ? ran.thrown.message : String(ran.thrown)}\n${ran.said}`;

    /** The ledger's rows for a plugin's modules, by module name. */
    async function ledger(plugin: string): Promise<string[]> {
      if (!(await adapter.tableExists("nextly_schema_events"))) return [];
      const rows = await new SchemaEventsRepository(
        adapter.getDrizzle(),
        dialect
      ).listFileApplies();
      return rows
        .filter(row => row.filename?.startsWith(`plugin:${plugin}/`))
        .map(row => `${row.filename ?? ""} ${row.status}`)
        .sort();
    }

    /** Which of the plugins' tables the database holds. */
    async function tablesThere(): Promise<string[]> {
      const there: string[] = [];
      for (const table of ["pa__notes", "pa__tags", "pb__links"]) {
        if (await adapter.tableExists(table)) there.push(table);
      }
      return there;
    }

    /** Nothing of either plugin ran: no ledger row, no table. */
    async function expectNothingRan(): Promise<void> {
      expect(await ledger(A)).toEqual([]);
      expect(await ledger(B)).toEqual([]);
      expect(await tablesThere()).toEqual([]);
    }

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-plugin-tables-"));
      mkdirSync(join(dir, "migrations"));
      let url = `file:${join(dir, "test.db")}`;
      drop = async () => {};
      close = async () => {};
      if (dialect !== "sqlite") {
        const scratch = await createScratchDatabase(dialect, "nextly_ptm");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      vi.spyOn(process, "cwd").mockReturnValue(dir);
      const opened = await openCollectionRegistry(
        createLogger({ quiet: true })
      );
      if (opened === undefined) throw new Error("the database is not there");
      adapter = opened.adapter;
      close = () => opened.adapter.disconnect();
    }, 180_000);

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      vi.restoreAllMocks();
      try {
        await close().catch(() => {});
        await drop();
      } finally {
        vi.unstubAllEnvs();
        _resetEnvCache();
        rmSync(dir, { recursive: true, force: true });
      }
    }, 180_000);

    const missingTags: Site = { a: [], withB: true };

    it("refuses `nextly migrate` before any module runs, naming the plugin and the table", async () => {
      const ran = await migrate({ ...missingTags, a: [modules.aNotesOnly] });

      expect(ran.thrown).toBeDefined();
      expect(told(ran)).toMatch(REFUSAL);
      await expectNothingRan();
    }, 240_000);

    it("refuses the dry run the same way", async () => {
      const ran = await migrate(
        { ...missingTags, a: [modules.aNotesOnly] },
        { dryRun: true }
      );

      expect(ran.thrown).toBeDefined();
      expect(told(ran)).toMatch(REFUSAL);
      await expectNothingRan();
    }, 240_000);

    /** `nextly plugins install` of A, over the site `site` describes. */
    const install = (site: Site) => {
      loaded.config = asLoaded(site);
      return command(context => runPluginInstall(A, {}, context));
    };

    it("refuses `nextly plugins install` the same way", async () => {
      // A database `nextly migrate` has prepared, as an install requires.
      const prepared = await migrate({});
      expect(prepared.thrown, told(prepared)).toBeUndefined();

      const ran = await install({ ...missingTags, a: [modules.aNotesOnly] });

      expect(ran.thrown).toBeDefined();
      expect(told(ran)).toMatch(REFUSAL);
      await expectNothingRan();
    }, 240_000);

    it("lets `nextly migrate` and its dry run go on where somebody made the table by hand, with a warning", async () => {
      await adapter.executeQuery(
        "CREATE TABLE pa__tags (id varchar(36) PRIMARY KEY, label text)"
      );
      const site: Site = { a: [modules.aNotesOnly] };
      const warned =
        /declares the table pa__tags, which none of its migration modules creates\. This database has it already, so the run goes on, but the next database built from these modules would lack it/;

      const previewed = await migrate(site, { dryRun: true });
      expect(previewed.thrown, told(previewed)).toBeUndefined();
      expect(previewed.said).toMatch(warned);
      expect(await ledger(A)).toEqual([]);

      const ran = await migrate(site);
      expect(ran.thrown, told(ran)).toBeUndefined();
      expect(ran.said).toMatch(warned);
      expect(await ledger(A)).toEqual([
        `plugin:${A}/${modules.aNotesOnly.name} applied`,
      ]);
      expect(await tablesThere()).toEqual(["pa__notes", "pa__tags"]);
    }, 240_000);

    /** The app's own pending migration, which a start applies. */
    const writeAppMigration = () =>
      writeFileSync(
        join(dir, "migrations", "20260101_000000_app_extra.sql"),
        "-- UP\nCREATE TABLE app_extra (id integer);\n-- DOWN\nDROP TABLE app_extra;\n"
      );

    /**
     * A start of A's next release, which declares `tags` too and ships the same module, over a
     * database where the release before is installed and the app has a pending migration. Answers
     * what the start logged, by level.
     */
    async function startWithMissingTable(
      env: "production" | "development"
    ): Promise<{ errors: string; warnings: string }> {
      const prepared = await migrate({});
      expect(prepared.thrown, told(prepared)).toBeUndefined();
      const installed = await install({
        a: [modules.aNotesOnly],
        aTables: [notes],
      });
      expect(installed.thrown, told(installed)).toBeUndefined();
      writeAppMigration();
      const site: Site = { a: [modules.aNotesOnly] };
      loaded.config = asLoaded(site);
      vi.stubEnv("NODE_ENV", env);
      _resetEnvCache();
      // The start's own log, which the fallback logger writes to the console.
      const errors: string[] = [];
      const warnings: string[] = [];
      vi.spyOn(console, "error").mockImplementation((...line: unknown[]) => {
        errors.push(line.map(String).join(" "));
      });
      vi.spyOn(console, "warn").mockImplementation((...line: unknown[]) => {
        warnings.push(line.map(String).join(" "));
      });
      const config = sanitizeConfig(defineConfig(written(site) as never));
      await getNextly({
        config: {
          ...config,
          db: {
            ...config.db,
            migrationsDir: "./migrations",
            runMigrationsOnBoot: true,
          },
        } as never,
      });
      await startSettled();
      return { errors: errors.join("\n"), warnings: warnings.join("\n") };
    }

    it("lets a production start go on, logs the missing table as an error with what to do, and applies the app's pending files", async () => {
      const logged = await startWithMissingTable("production");

      expect(logged.errors).toMatch(
        /Plugin "@acme\/pa" declares the table pa__tags, which none of its migration modules creates\. This start goes on without it, and whatever uses it fails[\s\S]*use a release of it that ships a module for it, or the release before/
      );
      expect(logged.errors).not.toMatch(/Boot migrations failed/);
      expect(await adapter.tableExists("app_extra")).toBe(true);
      expect(await adapter.tableExists("pa__tags")).toBe(false);
    }, 240_000);

    it("lets a development start go on, applies the app's pending files, and makes the table", async () => {
      const logged = await startWithMissingTable("development");

      expect(logged.warnings).not.toMatch(/Migration auto-apply skipped/);
      expect(await adapter.tableExists("app_extra")).toBe(true);
      expect(await adapter.tableExists("pa__tags")).toBe(true);
      // And its author is told what a release still needs.
      expect(logged.warnings).toMatch(
        /Plugin "@acme\/pa" declares the table pa__tags[\s\S]*the next database built from these modules would lack it[\s\S]*nextly migrate:create --plugin/
      );
    }, 240_000);

    it("runs a plugin whose hand-written module creates its tables with IF NOT EXISTS", async () => {
      const byHand = ifAbsent(modules.aBoth);
      const creates = byHand.dialects[dialect].up.filter(statement =>
        statement.startsWith("CREATE TABLE IF NOT EXISTS ")
      );
      expect(creates).toHaveLength(2);

      const ran = await migrate({ a: [byHand] });

      expect(ran.thrown, told(ran)).toBeUndefined();
      expect(await tablesThere()).toEqual(["pa__notes", "pa__tags"]);
    }, 240_000);

    it("applies both plugins' modules once A's module creates both its tables", async () => {
      const ran = await migrate({ ...missingTags, a: [modules.aBoth] });

      expect(ran.thrown, told(ran)).toBeUndefined();
      expect(await ledger(A)).toEqual([
        `plugin:${A}/${modules.aBoth.name} applied`,
      ]);
      expect(await ledger(B)).toEqual([
        `plugin:${B}/${modules.bLinks.name} applied`,
      ]);
      expect(await tablesThere()).toEqual([
        "pa__notes",
        "pa__tags",
        "pb__links",
      ]);
    }, 240_000);

    it("runs a plugin whose second module renames its first module's table to the declared name, keeping its rows", async () => {
      const first = await migrate({
        c: { ships: [modules.cOld], table: oldNamed },
      });
      expect(first.thrown, told(first)).toBeUndefined();
      await adapter.executeQuery(
        "INSERT INTO pc__old (id, label) VALUES ('c-1', 'Kept')"
      );

      const second = await migrate({
        c: { ships: [modules.cOld, modules.cRename], table: freshNamed },
      });

      expect(second.thrown, told(second)).toBeUndefined();
      expect(await ledger(C)).toEqual([
        `plugin:${C}/${modules.cOld.name} applied`,
        `plugin:${C}/${modules.cRename.name} applied`,
      ]);
      expect(
        await adapter.executeQuery<{ label: string }>(
          "SELECT label FROM pc__fresh"
        )
      ).toEqual([{ label: "Kept" }]);
    }, 240_000);
  });
}
