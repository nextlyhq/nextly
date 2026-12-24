/**
 * A stopping point that names none of a plugin's modules is refused before
 * anything is applied, naming the modules the plugin has.
 */
import { describe, expect, it } from "vitest";

import { buildExtensionSchema } from "../../domains/schema/extension/build-extension-schema";
import { col, defineTable } from "../../domains/schema/extension/dsl";
import { buildPluginMigration } from "../../domains/schema/migrate-create/generate-plugin";
import type { PluginMigration } from "../../domains/schema/migrate/plugin/plugin-migration";
import { CORE_TABLE_NAMES } from "../../schemas/core-table-names";
import { definePlugin } from "../define-plugin";
import { applyPluginMigrations } from "../test-plugin-migrations";

const PLUGIN = "stops";
const DIALECTS = ["postgresql", "mysql", "sqlite"] as const;

/** The module that brings the plugin's tables to `tables`, as `migrate:create --plugin` writes it. */
async function moduleFor(
  name: string,
  schemaVersion: number,
  tableNames: string[],
  existing: PluginMigration[]
): Promise<PluginMigration> {
  const tables = tableNames.map(table => defineTable(table, { id: col.id() }));
  const tablesByDialect = {} as Parameters<
    typeof buildPluginMigration
  >[0]["tablesByDialect"];
  for (const dialect of DIALECTS) {
    tablesByDialect[dialect] = (
      await buildExtensionSchema({
        dialect,
        coreTableNames: CORE_TABLE_NAMES,
        entities: [],
        pluginPrefixes: new Map([[PLUGIN, PLUGIN]]),
        plugins: [{ owner: { kind: "plugin", id: PLUGIN }, tables }],
      })
    ).specs;
  }
  const built = buildPluginMigration({
    pluginName: PLUGIN,
    schemaVersion,
    name,
    now: new Date(Date.UTC(2026, 11, 24, 10, 0, schemaVersion)),
    tablesByDialect,
    existing,
  });
  if (built === null) throw new Error(`no module generated for ${name}`);
  return built.module;
}

/** An adapter any use of which fails the test: a refusal must come before it is touched. */
const untouchable = new Proxy(
  {},
  {
    get(_target, property) {
      throw new Error(
        `the adapter was used (${String(property)}) before the refusal`
      );
    },
  }
) as { dialect: string; getDrizzle(): unknown };

describe("applyPluginMigrations' stopping point", () => {
  it("refuses a name that is none of the plugin's modules before touching the database, naming the modules it has", async () => {
    const one = await moduleFor("0001_first", 1, ["first"], []);
    const two = await moduleFor("0002_second", 2, ["first", "second"], [one]);
    const plugin = definePlugin({
      name: PLUGIN,
      version: "0.0.0",
      nextly: "*",
      schemaVersion: 2,
      contributes: {
        schema: { prefix: PLUGIN, tables: [], migrations: [one, two] },
      },
    });

    const refused = await applyPluginMigrations(
      { adapter: untouchable },
      plugin,
      { through: "0003_missing" }
    ).catch((error: unknown) => error);

    expect(refused).toMatchObject({ code: "INVALID_INPUT" });
    expect((refused as Error).message).toBe(
      `The plugin "stops" has no migration module named "0003_missing". Its modules are "${one.name}", "${two.name}".`
    );
  });

  it("refuses a stopping point for a plugin that ships no modules", async () => {
    const plugin = definePlugin({
      name: "bare",
      version: "0.0.0",
      nextly: "*",
    });
    const refused = await applyPluginMigrations(
      { adapter: untouchable },
      plugin,
      { through: "0001_any" }
    ).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: "INVALID_INPUT" });
    expect((refused as Error).message).toBe(
      'The plugin "bare" ships no migration modules to stop at "0001_any".'
    );
  });
});
