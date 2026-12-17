/**
 * What `nextly db:sync` says of the entities a plugin contributed that the
 * configuration no longer holds: it keeps them, `--remove-orphaned` included,
 * and names each with its plugin, so none is taken for the app's own.
 *
 * No road drops a plugin's data because the plugin left the configuration, so
 * the line names the one way to remove it today, which is a choice of its own:
 * add the plugin back to the configuration, then uninstall it.
 *
 * @module cli/commands/kept-plugin-entities
 */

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
