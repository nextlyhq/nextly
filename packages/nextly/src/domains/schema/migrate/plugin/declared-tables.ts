/**
 * A plugin's declared tables that its own migration modules, applied in their order, do not leave
 * behind. Refused before any plugin module runs by the commands that run them: `nextly migrate`
 * through `migrateCore`, `nextly migrate --dry-run` through its preview, and `nextly plugins
 * install` before its plugin phase. Without it, the first module that reaches for such a table, the
 * plugin's own or a dependent plugin's, fails with the database's own error part of the way through
 * a run, or the run ends with the table silently missing.
 *
 * A start refuses nothing for it: the app's own pending files would then not run either, and the
 * new build would serve the old schema. It says which table no module creates and goes on
 * (`missingTablesNotice`). A development start has made the table from the plugin's declaration by
 * then (`prepareExtensionTablesBeforeInit`), and warns as for any table the database has.
 *
 * Read from the modules' UP statements for the running dialect, in the order they run, as if no
 * table existed before the first (`tablesStandingAfter`): a table counts where a module creates it,
 * under its declared name or under another a later module renames to it, and no later module drops
 * it or renames it away. A plugin whose statements that reading cannot follow is left to the run,
 * which judges each module as it comes, so the refusal names only a table the modules are known not
 * to make. A table the database has all the same, made by hand or by a development push, is a
 * warning and no refusal: it runs there, and the next database the modules build would lack it. A
 * plugin that ships no modules at all is refused before this, as it always was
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

/** A plugin and the tables it declares that its modules do not leave behind, in name order. */
export interface PluginTablesNotMade {
  readonly plugin: string;
  readonly tables: readonly string[];
}

/**
 * Each plugin declaring a table its own modules do not leave behind, in the order a run takes them.
 * `owners` is the compiled schema's record of who declares each table; without it nothing says what
 * a plugin declares, and the answer is none.
 */
function declaredTablesNotMade(
  extensionSchema: Partial<Pick<ExtensionSchema, "owners">> | undefined,
  sets: readonly PluginMigrationSet[],
  dialect: SupportedDialect
): PluginTablesNotMade[] {
  const owners = extensionSchema?.owners;
  if (owners === undefined) return [];
  return sets
    .map(set => ({
      plugin: set.pluginName,
      tables: tablesNotProduced(owners, set, dialect),
    }))
    .filter(({ tables }) => tables.length > 0);
}

/** What the check asks of the database a run is for, and where it says what it passes over. */
export interface DeclaredTablesRun {
  readonly database: { tableExists(table: string): Promise<boolean> };
  readonly warn: (line: string) => void;
  /** Told of each plugin with a table missing, where the run goes on: a start. */
  readonly onMissing?: (missing: PluginTablesNotMade) => void;
}

/**
 * Refuse a run in which a plugin declares a table its own modules do not leave behind and the
 * database lacks, naming the plugin, every such table of its, and the way on: the first such
 * plugin. A run that goes on all the same is told of each (`onMissing`). A table the database has,
 * made there by hand or by a development push, fails nothing here, so it is a warning: the next
 * database these modules build would lack it.
 */
export async function assertDeclaredTablesProduced(
  extensionSchema: Parameters<typeof declaredTablesNotMade>[0],
  sets: readonly PluginMigrationSet[],
  dialect: SupportedDialect,
  { database, warn, onMissing }: DeclaredTablesRun
): Promise<void> {
  const standing: PluginTablesNotMade[] = [];
  for (const { plugin, tables } of declaredTablesNotMade(
    extensionSchema,
    sets,
    dialect
  )) {
    const there: string[] = [];
    const missing: string[] = [];
    for (const table of tables) {
      ((await database.tableExists(table)) ? there : missing).push(table);
    }
    if (missing.length > 0) {
      if (onMissing === undefined) {
        throw notProducedError({ plugin, tables: missing });
      }
      onMissing({ plugin, tables: missing });
    }
    if (there.length > 0) standing.push({ plugin, tables: there });
  }
  for (const each of standing) warn(standingTablesNotice(each));
}

/** What a run says of tables no module creates that its database has all the same. */
function standingTablesNotice(standing: PluginTablesNotMade): string {
  const { one, what } = declaredWords(standing);
  const it = one ? "it" : "them";
  return `${what} This database has ${it} already, so the run goes on, but the next database built from these modules would lack ${it}. Generate a module for ${it} with ${GENERATE}. ${ownersWay(one)}`;
}

/** What a start says of a plugin's tables no module creates and the database lacks. */
export function missingTablesNotice(missing: PluginTablesNotMade): string {
  const { one, what } = declaredWords(missing);
  const it = one ? "it" : "them";
  return `${what} This start goes on without ${it}, and whatever uses ${it} fails. ${ownersWay(one)} Its author generates the module with ${GENERATE}.`;
}

/** The command that writes the missing module, as every message names it. */
const GENERATE = "`nextly migrate:create --plugin <entry>`";

/** What somebody who installed the plugin, and can't change its modules, does. */
const ownersWay = (one: boolean) =>
  `If the plugin is not yours, use a release of it that ships a module for ${one ? "it" : "them"}, or the release before.`;

/** What is wrong, in the one sentence every message opens with. */
function declaredWords({ plugin, tables }: PluginTablesNotMade): {
  one: boolean;
  what: string;
} {
  const one = tables.length === 1;
  const named = one ? `the table ${tables[0]}` : `the tables ${listed(tables)}`;
  return {
    one,
    what: `Plugin "${plugin}" declares ${named}, which none of its migration modules creates.`,
  };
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

/** The refusal of a plugin's tables: what is wrong, why nothing ran, and the way on. */
function notProducedError(missing: PluginTablesNotMade): NextlyError {
  const { one, what } = declaredWords(missing);
  return new NextlyError({
    code: "PLUGIN_MIGRATIONS_UNAVAILABLE",
    publicMessage:
      `${what} ` +
      `Nothing was run: a later module, the plugin's own or a dependent plugin's, would fail on the missing ${one ? "table" : "tables"}. ` +
      `Generate a module for ${one ? "it" : "them"} with ${GENERATE}, then run again. ` +
      ownersWay(one),
    logContext: {
      reason: "declared-table-without-module",
      plugin: missing.plugin,
      tables: [...missing.tables],
    },
  });
}

/** `names` as words: `a`, `a and b`, `a, b and c`. */
function listed(names: readonly string[]): string {
  return names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
