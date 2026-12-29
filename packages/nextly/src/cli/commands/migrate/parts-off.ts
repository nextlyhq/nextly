/**
 * What `nextly migrate` says of a plugin's optional part that ran on this
 * database and is off now.
 */
import type { SchemaEventRow } from "../../../domains/schema/events/schema-events-repository";
import { qualifiedFilename } from "../../../domains/schema/migrate/plugin/plugin-migration";
import { appliedPluginShas } from "../../../domains/schema/migrate/plugin/run-plugin-migrations";
import { partStatesOf } from "../../../plugins/part-states";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import type { Logger } from "../../utils/logger";

/**
 * One line for each part the app does not list its plugin for and whose
 * migrations the database records applied: that it is off, that its tables are
 * kept, and the line that turns it on. A part that never ran here has no
 * tables to speak of, so nothing is said. Reads the ledger only where a part
 * that brings migrations is off.
 */
export async function reportPartsOff(
  plugins: readonly PluginDefinition[],
  ledger: () => Promise<readonly SchemaEventRow[]>,
  logger: Pick<Logger, "info">
): Promise<void> {
  const off = plugins.flatMap(plugin =>
    partStatesOf(plugin)
      .filter(state => state.leftOutModules.length > 0)
      .map(state => ({ plugin: plugin.name, ...state }))
  );
  if (off.length === 0) return;
  const applied = appliedPluginShas(await ledger());
  for (const { plugin, part, configLine, leftOutModules } of off) {
    const ran = leftOutModules.some(name =>
      applied.has(qualifiedFilename(plugin, name))
    );
    if (!ran) continue;
    logger.info(
      `The part "${part}" of plugin "${plugin}" is off, and its tables are kept.${
        configLine === undefined
          ? ""
          : ` To turn it on, add this line to nextly.config.ts: ${configLine}`
      }`
    );
  }
}
