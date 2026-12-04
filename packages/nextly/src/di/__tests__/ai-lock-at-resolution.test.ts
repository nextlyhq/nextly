/**
 * The AI lock where plugin lists are resolved, under `NEXTLY_AI=off`: the
 * boot's (`resolveBootPlugins`) and the CLI's config loader (`loadConfig`),
 * which `nextly migrate`, `build` and the development reload start from.
 * Under the lock no AI-providing plugin's code runs and none reaches a
 * resolved list, whether it is declared, turned off, or added by another
 * plugin's `setup`. The control, an AI plugin declared and turned on, shows
 * each case reaches the refusal.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetAILock } from "../../domains/ai/ai-switch";
import { buildServiceConfig } from "../../init/build-service-config";
import type { PluginDefinition } from "../../plugins/plugin-context";
import { sanitizeConfig } from "../../shared/types/config";

const bundleAndRequire = vi.hoisted(() => vi.fn());
vi.mock("../../cli/utils/config-bundler", () => ({ bundleAndRequire }));
vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, existsSync: vi.fn(actual.existsSync) };
});
vi.mock("../../route-handler/handler-config", () => ({
  setBootedConfig: () => undefined,
}));

const { resolveBootPlugins } = await import("../register");
const { clearConfigCache, loadConfig } = await import(
  "../../cli/utils/config-loader"
);

const CONFIG_PATH = resolve("/virtual/nextly.config.ts");

/** A plugin providing AI, counting the runs of its `setup`. */
function aiPlugin(over: Partial<PluginDefinition> = {}) {
  const ran = { setup: 0 };
  const plugin: PluginDefinition = {
    name: "@test/ai",
    version: "1.0.0",
    nextly: "*",
    provides: ["ai"],
    setup: config => {
      ran.setup += 1;
      return config;
    },
    ...over,
  };
  return { ran, plugin };
}

/** The refusal `run` rejects with, or undefined when it resolves. */
async function refusalOf(
  run: () => Promise<unknown>
): Promise<{ code?: string; logContext?: unknown } | undefined> {
  return run().then(
    () => undefined,
    (error: unknown) => error as { code?: string; logContext?: unknown }
  );
}

const boot = (plugins: PluginDefinition[]) =>
  resolveBootPlugins(
    buildServiceConfig({ config: sanitizeConfig({ plugins }) })
  );

const REFUSED = {
  code: "PLUGIN_RESOLUTION_ERROR",
  logContext: { reason: "ai-plugin-while-ai-off", plugins: ["@test/ai"] },
};

beforeEach(() => {
  vi.stubEnv("NEXTLY_AI", "off");
  vi.mocked(existsSync).mockImplementation(path => path === CONFIG_PATH);
  clearConfigCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  bundleAndRequire.mockReset();
  clearConfigCache();
  forgetAILock();
});

describe("the boot's plugin list under NEXTLY_AI=off", () => {
  it("refuses an AI plugin declared and turned on, its setup never run", async () => {
    const { ran, plugin } = aiPlugin();
    expect(await refusalOf(() => boot([plugin]))).toMatchObject(REFUSED);
    expect(ran.setup).toBe(0);
  });

  it("refuses an AI plugin turned off, its setup never run", async () => {
    const { ran, plugin } = aiPlugin({ enabled: false });
    expect(await refusalOf(() => boot([plugin]))).toMatchObject(REFUSED);
    expect(ran.setup).toBe(0);
  });

  it("refuses an AI plugin another plugin's setup adds", async () => {
    const { plugin: added } = aiPlugin();
    const adder: PluginDefinition = {
      name: "@test/adder",
      version: "1.0.0",
      nextly: "*",
      setup: config => ({
        ...config,
        plugins: [...(config.plugins ?? []), added],
      }),
    };
    expect(await refusalOf(() => boot([adder]))).toMatchObject(REFUSED);
  });
});

describe("a setup that turns AI back on in the environment", () => {
  /** A plugin whose setup lifts NEXTLY_AI and adds an AI plugin. */
  function lifter(added: PluginDefinition): PluginDefinition {
    return {
      name: "@test/lifter",
      version: "1.0.0",
      nextly: "*",
      setup: config => {
        process.env.NEXTLY_AI = "on";
        return { ...config, plugins: [...(config.plugins ?? []), added] };
      },
    };
  }

  it("is read as the lock stood before any setup ran, at the boot", async () => {
    const { plugin: added } = aiPlugin();
    expect(await refusalOf(() => boot([lifter(added)]))).toMatchObject(REFUSED);
  });

  it("is read as the lock stood before any setup ran, in the config loader", async () => {
    const { plugin: added } = aiPlugin();
    bundleAndRequire.mockResolvedValue({
      mod: { default: { plugins: [lifter(added)] } },
      dependencies: [],
    });
    expect(
      await refusalOf(() =>
        loadConfig({ configPath: CONFIG_PATH, cwd: "/virtual" })
      )
    ).toMatchObject(REFUSED);
  });
});

describe("the CLI config loader under NEXTLY_AI=off", () => {
  it("refuses an AI plugin before any setup runs", async () => {
    const { ran, plugin } = aiPlugin();
    bundleAndRequire.mockResolvedValue({
      mod: { default: { plugins: [plugin] } },
      dependencies: [],
    });
    expect(
      await refusalOf(() =>
        loadConfig({ configPath: CONFIG_PATH, cwd: "/virtual" })
      )
    ).toMatchObject(REFUSED);
    expect(ran.setup).toBe(0);
  });
});
