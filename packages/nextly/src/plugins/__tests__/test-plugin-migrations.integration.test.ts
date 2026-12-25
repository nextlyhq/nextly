/**
 * What `applyPluginMigrations` reports it applied, after `migrate:down
 * --plugin` has rolled one of the plugin's modules back: the module applied
 * again counts, as the runner judges a module by its newest ledger event.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommandContext } from "../../cli/program";
import { createLogger } from "../../cli/utils/logger";
import { runMigrateDown } from "../../cli/commands/migrate-down";
import { definePlugin } from "../define-plugin";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../test-nextly";
import { applyPluginMigrations } from "../test-plugin-migrations";

import { idTables, moduleFor } from "./fixtures/generated-plugin-module";

const run = vi.hoisted(() => ({
  dialect: "sqlite" as string,
  adapter: undefined as unknown,
  plugin: undefined as unknown,
  /** The app's migrations folder: empty, since the app ships no files. */
  migrationsDir: "",
}));

// The app's config `migrate:down` reads: the plugin and nothing else.
vi.mock("../../cli/utils/config-loader", async () => {
  const { sanitizeConfig } = await import("../../shared/types/config");
  return {
    loadConfig: async () => {
      const config = {
        ...sanitizeConfig({
          db: {
            migrationsDir: run.migrationsDir,
            uiSchemaFile: `${run.migrationsDir}/ui-schema.json`,
          },
        }),
        plugins: [run.plugin],
      };
      return { config, appConfig: config, pluginConsent: undefined };
    },
  };
});

// The test's adapter, kept connected after the command so the test can go on
// with the instance.
vi.mock("../../cli/utils/adapter", async importOriginal => {
  const original =
    await importOriginal<typeof import("../../cli/utils/adapter")>();
  const open = async () =>
    Object.assign(Object.create(run.adapter as object) as object, {
      disconnect: async () => {},
    });
  return {
    ...original,
    validateDatabaseEnv: () => ({
      valid: true,
      dialect: run.dialect,
      databaseUrl: "unused",
    }),
    createCliAdapter: open,
    openCommandAdapter: open,
  };
});

const PLUGIN = "reapplies";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  if (run.migrationsDir !== "") {
    rmSync(run.migrationsDir, { recursive: true, force: true });
    run.migrationsDir = "";
  }
});

describe.each(getConfiguredTestDialects())(
  "applyPluginMigrations after a rollback (%s)",
  dialect => {
    it("reports a module rolled back and applied again as applied", async () => {
      const one = await moduleFor(PLUGIN, "0001_first", 1, ["first"], []);
      const two = await moduleFor(
        PLUGIN,
        "0002_second",
        2,
        ["first", "second"],
        [one]
      );
      const plugin = definePlugin({
        name: PLUGIN,
        version: "0.0.0",
        nextly: "*",
        schemaVersion: 2,
        contributes: {
          schema: {
            prefix: PLUGIN,
            tables: idTables(["first", "second"]),
            migrations: [one, two],
          },
        },
      });
      current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      run.dialect = dialect;
      run.adapter = current.adapter;
      run.plugin = plugin;
      run.migrationsDir = mkdtempSync(join(tmpdir(), "nextly-reapply-"));
      const second = `${PLUGIN}__second`;

      expect((await applyPluginMigrations(current, plugin)).applied).toEqual([
        `plugin:${PLUGIN}/${one.name}`,
        `plugin:${PLUGIN}/${two.name}`,
      ]);

      // The newest module rolled back as an operator rolls it back: its DOWN
      // run, and a rolled-back event recorded after its applied one.
      await runMigrateDown(
        {
          step: 1,
          yes: true,
          plugin: PLUGIN,
          acceptDataLoss: second,
          cwd: run.migrationsDir,
          quiet: true,
        },
        { logger: createLogger({ quiet: true }) } as unknown as CommandContext
      );
      expect(await current.adapter.tableExists(second)).toBe(false);

      const again = await applyPluginMigrations(current, plugin);
      expect(again.applied).toEqual([`plugin:${PLUGIN}/${two.name}`]);
      expect(await current.adapter.tableExists(second)).toBe(true);
    }, 120_000);
  }
);
