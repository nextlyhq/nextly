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
 * One subscription per plugin however often the app starts. Each is recorded
 * with the plugin's other subscriptions (`subscription-tracker`), which a
 * start drops before the plugins start again. That record is kept on
 * `globalThis` beside the bus, so a reload that evaluates this module afresh,
 * as Next.js does in development, still takes the earlier handlers off the
 * bus that survived it: a rebuild never runs twice, nor for a plugin that is
 * gone or turned off.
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
import { recordPluginSubscription } from "../subscription-tracker";

/** What a failed rebuild threw, in words for the log. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Subscribe the `rebuild` of every running plugin that declares one to
 * `data.imported`, each recorded as that plugin's subscription, so the next
 * start's `clearPluginSubscriptions` takes it back. A plugin turned off, or
 * one with no context here, is not subscribed: its code is never called.
 *
 * A rebuild that fails is logged by the plugin's own logger, naming the run,
 * and does not keep another plugin from rebuilding.
 */
export function subscribeArchiveRebuilds(
  plugins: readonly PluginDefinition[],
  contextOf: (plugin: string) => PluginContext | undefined,
  bus: EventBus = getEventBus()
): void {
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
    // Not a list in this module: a reload evaluates it afresh and would
    // forget handlers the surviving bus still holds.
    recordPluginSubscription(plugin.name, () =>
      bus.off(DATA_IMPORTED_EVENT, handler)
    );
  }
}
