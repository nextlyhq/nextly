/**
 * The plugins' archive `rebuild`s, run when the one in-process
 * `data.imported` event announces that a data run ended
 * (`domains/data/held-effects/release-job`).
 *
 * An import or a restore writes entries without running any plugin's hooks,
 * and a run cancelled part-way has written some of them: either way the run
 * ends with `data.imported`, and every plugin that declares a `rebuild` makes
 * again what it keeps from those hooks (address claims, usage counts, problem
 * lists). Nothing that writes the data calls a plugin: core subscribes when
 * the plugins start, so a run ended by another process, or a release job
 * retried after a restart, still reaches every plugin running here, and the
 * job waits for the rebuilds it set off.
 *
 * The rebuilds run through `rebuildPluginData`, the one executor the archive
 * test kit runs them through too: one plugin after another, in plugin order,
 * each failure reported by plugin, whatever was thrown.
 *
 * One subscription however often the app starts. It is recorded with the
 * plugins' subscriptions (`subscription-tracker`), which every start drops
 * before the plugins start again. That record is kept on `globalThis` beside
 * the bus, so a reload that evaluates this module afresh, as Next.js does in
 * development, still takes the earlier handler off the bus that survived it:
 * a rebuild never runs twice, nor for a plugin that is gone or turned off.
 *
 * @module plugins/archive/rebuild-on-import
 */

import type { DataImported } from "../../domains/data/held-effects/end-held-run";
import { DATA_IMPORTED_EVENT } from "../../domains/data/held-effects/release-job";
import { activeExtensionSchema } from "../../domains/schema/extension/active-schema";
import {
  getEventBus,
  type EventBus,
  type EventEnvelope,
} from "../../events/event-bus";
import { consoleLogger } from "../../services/shared";
import { CORE_SECRETS_OWNER } from "../permissions/collect-permissions";
import type { PluginDefinition } from "../plugin-context";
import { recordPluginSubscription } from "../subscription-tracker";

import { rebuildPluginData, type PluginContextOf } from "./calls";
import { collectPluginArchives } from "./collect";

/**
 * The name this subscription is recorded under: core's own, which plugin
 * resolution refuses as a plugin's (`plugins/validate-names`), so it is never
 * filed with a plugin's subscriptions. It is one subscription for every
 * plugin, since the executor runs them in turn.
 */
const SUBSCRIBER = CORE_SECRETS_OWNER;

/**
 * Subscribe the running plugins' `rebuild`s to `data.imported`, recorded so
 * the next start's `clearPluginSubscriptions` takes the subscription back.
 * Nothing is subscribed when no running plugin declares a rebuild. A plugin
 * turned off is not asked: its code is never called.
 *
 * A rebuild that fails is logged under its plugin's name, by the plugin's own
 * logger, with the run, and does not keep the plugins after it from
 * rebuilding.
 */
export function subscribeArchiveRebuilds(
  plugins: readonly PluginDefinition[],
  contextOf: PluginContextOf,
  bus: EventBus = getEventBus()
): void {
  const rebuilds = plugins.some(
    plugin =>
      plugin.enabled !== false &&
      typeof plugin.contributes?.archive?.rebuild === "function"
  );
  if (!rebuilds) return;
  const handler = async ({
    payload,
  }: EventEnvelope<DataImported>): Promise<void> => {
    // Collected when the run ends, as the test kit collects them, from the
    // schema then running.
    const archives = collectPluginArchives({
      plugins,
      schema: activeExtensionSchema(),
    });
    const { failed } = await rebuildPluginData({
      archives,
      imported: { runId: payload.runId, kind: payload.kind },
      contextOf,
    });
    for (const { plugin, reason } of failed) {
      // A plugin with no context here is not running: core's log says so.
      const logger = contextOf(plugin)?.logger ?? consoleLogger;
      logger.error(
        `The plugin "${plugin}" could not rebuild what it derives after a data run`,
        {
          runId: payload.runId,
          kind: payload.kind,
          outcome: payload.outcome,
          reason,
        }
      );
    }
  };
  bus.on(DATA_IMPORTED_EVENT, handler);
  // Not kept in this module: a reload evaluates it afresh and would forget a
  // handler the surviving bus still holds.
  recordPluginSubscription(SUBSCRIBER, () =>
    bus.off(DATA_IMPORTED_EVENT, handler)
  );
}
