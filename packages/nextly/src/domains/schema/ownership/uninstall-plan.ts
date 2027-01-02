/**
 * Deciding what an uninstall does, before it does any of it.
 *
 * Separated from the command because every refusal here is the last thing
 * standing between an operator and deleted data, and a decision buried in a
 * CLI handler is one nothing can test without a terminal.
 *
 * ## Why a plugin must still be in config to be uninstalled
 *
 * Its DOWN sections are its own code. A plugin removed from config first
 * cannot be uninstalled at all — there is nothing left to ask how to undo its
 * schema — which is why the boot check refuses an `uninstalled` owner still
 * listed rather than telling people to delete the line and move on.
 *
 * @module domains/schema/ownership/uninstall-plan
 * @since 1.0.0
 */
import { NextlyError } from "../../../errors/nextly-error";

import type { OwnerRecord } from "./owner-registry";

/**
 * Something another owner built on, or into, the schema a full uninstall
 * drops: a column, index, foreign key or check on the plugin's tables, a key
 * or a relationship field elsewhere pointing into them, or an element that
 * uses a column the plugin contributed to someone else's table.
 */
export interface UninstallDependent {
  /** What it is, as the refusal names it: "column", "foreign key", "relationship field". */
  kind: string;
  name: string;
  /** The table it is on, or the entity whose field it is. */
  table: string;
  /** Who owns it, as the refusal names them: "the app", "plugin sso". */
  owner: string;
}

export interface UninstallInput {
  pluginName: string;
  /** Enabled plugins and what each declares a dependency on. */
  enabled: ReadonlyArray<{ name: string; dependsOn: readonly string[] }>;
  /**
   * Disabled plugins and their REQUIRED dependencies. A disabled plugin
   * still takes part in schema ordering, so one that requires this plugin
   * fails the boot once this plugin is removed from the config.
   */
  disabled?: ReadonlyArray<{ name: string; requires: readonly string[] }>;
  /** This plugin's owner rows. */
  owned: readonly OwnerRecord[];
  /**
   * What other owners built on or into the schema a full uninstall would
   * drop, read by the command before anything changes. Any of it refuses a
   * full uninstall: dropping it deletes another owner's data, which no
   * consent from this plugin's operator can give away.
   */
  dependents?: readonly UninstallDependent[];
  /** Each module's name and whether it has DOWN statements, in apply order. */
  modules: ReadonlyArray<{ name: string; reversible: boolean }>;
  /**
   * Applied modules the plugin's configured definition no longer ships, so
   * their DOWN cannot be read.
   */
  unshipped?: readonly string[];
  /**
   * The `nextly.config.ts` line that turns on the optional part of the plugin
   * that ships them, where they are missing only because that part is off.
   */
  unshippedUntil?: string;
  keepData: boolean;
}

export interface UninstallPlan {
  /** `orphaned` keeps the tables; `uninstalled` means they were dropped. */
  finalState: "orphaned" | "uninstalled";
  /** Modules to run DOWN for, in reverse apply order. Empty when keeping data. */
  downModules: string[];
  /** Tables the operator is about to lose. Empty when keeping data. */
  tablesDropped: string[];
}

/**
 * Plan an uninstall, or refuse it.
 *
 * Refusals come first and in a fixed order, because the operator can only act
 * on one at a time and the most consequential should be the one they see.
 */
export function planUninstall(input: UninstallInput): UninstallPlan {
  assertNoEnabledDependents(input);

  if (input.keepData) {
    // Nothing is executed and nothing is superseded: the tables stay exactly
    // as they are, and `orphaned` records that nobody maintains them now.
    return {
      finalState: "orphaned",
      downModules: [],
      tablesDropped: [],
    };
  }

  assertNothingOfOthersIsDropped(input);
  assertEveryAppliedModuleShipped(input);
  assertEveryModuleReversible(input);

  // Reverse apply order: a later module may depend on what an earlier one
  // created, so undoing forwards would drop a table a later DOWN still needs.
  const reversed = [...input.modules].reverse().map(module => module.name);
  // Table-level rows only, deduplicated: an element row shares its table's
  // name, and listing a table once per element would tell the operator they
  // are losing more tables than they are.
  const tableRows = input.owned.filter(
    row => (row.elementKind ?? "table") === "table"
  );
  return {
    finalState: "uninstalled",
    downModules: reversed,
    tablesDropped: [...new Set(tableRows.map(row => row.tableName))],
  };
}

/**
 * Refuse while another enabled plugin depends on this one.
 *
 * Dropping its tables would leave the dependent querying something that is no
 * longer there — and the dependent is, by construction, the plugin least able
 * to notice, because it declared the dependency precisely so it could assume
 * the tables exist.
 */
