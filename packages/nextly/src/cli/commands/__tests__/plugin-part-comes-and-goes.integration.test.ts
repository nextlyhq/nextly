/**
 * A plugin's optional part that brings tables, through the life of a site that keeps migration
 * files, on every configured dialect: the line that turns it on goes in, comes out and goes in
 * again. Its tables and their rows are never touched while it is off, and a later
 * `nextly migrate` runs; a migration that is truly gone from the plugin is refused still, with
 * the part on or off; and a start, in production and in development, serves the site with the
 * line out.
 *
 * The configuration is what the loader makes of it: the plugin list goes through the resolution
 * the loader and the boot share, and its entities through the same fold. Only the file is not
 * read. Each case owns its database: a throwaway one on PostgreSQL and MySQL, a temporary file on
 * SQLite.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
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
import { defineCollection, defineConfig, text } from "../../../config";
import { shutdownServices } from "../../../di/register";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import { buildExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import { col, defineTable } from "../../../domains/schema/extension/dsl";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import type { PluginMigration } from "../../../domains/schema/migrate/plugin/plugin-migration";
import { buildPluginMigration } from "../../../domains/schema/migrate-create/generate-plugin";
import { getNextly, shutdownNextly, startSettled } from "../../../init";
import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../init/schema-snapshot-cache";
import type { PluginAllowedPart } from "../../../plugins/context/definition";
import { getCoreVersion } from "../../../plugins/core-version";
import { pluginConsentFromConfig } from "../../../plugins/plugin-consent";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  resolveDeclaredPlugins,
  resolveTransformedPlugins,
} from "../../../plugins/resolve";
import { applyPluginSchemaContributions } from "../../../plugins/schema/apply-contributions";
import {
  createTestNextly,
  getConfiguredTestDialects,
} from "../../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../../route-handler/auth-handler";
import { resetPluginRouteRegistry } from "../../../plugins/routes/route-registry";
import type { PluginRouteContext } from "../../../plugins/routes/route-types";
import { createDynamicHandlers } from "../../../routeHandler";
import { CORE_TABLE_NAMES } from "../../../schemas/index";
import { _resetEnvCache } from "../../../shared/lib/env";
import { sanitizeConfig } from "../../../shared/types/config";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { openCollectionRegistry } from "../db-sync-registry";
import { runMigrate } from "../migrate";
import { runMigrateCreate } from "../migrate-create";
import { runMigrateDown } from "../migrate-down";
import { runMigrateStatus } from "../migrate-status";
import {
  runPluginInstallAll,
  runPluginUninstall,
} from "../plugin-lifecycle-runner";

const PLUGIN = "@test/pcg-door";
const LINE = `auth: { aiAppPassPlugins: ["${PLUGIN}"] }`;
const APPS_TABLE = "pcg__apps";

/** The part's table as its first release makes it, and with the column its second adds. */
const appsTable = (newer: boolean) =>
  defineTable("apps", {
    id: col.id(),
    label: col.shortText(),
    ...(newer ? { note: col.shortText({ nullable: true }) } : {}),
  });

/** The part's two modules, sealed by the generator. */
async function generateModules(): Promise<PluginMigration[]> {
  const made: PluginMigration[] = [];
  for (const newer of [false, true]) {
    const tablesByDialect = {} as Parameters<
      typeof buildPluginMigration
    >[0]["tablesByDialect"];
    for (const dialect of ["postgresql", "mysql", "sqlite"] as const) {
      tablesByDialect[dialect] = (
        await buildExtensionSchema({
          dialect,
          coreTableNames: CORE_TABLE_NAMES,
          entities: [],
          pluginPrefixes: new Map([[PLUGIN, "pcg"]]),
          plugins: [
            {
              owner: { kind: "plugin", id: PLUGIN },
              tables: [appsTable(newer)],
            },
          ],
        })
      ).specs;
    }
    const built = buildPluginMigration({
      pluginName: PLUGIN,
      schemaVersion: newer ? 2 : 1,
      name: newer ? "note" : "apps",
      now: new Date(Date.UTC(2026, 11, 7, 10, 0, newer ? 1 : 0)),
      tablesByDialect,
      existing: [...made],
    });
    if (built === null) throw new Error("no module generated");
    made.push(built.module);
  }
  return made;
}

let modules: PluginMigration[];
/** Each start of the part, counted. */
let partStarts = 0;

/** A public route answering what its handler reads of the part: whether the capability is there. */
const saysItsPart = (path: string) => ({
  method: "GET" as const,
  path,
  public: true,
  handler: (_request: Request, ctx: PluginRouteContext) =>
    Response.json({ on: ctx.auth.aiAppPasses !== undefined }),
});

