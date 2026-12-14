/**
 * Each plugin's archive `rebuild`, subscribed to the one in-process
 * `data.imported` event a data run's end announces
 * (`domains/data/held-effects/release-job`).
 *
 * An import or a restore writes entries without running any plugin's hooks,
 * and a run cancelled part-way has written some of them: either way the run
 * ends with `data.imported`, and every plugin that declares a `rebuild` makes
 * again what it keeps from those hooks (address claims, usage counts, problem
 * lists). Nothing that writes the data calls a plugin: core subscribes each
 * one when the plugins start, so a run ended by another process, or a release
 * job retried after a restart, still reaches every plugin running here, and
 * the job waits for the rebuilds it set off.
 *
 * One subscription per plugin however often the app starts: each start drops
 * the previous ones first, so a reload neither runs a rebuild twice nor keeps
 * one for a plugin that is gone or turned off.
 *
 * @module plugins/archive/rebuild-on-import
 */

import type { DataImported } from "../../domains/data/held-effects/end-held-run";
import { DATA_IMPORTED_EVENT } from "../../domains/data/held-effects/release-job";
import {
  getEventBus,
  type EventBus,
  type EventEnvelope,
} from "../../events/event-bus";
import type { PluginContext, PluginDefinition } from "../plugin-context";

/** The handlers the last start subscribed, with the bus each is on. */
const subscribed: Array<{
  bus: EventBus;
  handler: (event: EventEnvelope<DataImported>) => Promise<void>;
}> = [];

/** What a failed rebuild threw, in words for the log. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Subscribe the `rebuild` of every running plugin that declares one to
 * `data.imported`, in place of whatever an earlier start subscribed. A
 * plugin turned off, or one with no context here, is not subscribed: its
 * code is never called.
 *
 * A rebuild that fails is logged by the plugin's own logger, naming the run,
 * and does not keep another plugin from rebuilding.
 */
export function subscribeArchiveRebuilds(
  plugins: readonly PluginDefinition[],
  contextOf: (plugin: string) => PluginContext | undefined,
  bus: EventBus = getEventBus()
): void {
  for (const earlier of subscribed.splice(0)) {
    earlier.bus.off(DATA_IMPORTED_EVENT, earlier.handler);
  }
  for (const plugin of plugins) {
    const archive = plugin.contributes?.archive;
    if (plugin.enabled === false || typeof archive?.rebuild !== "function") {
      continue;
    }
    const context = contextOf(plugin.name);
    if (context === undefined) continue;
    const handler = async ({
      payload,
    }: EventEnvelope<DataImported>): Promise<void> => {
      try {
        await archive.rebuild?.(context, {
          runId: payload.runId,
          kind: payload.kind,
        });
      } catch (error) {
        context.logger.error(
          `The plugin "${plugin.name}" could not rebuild what it derives after a data run`,
          {
            runId: payload.runId,
            kind: payload.kind,
            outcome: payload.outcome,
            reason: reasonOf(error),
          }
        );
      }
    };
    bus.on(DATA_IMPORTED_EVENT, handler);
    subscribed.push({ bus, handler });
  }
}
