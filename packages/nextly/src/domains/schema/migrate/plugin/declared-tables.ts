/**
 * A plugin's declared tables that its own migration modules, applied in their order, do not leave
 * behind: refused before any plugin module runs, on every road that runs them. `nextly migrate` and
 * the boot migrate step reach it through `migrateCore`, `nextly migrate --dry-run` through its
 * preview, and `nextly plugins install` before its plugin phase. Without it, the first module that
 * reaches for such a table, the plugin's own or a dependent plugin's, fails with the database's own
 * error part of the way through a run, or the run ends with the table silently missing.
 *
 * Read from the modules' UP statements for the running dialect, in the order they run, as if no
 * table existed before the first (`tablesStandingAfter`): a table counts where a module creates it,
 * under its declared name or under another a later module renames to it, and no later module drops
 * it or renames it away. A plugin whose statements that reading cannot follow is left to the run,
 * which judges each module as it comes, so the refusal names only a table the modules are known not
 * to make. A plugin that ships no modules at all is refused before this, as it always was
 * (`assertPluginTablesAreMigratable`).
 *
 * @module domains/schema/migrate/plugin/declared-tables
 */
import type { SupportedDialect } from "../../../../database/schema-registry";
import { NextlyError } from "../../../../errors/nextly-error";
import type { ExtensionSchema } from "../../extension/build-extension-schema";
import { tablesStandingAfter } from "../../ownership/drop-guard";

import { orderedMigrations, pluginModuleStatements } from "./plugin-migration";
import type { PluginMigrationSet } from "./plugin-migration-sets";

/**
 * Refuse a run in which a plugin declares a table its own modules do not leave behind, naming the
 * plugin, every such table of its, and the module to generate: the first such plugin, in the order
 * the run takes them. `owners` is the compiled schema's record of who declares each table; without
 * it nothing says what a plugin declares, and nothing is refused.
 */
export function assertDeclaredTablesProduced(
  extensionSchema: Partial<Pick<ExtensionSchema, "owners">> | undefined,
  sets: readonly PluginMigrationSet[],
  dialect: SupportedDialect
): void {
  const owners = extensionSchema?.owners;
  if (owners === undefined) return;
  for (const set of sets) {
    const missing = tablesNotProduced(owners, set, dialect);
    if (missing.length > 0) throw notProducedError(set.pluginName, missing);
  }
}

/** The tables `set`'s plugin declares that its modules do not leave behind, in name order. */
function tablesNotProduced(
  owners: ExtensionSchema["owners"],
  set: PluginMigrationSet,
  dialect: SupportedDialect
): string[] {
  const declared = [...owners]
    .filter(
      ([, owner]) => owner.kind === "plugin" && owner.id === set.pluginName
    )
    .map(([table]) => table);
  if (declared.length === 0 || set.migrations.length === 0) return [];
  const standing = tablesStandingAfter(
    orderedMigrations(set.migrations).flatMap(migration =>
      pluginModuleStatements(migration, dialect, "up")
    ),
    dialect
  );
  if (standing === undefined) return [];
  return declared
    .filter(table => !standing.has(table.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, "en"));
}

/** The refusal of `plugin`'s `tables`: what is wrong, why nothing ran, and what to generate. */
function notProducedError(
  plugin: string,
  tables: readonly string[]
): NextlyError {
  const one = tables.length === 1;
  const named = one ? `the table ${tables[0]}` : `the tables ${listed(tables)}`;
  return new NextlyError({
    code: "PLUGIN_MIGRATIONS_UNAVAILABLE",
    publicMessage:
      `Plugin "${plugin}" declares ${named}, which none of its migration modules creates. ` +
      `Nothing was run: a later module, the plugin's own or a dependent plugin's, would fail on the missing ${one ? "table" : "tables"}. ` +
      `Generate a module for ${one ? "it" : "them"} with \`nextly migrate:create --plugin <entry>\`, then run again.`,
    logContext: {
      reason: "declared-table-without-module",
      plugin,
      tables: [...tables],
    },
  });
}

/** `names` as words: `a`, `a and b`, `a, b and c`. */
function listed(names: readonly string[]): string {
  return names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
