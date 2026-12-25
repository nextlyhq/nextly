/**
 * A plugin migration module as `migrate:create --plugin` writes it, generated
 * in the test rather than kept as a file, so a test can give a plugin the
 * modules it needs without a fixture of generated code beside it.
 */
import { buildExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import { col, defineTable } from "../../../domains/schema/extension/dsl";
import { buildPluginMigration } from "../../../domains/schema/migrate-create/generate-plugin";
import type { PluginMigration } from "../../../domains/schema/migrate/plugin/plugin-migration";
import { CORE_TABLE_NAMES } from "../../../schemas/core-table-names";

const DIALECTS = ["postgresql", "mysql", "sqlite"] as const;

/** Tables of an id column each, by the names a plugin declares them under. */
export function idTables(tableNames: readonly string[]) {
  return tableNames.map(table => defineTable(table, { id: col.id() }));
}

/**
 * The module that brings `pluginName`'s tables, prefixed with its own name,
 * to `tableNames`, following the modules in `existing`.
 */
export async function moduleFor(
  pluginName: string,
  name: string,
  schemaVersion: number,
  tableNames: readonly string[],
  existing: PluginMigration[]
): Promise<PluginMigration> {
  const tables = idTables(tableNames);
  const tablesByDialect = {} as Parameters<
    typeof buildPluginMigration
  >[0]["tablesByDialect"];
  for (const dialect of DIALECTS) {
    tablesByDialect[dialect] = (
      await buildExtensionSchema({
        dialect,
        coreTableNames: CORE_TABLE_NAMES,
        entities: [],
        pluginPrefixes: new Map([[pluginName, pluginName]]),
        plugins: [{ owner: { kind: "plugin", id: pluginName }, tables }],
      })
    ).specs;
  }
  const built = buildPluginMigration({
    pluginName,
    schemaVersion,
    name,
    now: new Date(Date.UTC(2026, 11, 24, 10, 0, schemaVersion)),
    tablesByDialect,
    existing,
  });
  if (built === null) throw new Error(`no module generated for ${name}`);
  return built.module;
}
