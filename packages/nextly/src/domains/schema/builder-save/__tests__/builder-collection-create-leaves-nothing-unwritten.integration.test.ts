/**
 * A collection made in the Schema Builder leaves nothing a migration does not record: right
 * after its create, `migrate:check` and `nextly migrate` both find the project up to date, and
 * after its create and a change `migrate:create` finds nothing to write.
 *
 * The create goes through the dispatcher as the Builder's dialog sends it, with no `admin`
 * settings of its own. A settings comparison that read the definition the Builder wrote apart
 * from the snapshot the same save recorded named a settings change no one made, and every command
 * that refuses such changes then refused a project after its first Builder collection.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runMigrate } from "../../../../cli/commands/migrate";
import { runMigrateCheck } from "../../../../cli/commands/migrate-check";
import { runMigrateCreate } from "../../../../cli/commands/migrate-create";
import type { CommandContext } from "../../../../cli/program";
import { createLogger } from "../../../../cli/utils/logger";
import { defineConfig } from "../../../../config";
import { createAdapter } from "../../../../database/factory";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import { definePlugin } from "../../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../services";
import { _resetEnvCache } from "../../../../shared/lib/env";
import { setNonInteractive } from "../../migrate/can-prompt";

const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
// `cli/program` imports every command; the commands driven here are handed their context.
vi.mock("../../../../cli/program", () => ({
  createContext: () => ({ logger: createLogger({ quiet: true }) }),
}));
// The commands load the project's configuration through this loader; here it is the one the
// instance was booted with.
vi.mock("../../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

const MIGRATIONS = "./database/history";
const DEFINITION = "./schema/builder.json";
const PROJECT = defineConfig({
  collections: [],
  db: { migrationsDir: MIGRATIONS, uiSchemaFile: DEFINITION },
});
/** A permission the app declares itself, which every snapshot records beside the plugins'. */
const APP_PERMISSION = {
  action: "export",
  resource: "reports",
  label: "Export reports",
};
/** The project the commands read, which a case may give the app's own permissions. */
let project = PROJECT;

let instance: TestNextly | undefined;
let basePath: string;
const previousEnv = {
  dialect: process.env.DB_DIALECT,
  url: process.env.DATABASE_URL,
};

beforeEach(async () => {
  basePath = await mkdtemp(join(tmpdir(), "nextly-builder-create-"));
  // The Builder's save applies its change, and records it, in development.
  vi.stubEnv("NODE_ENV", "development");
});