function assertNoEnabledDependents(input: UninstallInput): void {
  const dependents = [
    ...input.enabled.filter(plugin =>
      plugin.dependsOn.includes(input.pluginName)
    ),
    // Disabling a dependent does not free its dependency: the uninstall
    // could not then be finished, since the line it says to remove is one
    // the disabled plugin's required `dependsOn` still needs.
    ...(input.disabled ?? []).filter(plugin =>
      plugin.requires.includes(input.pluginName)
    ),
  ]
    .filter(plugin => plugin.name !== input.pluginName)
    .map(plugin => plugin.name);

  if (dependents.length === 0) return;

  throw new NextlyError({
    code: "PLUGIN_HAS_DEPENDENTS",
    publicMessage: `"${input.pluginName}" cannot be uninstalled while ${dependents.map(d => `"${d}"`).join(", ")} ${dependents.length === 1 ? "depends" : "depend"} on it. Uninstall ${dependents.length === 1 ? "it" : "those"} first, or remove ${dependents.length === 1 ? "it" : "them"} from the config.`,
    logContext: { plugin: input.pluginName, dependents },
  });
}

/**
 * Refuse a full uninstall that would drop something another owner built.
 *
 * A column the app added to the plugin's table goes with the table, with its
 * values; a key elsewhere pointing in is stripped or blocks the drop,
 * depending on the database; an index on a column the plugin contributed
 * breaks when its DOWN removes the column. None of it is the plugin's to
 * give away, so this refuses rather than asking for consent, and names
 * everything at once so it can be cleared in one pass. Keeping the data
 * drops nothing, so `--keep-data` is the way out that needs nobody else.
 */
function assertNothingOfOthersIsDropped(input: UninstallInput): void {
  const found = input.dependents ?? [];
  if (found.length === 0) return;
  const named = found
    .map(
      dependent =>
        `${dependent.kind} "${dependent.name}" on ${dependent.table} (${dependent.owner})`
    )
    .join("; ");
  throw new NextlyError({
    code: "PLUGIN_UNINSTALL_WOULD_DROP_OTHERS",
    publicMessage:
      `"${input.pluginName}" cannot be fully uninstalled: dropping its schema would take ${String(found.length)} thing(s) other owners built on it: ${named}. ` +
      "Remove each from its owner's code (and migrate), or run the uninstall with --keep-data, which keeps the tables and drops nothing.",
    logContext: {
      plugin: input.pluginName,
      dependents: found.map(dependent => ({ ...dependent })),
    },
  });
}

/**
 * Refuse a full uninstall while an applied module is no longer shipped.
 *
 * Its DOWN lives in the version of the plugin that shipped it. Undoing the
 * modules that remain and marking the plugin uninstalled would leave that
 * module's schema, data and applied ledger row in place, under a plugin the
 * boot then treats as gone.
 */
function assertEveryAppliedModuleShipped(input: UninstallInput): void {
  const unshipped = input.unshipped ?? [];
  if (unshipped.length === 0) return;
  throw new NextlyError({
    code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
    publicMessage:
      input.unshippedUntil === undefined
        ? `"${input.pluginName}" has applied migrations its configured version no longer ships (${unshipped.join(", ")}), so they cannot be undone. Configure the version that shipped them and uninstall again, or use --keep-data to leave its tables in place.`
        : `"${input.pluginName}" has applied migrations of a part that is off in this configuration (${unshipped.join(", ")}), so they cannot be undone. Add this line to nextly.config.ts and uninstall again: ${input.unshippedUntil}. Or use --keep-data to leave its tables in place.`,
    logContext: {
      plugin: input.pluginName,
      reason: "module-not-shipped",
      modules: [...unshipped],
    },
  });
}

/**
 * Refuse a full uninstall when any module cannot be undone.
 *
 * Running the reversible ones and stopping at the first irreversible module
 * would leave the schema half-undone, which is a worse state than either end:
 * the plugin's tables partly exist, and no module describes what is there.
 * `--keep-data` is the supported answer.
 */
function assertEveryModuleReversible(input: UninstallInput): void {
  const irreversible = input.modules
    .filter(module => !module.reversible)
    .map(module => module.name);

  if (irreversible.length === 0) return;

  throw new NextlyError({
    code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
    publicMessage: `"${input.pluginName}" has migrations that cannot be undone (${irreversible.join(", ")}). Use --keep-data to leave its tables in place.`,
    logContext: { plugin: input.pluginName, irreversible },
  });
}
