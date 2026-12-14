/**
 * The subscription that runs each plugin's archive `rebuild` when a data run
 * ends (`rebuild-on-import`), on the process's own event bus, as the plugins'
 * starts leave it:
 *
 * - a turned-off plugin is never told, even when it has a context to be told
 *   in;
 * - each start takes the previous start's subscriptions back, also when a
 *   reload evaluated this module afresh in between, as Next.js does in
 *   development, while the bus, kept on `globalThis`, survives with every
 *   handler on it;
 * - a rebuild that throws something that is not an error, and cannot even be
 *   turned into text, is still logged under its plugin's name with the run,
 *   and the plugins after it still rebuild.
 *
 * A start drops every plugin's earlier subscriptions first
 * (`clearPluginSubscriptions` in `initializePlugins`), then subscribes again;
 * the tests start the plugins that way. How the run's end reaches the
 * subscription, through the release job and on each database, is
 * `rebuild-on-import.integration.test.ts`.
 */
import { afterEach, expect, it, vi } from "vitest";

import type { DataImported } from "../../../domains/data/held-effects/end-held-run";
import { DATA_IMPORTED_EVENT } from "../../../domains/data/held-effects/release-job";
import { getEventBus, resetEventBus } from "../../../events/event-bus";
import {
  definePlugin,
  type PluginContext,
  type PluginDefinition,
} from "../../plugin-context";
import { clearPluginSubscriptions } from "../../subscription-tracker";

afterEach(() => {
  clearPluginSubscriptions();
  resetEventBus();
  vi.resetModules();
  vi.clearAllMocks();
});

/** Each rebuild a plugin was asked for, by plugin and run. */
const told: string[] = [];

/** A plugin whose rebuild records what it is told, or throws `throws`. */
function counting(
  name: string,
  options: { enabled?: boolean; throws?: unknown } = {}
): PluginDefinition {
  return definePlugin({
    name,
    version: "1.0.0",
    nextly: ">=0.0.0",
    ...(options.enabled === false ? { enabled: false } : {}),
    contributes: {
      archive: {
        rebuild: (_ctx, imported) => {
          if ("throws" in options) throw options.throws;
          told.push(`${name} ${imported.runId}`);
        },
      },
    },
  });
}

/** Every plugin has a context here, a turned-off one included. */
const context = { logger: { error: vi.fn() } } as unknown as PluginContext;

/** A run ends: its event, and every rebuild it set off finished. */
async function endRun(runId: string): Promise<void> {
  const imported: DataImported = {
    runId,
    kind: "import",
    outcome: "finished",
    collections: {},
    singles: {},
  };
  getEventBus().emit(DATA_IMPORTED_EVENT, imported);
  await getEventBus().settle();
}

/** The plugins start: earlier subscriptions dropped, then each made again. */
async function start(plugins: PluginDefinition[]): Promise<unknown> {
  const tracker = await import("../../subscription-tracker");
  const module = await import("../rebuild-on-import");
  tracker.clearPluginSubscriptions();
  module.subscribeArchiveRebuilds(plugins, () => context);
  return module;
}

it("tells a running plugin once per run, and a turned-off one never", async () => {
  told.length = 0;
  await start([
    counting("@test/on"),
    counting("@test/off", { enabled: false }),
  ]);

  await endRun("run-1");
  expect(told).toEqual(["@test/on run-1"]);
});

it("tells a plugin once per run after a reload evaluates the module afresh", async () => {
  told.length = 0;
  const plugins = [counting("@test/on")];
  const first = await start(plugins);

  // A reload: the module is evaluated afresh, the bus is the same one.
  vi.resetModules();
  const second = await start(plugins);
  expect(second).not.toBe(first);

  await endRun("run-1");
  expect(told).toEqual(["@test/on run-1"]);
});

it("logs a rebuild that throws a value that cannot be turned into text, and still rebuilds the rest", async () => {
  told.length = 0;
  // No prototype, so no way to text: `String()` of it throws.
  const thrown: unknown = Object.create(null);
  await start([
    counting("@test/odd", { throws: thrown }),
    counting("@test/on"),
  ]);

  await endRun("run-1");
  expect(context.logger.error).toHaveBeenCalledWith(
    expect.stringContaining("@test/odd"),
    expect.objectContaining({
      runId: "run-1",
      reason: "the rebuild failed with a value that is not an error",
    })
  );
  expect(told).toEqual(["@test/on run-1"]);
});