/** The part, shipping `ships` of its modules, its table as the newest of them leaves it. */
function partWith(ships: readonly PluginMigration[]): PluginAllowedPart {
  const newest = ships.at(-1)?.schemaVersion;
  return {
    ...(newest === undefined ? {} : { schemaVersion: newest }),
    capabilities: { auth: { aiAppPasses: true } },
    contributes: {
      routes: [saysItsPart("/sign-in")],
      ...(newest === undefined
        ? {}
        : {
            schema: {
              prefix: "pcg",
              tables: [appsTable(newest === 2)],
              migrations: [...ships],
            },
          }),
    },
    init: () => {
      partStarts += 1;
    },
  };
}

/** What `nextly.config.ts` says: the plugin, the line that turns its part on or not, and the app's own collection. */
interface Site {
  on: boolean;
  /** The part's modules as this release ships them. */
  ships?: readonly PluginMigration[];
  /** A field a later change of the app's adds. */
  later?: boolean;
}

function written({ on, ships = [modules[0]], later = false }: Site) {
  return {
    collections: [
      defineCollection({
        slug: "pcg_notes",
        fields: [
          text({ name: "body" }),
          ...(later ? [text({ name: "footer" })] : []),
        ],
      }),
    ],
    ...(on ? { auth: { aiAppPassPlugins: [PLUGIN] } } : {}),
    plugins: [
      definePlugin({
        name: PLUGIN,
        version: "1.0.0",
        nextly: "*",
        contributes: {
          routes: [saysItsPart("/status")],
          collections: [
            defineCollection({
              slug: "pcg_speakers",
              fields: [text({ name: "name" })],
            }),
          ],
        },
        whenAllowed: { aiAppPasses: partWith(ships) },
      }),
    ],
  };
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

beforeAll(async () => {
  modules = await generateModules();
});

for (const dialect of getConfiguredTestDialects()) {
  describe(`a plugin's part that comes and goes with its line (${dialect})`, () => {
    let dir: string;
    let drop: () => Promise<void>;
    let adapter: DrizzleAdapter;
    let close: () => Promise<void>;

    /** Runs a command with nobody to ask, answering what it said and refusing any exit but 0. */
    async function command(
      run: (context: CommandContext) => Promise<void>
    ): Promise<string[]> {
      clearCachedSnapshot();
      clearLiveSnapshots();
      setNonInteractive(true);
      const said: string[] = [];
      const say = (message: string) => {
        said.push(message);
      };
      const finished = new Error("the command exited 0");
      const exit = vi.spyOn(process, "exit").mockImplementation(code => {
        if (code === 0 || code === undefined) throw finished;
        throw new Error(
          `the command exited ${String(code)}: ${said.join("\n")}`
        );
      });
      try {
        await run({
          logger: {
            ...createLogger({ quiet: true }),
            info: say,
            success: say,
            error: say,
          },
          options: {},
          cwd: dir,
        } as CommandContext);
      } catch (error) {
        if (error !== finished) throw error;
      } finally {
        exit.mockRestore();
        setNonInteractive(false);
      }
      return said;
    }

    const create = (name: string, site: Site) => {
      loaded.config = asLoaded(site);
      return command(context =>
        runMigrateCreate(name, { cwd: dir } as never, context)
      );
    };
    const migrate = (site: Site, options: Record<string, unknown> = {}) => {
      loaded.config = asLoaded(site);
      return command(context =>
        runMigrate(
          { cwd: dir, throwOnFailure: true, ...options } as never,
          context
        )
      );
    };
    const installAll = (site: Site) => {
      loaded.config = asLoaded(site);
      return command(context => runPluginInstallAll({ cwd: dir }, context));
    };

    /** The ledger's rows for the plugin's modules, by module name. */
    async function ran(): Promise<string[]> {
      const rows = await new SchemaEventsRepository(
        adapter.getDrizzle(),
        dialect
      ).listFileApplies();
      return rows
        .filter(row => row.filename?.startsWith(`plugin:${PLUGIN}/`))
        .map(row => (row.filename ?? "").split("/").at(-1) ?? "")
        .sort();
    }
    const rows = () =>
      adapter.executeQuery<{ label: string }>(
        `SELECT label FROM ${APPS_TABLE}`
      );
    const files = () =>
      readdirSync(join(dir, "migrations")).filter(name => name.endsWith(".sql"))
        .length;

    /** The site with the line in, migrated and holding a row in the part's table. */
    async function withPartInUse(
      ships: readonly PluginMigration[] = [modules[0]]
    ): Promise<void> {
      await create("first", { on: true, ships });
      await migrate({ on: true, ships });
      await adapter.executeQuery(
        `INSERT INTO ${APPS_TABLE} (id, label) VALUES ('app-1', 'Kept')`
      );
    }

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-part-"));
      mkdirSync(join(dir, "migrations"));
      let url = `file:${join(dir, "test.db")}`;
      drop = async () => {};
      close = async () => {};
      if (dialect !== "sqlite") {
        const scratch = await createScratchDatabase(dialect, "nextly_pcg");
        url = scratch.url;
        drop = scratch.drop;
      }
      partStarts = 0;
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
      resetDispatcherForTests();
      // A process of its own has no route registered before it starts.
      resetPluginRouteRegistry();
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

    it("keeps its tables and rows while the line is out, and finds them when it is back", async () => {
      await withPartInUse();
      expect(await ran()).toEqual([modules[0].name]);
      const filesWithPart = files();

      // The line out: nothing to write, and a migrate that says so in one line.
      await create("line_out", { on: false });
      expect(files()).toBe(filesWithPart);
      const said = await migrate({ on: false });
      const about = said.filter(line => line.includes(PLUGIN));
      expect(about).toEqual([
        `The part "aiAppPasses" of plugin "${PLUGIN}" is off, and its tables are kept. To turn it on, add this line to nextly.config.ts: ${LINE}`,
      ]);
      expect(await rows()).toEqual([{ label: "Kept" }]);

      // A later change of the app's own runs, beside a table it says nothing of.
      await create("later", { on: false, later: true });
      expect(files()).toBe(filesWithPart + 1);
      await migrate({ on: false, later: true });
      expect(await rows()).toEqual([{ label: "Kept" }]);
      expect(await ran()).toEqual([modules[0].name]);

      // Back in, with a module the plugin shipped meanwhile: only that one runs.
      const both = { on: true, later: true, ships: modules };
      expect(
        (await migrate(both)).filter(line => line.includes("is off"))
      ).toEqual([]);
      expect(await ran()).toEqual(modules.map(module => module.name));
      expect(
        await adapter.executeQuery(`SELECT label, note FROM ${APPS_TABLE}`)
      ).toEqual([{ label: "Kept", note: null }]);
      await migrate(both);
      expect(await ran()).toEqual(modules.map(module => module.name));
    }, 240_000);

    it("previews the same with a dry run", async () => {
      await withPartInUse();
      const said = await migrate({ on: false }, { dryRun: true });
      expect(said.filter(line => line.includes("is off"))).toHaveLength(1);
      expect(await rows()).toEqual([{ label: "Kept" }]);
    }, 240_000);

    it("says nothing of a part that never ran here", async () => {
      await create("first", { on: false });
      const said = await migrate({ on: false });
      expect(said.filter(line => line.includes("is off"))).toEqual([]);
      expect(await adapter.tableExists(APPS_TABLE)).toBe(false);
    }, 240_000);

    // The four combinations of the line and a release that dropped a module, the last two the
    // refusals: what a left-out part still ships is not missing, what no part ships is.
    it.each([
      { on: true, dropped: false },
      { on: false, dropped: false },
      { on: true, dropped: true },
      { on: false, dropped: true },
    ])(
      "with the line in: $on, and a module gone from the plugin: $dropped",
      async ({ on, dropped }) => {
        await withPartInUse(modules);
        const run = migrate({ on, ships: dropped ? [modules[0]] : modules });
        if (dropped) {
          await expect(run).rejects.toMatchObject({
            code: "PLUGIN_MIGRATION_HISTORY_CHANGED",
            publicMessage: expect.stringContaining(modules[1].name) as unknown,
          });
        } else {
          await run;
        }
        expect(await rows()).toEqual([{ label: "Kept" }]);
      },
      240_000
    );

    it("lists its migrations as of a part that is off, in step, and names the line to roll them back", async () => {
      await withPartInUse();
      loaded.config = asLoaded({ on: false });
      const written: string[] = [];
      const out = vi.spyOn(console, "log").mockImplementation(line => {
        written.push(String(line));
      });
      await command(context =>
        runMigrateStatus(
          { cwd: dir, plugin: PLUGIN, json: true, check: true } as never,
          context
        )
      );
      out.mockRestore();
      expect(written.join("")).toContain("applied (part off)");

      await expect(
        command(context =>
          runMigrateDown(
            {
              cwd: dir,
              plugin: PLUGIN,
              step: 1,
              yes: true,
              acceptDataLoss: true,
            } as never,
            context
          )
        )
      ).rejects.toThrow(LINE);
      expect(await rows()).toEqual([{ label: "Kept" }]);
    }, 240_000);

    it("names the line when an uninstall can't undo the part's migrations", async () => {
      await withPartInUse();
      await installAll({ on: true });
      loaded.config = asLoaded({ on: false });
      const uninstall = (keepData: boolean) =>
        command(context =>
          runPluginUninstall(
            PLUGIN,
            {
              cwd: dir,
              keepData,
              yes: true,
              consent: { given: true },
            } as never,
            context
          )
        );
      await expect(uninstall(false)).rejects.toMatchObject({
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        publicMessage: expect.stringContaining(LINE) as unknown,
      });
      expect(await rows()).toEqual([{ label: "Kept" }]);
    }, 240_000);

    /** The app's configuration as its code is written, for a start in `environment`. */
    function appIn(site: Site, environment: string): never {
      vi.stubEnv("NODE_ENV", environment);
      _resetEnvCache();
      const config = sanitizeConfig(defineConfig(written(site) as never));
      return {
        ...config,
        db: { ...config.db, migrationsDir: "./migrations" },
      } as never;
    }

    /** A start of the app through the entry an app uses. */
    async function start(site: Site, environment: string): Promise<void> {
      await getNextly({ config: appIn(site, environment) });
      await startSettled();
    }

    // The first request a process gets is for the plugin's route, before anything started the
    // site: a listed plugin's part is found, which is what starts it.
    it.each([true, false])(
      "answers a cold process's first request to the part's route only with the line in: %s",
      async on => {
        await withPartInUse();
        await installAll({ on: true });
        const handlers = createDynamicHandlers({
          config: appIn({ on }, "production"),
        });
        const get = (at: string) => {
          const params = ["plugins", ...PLUGIN.split("/"), at];
          return handlers.GET(
            new Request(`http://localhost:3000/admin/api/${params.join("/")}`),
            { params: Promise.resolve({ params }) }
          );
        };
        const signIn = await get("sign-in");
        expect(signIn.status === 200).toBe(on);
        if (on) expect(await signIn.json()).toEqual({ on: true });
        const status = await get("status");
        expect(status.status).toBe(200);
        expect(await status.json()).toEqual({ on });
      },
      240_000
    );

    it("starts in production with the line out, and with it in once migrated", async () => {
      await withPartInUse();
      await installAll({ on: true });
      await start({ on: false }, "production");
      expect(partStarts).toBe(0);
      expect(await rows()).toEqual([{ label: "Kept" }]);
      await shutdownNextly();
      await shutdownServices();

      await start({ on: true }, "production");
      expect(partStarts).toBe(1);
      expect(await rows()).toEqual([{ label: "Kept" }]);
    }, 240_000);

    it("refuses a production start with the line in before `nextly migrate`, naming it", async () => {
      await create("first", { on: false });
      await migrate({ on: false });
      await installAll({ on: false });
      await expect(start({ on: true }, "production")).rejects.toMatchObject({
        publicMessage: expect.stringContaining("nextly migrate") as unknown,
      });
      expect(partStarts).toBe(0);
      await shutdownNextly();
      await shutdownServices();

      await migrate({ on: true });
      await start({ on: true }, "production");
      expect(partStarts).toBe(1);
    }, 240_000);

    it("keeps the tables through a development start with the line out", async () => {
      const plugins = (on: boolean) => ({
        ...written({ on }),
        ...(on ? { pluginConsent: { rawSql: [], aiAppPasses: [PLUGIN] } } : {}),
      });
      await createTestNextly({
        adapter: adapter as never,
        basePath: dir,
        ...plugins(true),
      } as never);
      expect(partStarts).toBe(1);
      await adapter.executeQuery(
        `INSERT INTO ${APPS_TABLE} (id, label) VALUES ('app-1', 'Kept')`
      );
      await shutdownServices();
      const opened = await openCollectionRegistry(
        createLogger({ quiet: true })
      );
      if (opened === undefined) throw new Error("the database is not there");
      adapter = opened.adapter;
      close = () => opened.adapter.disconnect();

      await createTestNextly({
        adapter: adapter as never,
        basePath: dir,
        ...plugins(false),
      } as never);
      expect(partStarts).toBe(1);
      expect(await rows()).toEqual([{ label: "Kept" }]);
    }, 240_000);
  });
}
