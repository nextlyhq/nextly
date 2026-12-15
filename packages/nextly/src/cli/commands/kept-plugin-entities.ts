/**
 * What `nextly db:sync` says of the entities a plugin contributed that the
 * configuration no longer holds: it keeps them, `--remove-orphaned` included,
 * and names each with its plugin, so none is taken for the app's own.
 *
 * No road drops a plugin's data because the plugin left the configuration, so
 * the line names the one way to remove it, which is a choice of its own: the
 * plugin's removal with its data, exported first or dropped outright.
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

/** The commands that remove a plugin's data, as an operator types them. */
function removePluginDataCommands(plugin: string): {
  exportDrop: string;
  drop: string;
} {
  return {
    exportDrop: `nextly plugins remove ${plugin} --data export-drop`,
    drop: `nextly plugins remove ${plugin} --data drop`,
  };
}

/**
 * Names each of `rows` a plugin owns and the configuration does not declare,
 * then, for each of their plugins, the commands that remove its data. Says
 * nothing where there is none.
 */
export function reportKeptPluginEntities(
  kind: keyof typeof KINDS,
  rows: readonly RecordedRow[],
  declared: readonly { slug: string }[],
  report: {
    logger: Pick<CommandContext["logger"], "newline" | "info" | "item">;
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
    "--remove-orphaned leaves them as they are, and no other command removes them. To remove a plugin's data, export it first, or drop it:"
  );
  for (const plugin of [...new Set(kept.map(entry => entry.plugin))].sort()) {
    const { exportDrop, drop } = removePluginDataCommands(plugin);
    logger.item(`"${exportDrop}", or "${drop}"`, 1);
  }
}
