/**
 * What the plugins subscribed to is taken back whenever they stop: at a
 * start with no plugin left, at shutdown, and when a start fails and is
 * rolled back.
 *
 * The event bus lives on `globalThis` and outlives a registration. Each start
 * drops the plugins' earlier subscriptions, but a start with no plugins used
 * to return before it got there, and neither shutting the services down nor
 * rolling back a failed start dropped them. So a plugin removed from the
 * config, or destroyed, kept its handlers, and the next import ran its
 * rebuild through the context of a plugin that was gone.
 *
 * Each case starts the services against a file-backed SQLite with a plugin
 * that declares a rebuild, stops its plugins one way, then ends a data run. A
 * failed start is rolled back through the release that shutdown uses too
 * (`releaseServices`), so the second and third cases read one place.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createAdapter } from "../../database/factory";
import type { DataImported } from "../../domains/data/held-effects/end-held-run";
import { DATA_IMPORTED_EVENT } from "../../domains/data/held-effects/release-job";
import { getEventBus, resetEventBus } from "../../events/event-bus";
import type { PluginDefinition } from "../../plugins/plugin-context";

vi.mock("../../route-handler/handler-config", () => ({
  setBootedConfig: () => undefined,
}));

const { clearServices, registerServices, shutdownServices } = await import(
  "../register"
);

let file: string;
let dir: string;
/** Each run the plugin's rebuild was told of. */
const told: string[] = [];
/**
 * The adapters handed to the starts. Whoever hands one in closes it: a cleared or a failed start
 * leaves it open, and Windows deletes no file that is.
 */
const adapters: Awaited<ReturnType<typeof createAdapter>>[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-plugin-subscriptions-"));
  file = join(dir, "nextly.db");
  told.length = 0;
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("DB_DIALECT", "sqlite");
});

afterEach(async () => {
  await shutdownServices();
  for (const adapter of adapters.splice(0)) await adapter.disconnect();
  resetEventBus();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** A plugin whose rebuild records each run it is told of. */
const rebuilding = {
  name: "@acme/rebuilding",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    archive: {
      rebuild: (_ctx: unknown, imported: { runId: string }) => {
        told.push(imported.runId);
      },
    },
  },
} as unknown as PluginDefinition;

async function start(plugins: PluginDefinition[]): Promise<void> {
  const adapter = await createAdapter({
    type: "sqlite",
    url: `file:${file}`,
  } as Parameters<typeof createAdapter>[0]);
  adapters.push(adapter);
  await registerServices({
    adapter,
    plugins,
  } as unknown as Parameters<typeof registerServices>[0]);
}

/** A data run ends, and every handler it set off has finished. */
async function ended(runId: string): Promise<void> {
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

it("runs no rebuild of a plugin the start before had and this one has not", async () => {
  await start([rebuilding]);
  // The mechanism is reached: while the plugin runs, a run tells it.
  await ended("while-there");
  expect(told).toEqual(["while-there"]);

  // A reload, as development starts again after a config change: the
  // services cleared without a shutdown, then started without the plugin.
  clearServices();
  await start([]);
  await ended("after-removal");
  expect(told).toEqual(["while-there"]);
});

it("runs no rebuild of a plugin after the services shut down", async () => {
  await start([rebuilding]);
  await ended("while-there");
  expect(told).toEqual(["while-there"]);

  await shutdownServices();
  await ended("after-shutdown");
  expect(told).toEqual(["while-there"]);
});

it("runs no rebuild of a plugin whose start failed and was rolled back", async () => {
  const unready = {
    name: "@acme/unready",
    version: "1.0.0",
    nextly: "*",
    onReady: () => {
      throw new Error("not ready");
    },
  } as unknown as PluginDefinition;

  await expect(start([rebuilding, unready])).rejects.toThrow();
  await ended("after-rollback");
  expect(told).toEqual([]);
});
