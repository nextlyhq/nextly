/**
 * What `nextly db:sync` says of the entities a plugin contributed that the
 * configuration no longer holds: it keeps them, `--remove-orphaned` included,
 * and names each with its plugin, so none is taken for the app's own.
 *
 * No road drops a plugin's data because the plugin left the configuration, so
 * the line names the one way to remove it today, which is a choice of its own:
 * add the plugin back to the configuration, then uninstall it. `nextly prune`
 * says the same, except of a plugin already uninstalled, whose collections the
 * migration history carries (`reportPruneKeptCollections`).
 *
 * @module cli/commands/kept-plugin-entities
 */

import { sourceOfPlugin } from "../../domains/dynamic-collections/services/removed-from-code";
import type { CommandContext } from "../context";

/** A registry row, as far as this reads it. */
interface RecordedRow {
  slug?: unknown;
  source?: unknown;
}

/** What a kind is called in the line. */
const KINDS = {
  collection: "collection(s)",
  single: "single(s)",
  component: "component(s)",
} as const;

const PLUGIN_PREFIX = "plugin:";

/**
 * The command that removes a plugin's data, as an operator types it, once the
 * plugin is back in the configuration: its uninstall drops its tables.
 */
function removePluginDataCommand(plugin: string): string {
  return `nextly plugins uninstall ${plugin}`;
}

/**
 * Names each of `rows` a plugin owns and the configuration does not declare,
 * then, for each of their plugins, the command that removes its data. Says
 * nothing where there is none.
 */
export function reportKeptPluginEntities(
  kind: keyof typeof KINDS,
  rows: readonly RecordedRow[],
  declared: readonly { slug: string }[],
  report: {
    logger: Pick<CommandContext["logger"], "newline" | "info" | "item">;
    /** The command the line says leaves them as they are; `--remove-orphaned` where absent. */
    leftBy?: string;
  }
): void {
  const slugs = new Set(declared.map(entity => entity.slug));
  const kept = rows.flatMap(({ slug, source }) =>
    typeof slug === "string" &&
    typeof source === "string" &&
    source.startsWith(PLUGIN_PREFIX) &&
    !slugs.has(slug)
      ? [{ slug, plugin: source.slice(PLUGIN_PREFIX.length) }]
      : []
  );
  if (kept.length === 0) return;
  const { logger } = report;
  logger.newline();
  logger.info(
    `${kept.length} ${KINDS[kind]} kept, contributed by a plugin and no longer in your config:`
  );
  for (const { slug, plugin } of kept) logger.item(`${slug} (${plugin})`, 1);
  logger.info(
    `${report.leftBy ?? "--remove-orphaned"} leaves them as they are, and no other command removes them. To remove a plugin's data, add the plugin back to your config, then run:`
  );
  for (const plugin of [...new Set(kept.map(entry => entry.plugin))].sort()) {
    logger.item(`"${removePluginDataCommand(plugin)}"`, 1);
  }
}

/** A collection `nextly prune` keeps for a plugin no longer in the config. */
interface PruneKeptCollection {
  slug: string;
  plugin: string;
  /** Whether the plugin's full uninstall has finished. */
  uninstalled: boolean;
}

/**
 * What `nextly prune` says of the collections it keeps for plugins no longer in the config. A
 * plugin not uninstalled gets the line `db:sync` writes, naming the add-back-then-uninstall way to
 * remove its data. A plugin already uninstalled does not: a full uninstall leaves the collections
 * the app's migrations made, and the migration history still carries them, so each is named with
 * its plugin as staying until `nextly plugins remove --data` drops the plugin's data. Says nothing
 * where there is none.
 */
export function reportPruneKeptCollections(
  kept: readonly PruneKeptCollection[],
  declared: readonly { slug: string }[],
  logger: Pick<CommandContext["logger"], "newline" | "info" | "item">
): void {
  reportKeptPluginEntities(
    "collection",
    kept
      .filter(entry => !entry.uninstalled)
      .map(({ slug, plugin }) => ({ slug, source: sourceOfPlugin(plugin) })),
    declared,
    { logger, leftBy: "nextly prune" }
  );
  const slugs = new Set(declared.map(entity => entity.slug));
  const carried = kept.filter(
    entry => entry.uninstalled && !slugs.has(entry.slug)
  );
  if (carried.length === 0) return;
  logger.newline();
  logger.info(
    `${carried.length} ${KINDS.collection} kept, contributed by a plugin already uninstalled and no longer in your config:`
  );
  for (const { slug, plugin } of carried) logger.item(`${slug} (${plugin})`, 1);
  logger.info(
    "A full plugin uninstall leaves them in place, since the app's migrations made them, and the migration history still carries them. Removing a departed plugin's data is a step of its own, which `nextly plugins remove --data` will take once it ships; until then they stay."
  );
}