afterEach(async () => {
  project = PROJECT;
  await instance?.destroy();
  instance = undefined;
  vi.unstubAllEnvs();
  for (const [key, value] of [
    ["DB_DIALECT", previousEnv.dialect],
    ["DATABASE_URL", previousEnv.url],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  _resetEnvCache();
  await rm(basePath, { recursive: true, force: true });
});

/** Run a command over the project, as its CLI would: its exit code and what it said. */
async function command(
  run: (context: CommandContext) => Promise<void>
): Promise<{ code: number | undefined; said: string[] }> {
  loaded.config = project;
  const said: string[] = [];
  const capture = (message: string) => {
    said.push(message);
  };
  const context = {
    logger: {
      ...createLogger({ quiet: true }),
      error: capture,
      info: capture,
      success: capture,
      warn: capture,
    },
    options: {},
    cwd: basePath,
  } as CommandContext;
  const printed = vi.spyOn(console, "error").mockImplementation(message => {
    said.push(String(message));
  });
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  try {
    await run(context);
    return { code: undefined, said };
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return { code: Number(match[1]), said };
    const e = error as { message?: string; why?: string };
    said.push(String(e.message), String(e.why));
    return { code: 1, said };
  } finally {
    exit.mockRestore();
    printed.mockRestore();
  }
}

/** The instance, on SQLite over a file, which the commands' own connection opens as its own. */
async function boot(permissions?: (typeof APP_PERMISSION)[]): Promise<void> {
  const url = `file:${join(basePath, "test.db")}`;
  process.env.DB_DIALECT = "sqlite";
  process.env.DATABASE_URL = url;
  _resetEnvCache();
  const adapter = await createAdapter({ type: "sqlite", url } as Parameters<
    typeof createAdapter
  >[0]);
  instance = await createTestNextly({
    adapter,
    basePath,
    db: { migrationsDir: MIGRATIONS, uiSchemaFile: DEFINITION },
    ...(permissions === undefined ? {} : { permissions }),
  });
  // The commands read the project with the same permissions the instance runs with.
  project =
    permissions === undefined
      ? PROJECT
      : defineConfig({ ...PROJECT, permissions });
}

/** The migration files in the project's history folder, by name. */
const migrationFiles = (): string[] => {
  const dir = join(basePath, "database", "history");
  return existsSync(dir)
    ? readdirSync(dir)
        .filter(f => f.endsWith(".sql"))
        .sort()
    : [];
};

/** `migrate:create` over the project as the saves left it writes no migration. */
async function nothingLeftToCreate(): Promise<void> {
  const filesBefore = migrationFiles();
  const created = await command(context => {
    // As `--non-interactive` does: no rename is asked about.
    setNonInteractive(true);
    return runMigrateCreate("after", { cwd: basePath }, context).finally(() =>
      setNonInteractive(false)
    );
  });
  // It ends as a run with nothing to write ends: exit 0, or no exit at all.
  expect([undefined, 0], created.said.join("\n")).toContain(created.code);
  // A file written here is a change the saves left unrecorded; its text says which.
  const written = migrationFiles().filter(f => !filesBefore.includes(f));
  expect(
    written,
    written
      .map(f => readFileSync(join(basePath, "database", "history", f), "utf-8"))
      .join("\n")
  ).toEqual([]);
}

describe("a collection made in the Schema Builder (sqlite)", () => {
  it("leaves migrate:check and nextly migrate nothing to name after its create", async () => {
    await boot();

    // As the Builder's new-collection dialog sends it: no admin settings of its own.
    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      }
    );
    const definition = join(basePath, "schema", "builder.json");
    expect(existsSync(definition)).toBe(true);
    const meta = join(basePath, "database", "history", "meta");
    const recorded = readdirSync(meta)
      .filter(f => f.endsWith(".snapshot.json"))
      .map(f => {
        const file = JSON.parse(readFileSync(join(meta, f), "utf-8")) as {
          entities?: { collections?: Record<string, unknown> };
        };
        return JSON.stringify(file.entities?.collections?.authors ?? null);
      })
      .join("\n");
    // What the save wrote to the definition and what it recorded, shown on a failure.
    const written = `definition: ${readFileSync(definition, "utf-8")}\nrecorded: ${recorded}`;

    const checked = await command(context =>
      runMigrateCheck({ cwd: basePath }, context)
    );
    expect(
      checked.code,
      `${checked.said.join("\n")}\n${written}`
    ).toBeUndefined();

    const migrated = await command(context =>
      runMigrate(
        { cwd: basePath, throwOnFailure: true } as Parameters<
          typeof runMigrate
        >[0],
        context
      )
    );
    expect(migrated.code, migrated.said.join("\n")).toBeUndefined();
    expect(migrated.said.join("\n")).toContain(
      "Nothing to migrate. Database is up to date."
    );
  }, 60_000);

  it("leaves migrate:create nothing to write after its create and a change", async () => {
    await boot();
    const fields = [{ name: "name", type: "text" }];
    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      { name: "authors", label: "Author", fields }
    );
    await nothingLeftToCreate();

    const changed = [...fields, { name: "bio", type: "text" }];
    const preview = (await (
      (await dispatchCollections(
        {} as ServiceContainer,
        "previewSchemaChanges",
        { collectionName: "authors" },
        { fields: changed }
      )) as Response
    ).json()) as { schemaVersion?: number; data?: { schemaVersion: number } };
    await dispatchCollections(
      {} as ServiceContainer,
      "applySchemaChanges",
      { collectionName: "authors" },
      {
        fields: changed,
        confirmed: true,
        schemaVersion: preview.data?.schemaVersion ?? preview.schemaVersion,
      }
    );
    await nothingLeftToCreate();
  }, 60_000);

  it("leaves migrate:create nothing to write after its create, on an app that declares its own permissions", async () => {
    await boot([APP_PERMISSION]);

    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      }
    );

    // The save's snapshot records the app's permission as `migrate:create` does, so the command
    // finds no permission removed and none to add back.
    await nothingLeftToCreate();
  }, 60_000);

  // A plugin taken out of the config keeps its permissions on every road that records them: the
  // save's snapshot carries them as `migrate:create`'s does, so no later migration reads them as
  // removed.
  it("keeps a departed plugin's permissions in the snapshot its save records", async () => {
    await boot();
    const PLUGIN = "@test/dpk-reports";
    project = defineConfig({
      ...PROJECT,
      plugins: [
        definePlugin({
          name: PLUGIN,
          version: "1.0.0",
          nextly: "*",
          contributes: {
            permissions: [{ action: "export", resource: "dpk-reports" }],
          },
        }),
      ],
    });
    const created = await command(context => {
      setNonInteractive(true);
      return runMigrateCreate(
        "with_plugin",
        { cwd: basePath },
        context
      ).finally(() => setNonInteractive(false));
    });
    expect([undefined, 0], created.said.join("\n")).toContain(created.code);
    const migrated = await command(context =>
      runMigrate(
        { cwd: basePath, throwOnFailure: true } as Parameters<
          typeof runMigrate
        >[0],
        context
      )
    );
    expect(migrated.code, migrated.said.join("\n")).toBeUndefined();
    project = PROJECT;

    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      }
    );

    const meta = join(basePath, "database", "history", "meta");
    const newest = readdirSync(meta)
      .filter(f => f.endsWith(".snapshot.json"))
      .sort()
      .at(-1);
    expect(newest).toBeDefined();
    const file = JSON.parse(
      readFileSync(join(meta, newest ?? ""), "utf-8")
    ) as {
      permissions?: { plugins?: Record<string, Record<string, unknown>> };
      entityOwnersRecorded?: unknown;
    };
    expect(Object.keys(file.permissions?.plugins?.[PLUGIN] ?? {})).toEqual([
      "export-dpk-reports",
    ]);
    // The save's entries come from the file `migrate:create` wrote, which says it records which
    // plugin each entity belongs to, so the save's file says so too.
    expect(newest).not.toMatch(/with_plugin/);
    expect(file.entityOwnersRecorded).toBe(true);
  }, 60_000);
});
