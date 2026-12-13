/**
 * The AI lock where plugin lists are resolved, under `NEXTLY_AI=off`: the
 * boot's (`resolveBootPlugins`) and the CLI's config loader (`loadConfig`),
 * which `nextly migrate`, `build` and the development reload start from.
 * Under the lock every plugin providing AI reaches the resolved list turned
 * off, whether it is declared, turned off already, or added by another
 * plugin's `setup`, so core runs none of its code, while what it declares
 * stays. A plugin providing AI with a `setup` function is refused at every
 * start, before any `setup` runs. The controls, the same lists with AI on and
 * a plugin providing nothing AI, show the lock is what turns them off.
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

/** A plugin providing AI, declaring a permission as the AI package does. */
function aiPlugin(over: Partial<PluginDefinition> = {}): PluginDefinition {
  return {
    name: "@test/ai",
    version: "1.0.0",
    nextly: "*",
    provides: ["ai"],
    contributes: { permissions: [{ action: "use", resource: "ai" }] },
    ...over,
  };
}

/** A plugin providing nothing AI, with a `setup` that changes nothing. */
const ordinary: PluginDefinition = {
  name: "@test/ordinary",
  version: "1.0.0",
  nextly: "*",
  setup: config => config,
};

/** A plugin whose `setup` adds `added` to the list. */
function adder(added: PluginDefinition): PluginDefinition {
  return {
    name: "@test/adder",
    version: "1.0.0",
    nextly: "*",
    setup: config => ({
      ...config,
      plugins: [...(config.plugins ?? []), added],
    }),
  };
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

/** Every line a boot logs, by level. */
function capturingLogger() {
  const lines: { level: string; message: string }[] = [];
  const at = (level: string) => (message: string) => {
    lines.push({ level, message });
  };
  return {
    lines,
    logger: {
      debug: at("debug"),
      info: at("info"),
      warn: at("warn"),
      error: at("error"),
    },
  };
}

const boot = (plugins: PluginDefinition[], logger = capturingLogger().logger) =>
  resolveBootPlugins({
    ...buildServiceConfig({ config: sanitizeConfig({ plugins }) }),
    logger,
  });

/** The named plugin as the boot resolved it. */
async function bootedPlugin(plugins: PluginDefinition[], name = "@test/ai") {
  const booted = await boot(plugins);
  return booted.config.plugins.find(plugin => plugin.name === name);
}

/** The named plugin as the config loader resolved it. */
async function loadedPlugin(plugins: PluginDefinition[], name = "@test/ai") {
  bundleAndRequire.mockResolvedValue({
    mod: { default: { plugins } },
    dependencies: [],
  });
  const loaded = await loadConfig({ configPath: CONFIG_PATH, cwd: "/virtual" });
  return loaded.config.plugins?.find(plugin => plugin.name === name);
}

const WITH_SETUP = {
  code: "PLUGIN_RESOLUTION_ERROR",
  logContext: { reason: "ai-plugin-with-setup", plugins: ["@test/ai"] },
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
  it("starts with an AI plugin declared and turned on, turned off and its permissions kept", async () => {
    const plugin = await bootedPlugin([aiPlugin()]);
    expect(plugin?.enabled).toBe(false);
    expect(plugin?.contributes?.permissions).toEqual([
      { action: "use", resource: "ai" },
    ]);
  });

  it("starts with an AI plugin the config turned off, still turned off", async () => {
    expect((await bootedPlugin([aiPlugin({ enabled: false })]))?.enabled).toBe(
      false
    );
  });

  it("turns off an AI plugin another plugin's setup adds", async () => {
    expect((await bootedPlugin([adder(aiPlugin())]))?.enabled).toBe(false);
  });

  it("leaves a plugin providing nothing AI on, and its setup run", async () => {
    let ran = 0;
    const plugin = await bootedPlugin(
      [
        aiPlugin(),
        {
          ...ordinary,
          setup: config => {
            ran += 1;
            return config;
          },
        },
      ],
      ordinary.name
    );
    expect(plugin?.enabled).not.toBe(false);
    expect(ran).toBe(1);
  });

  it("logs one line naming the plugin and the variable", async () => {
    const { lines, logger } = capturingLogger();
    await boot(
      [adder(aiPlugin({ name: "@test/added-ai" })), aiPlugin()],
      logger
    );
    const said = lines.filter(line =>
      line.message.startsWith("AI is turned off")
    );
    expect(said).toEqual([
      {
        level: "info",
        message:
          'AI is turned off for this site by NEXTLY_AI=off, so "@test/ai" and "@test/added-ai" stay quiet: ' +
          "their pages, permissions, tasks, routes and requests are off; their settings and data are kept.",
      },
    ]);
  });

  it('logs the config\'s ai: "off" as the setting when the config turned AI off', async () => {
    vi.stubEnv("NEXTLY_AI", undefined);
    const { lines, logger } = capturingLogger();
    await resolveBootPlugins({
      ...buildServiceConfig({
        config: sanitizeConfig({ ai: "off", plugins: [aiPlugin()] }),
      }),
      logger,
    });
    expect(
      lines.filter(line => line.message.startsWith("AI is turned off"))
    ).toEqual([
      {
        level: "info",
        message:
          'AI is turned off for this site by ai: "off" in the Nextly config, so "@test/ai" stays quiet: ' +
          "its pages, permissions, tasks, routes and requests are off; its settings and data are kept.",
      },
    ]);
  });
});

describe("with AI on", () => {
  beforeEach(() => vi.stubEnv("NEXTLY_AI", undefined));

  it("leaves an AI plugin on and logs nothing about it", async () => {
    const { lines, logger } = capturingLogger();
    const booted = await boot([aiPlugin()], logger);
    expect(
      booted.config.plugins.find(plugin => plugin.name === "@test/ai")?.enabled
    ).not.toBe(false);
    expect(
      lines.filter(line => line.message.startsWith("AI is turned off"))
    ).toEqual([]);
  });
});

describe("a plugin providing AI with a setup function", () => {
  /** An AI plugin with `setup`, counting its runs. */
  function withSetup() {
    const ran = { setup: 0 };
    const plugin = aiPlugin({
      setup: config => {
        ran.setup += 1;
        return config;
      },
    });
    return { ran, plugin };
  }

  it.each([
    ["AI is on", undefined],
    ["NEXTLY_AI=off", "off"],
  ])(
    "is refused at the boot when %s, before its setup runs",
    async (_label, value) => {
      vi.stubEnv("NEXTLY_AI", value);
      const { ran, plugin } = withSetup();
      expect(await refusalOf(() => boot([plugin]))).toMatchObject(WITH_SETUP);
      expect(ran.setup).toBe(0);
    }
  );

  it("is refused at the boot when another plugin's setup adds it", async () => {
    vi.stubEnv("NEXTLY_AI", undefined);
    expect(
      await refusalOf(() => boot([adder(withSetup().plugin)]))
    ).toMatchObject(WITH_SETUP);
  });

  it.each([
    ["AI is on", undefined],
    ["NEXTLY_AI=off", "off"],
  ])(
    "is refused by the config loader when %s, before its setup runs",
    async (_label, value) => {
      vi.stubEnv("NEXTLY_AI", value);
      const { ran, plugin } = withSetup();
      expect(await refusalOf(() => loadedPlugin([plugin]))).toMatchObject(
        WITH_SETUP
      );
      expect(ran.setup).toBe(0);
    }
  );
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
    expect((await bootedPlugin([lifter(aiPlugin())]))?.enabled).toBe(false);
  });

  it("is read as the lock stood before any setup ran, in the config loader", async () => {
    expect((await loadedPlugin([lifter(aiPlugin())]))?.enabled).toBe(false);
  });
});

describe("the CLI config loader under NEXTLY_AI=off", () => {
  it("loads a config with an AI plugin, turned off and its permissions kept", async () => {
    const plugin = await loadedPlugin([aiPlugin()]);
    expect(plugin?.enabled).toBe(false);
    expect(plugin?.contributes?.permissions).toEqual([
      { action: "use", resource: "ai" },
    ]);
  });

  it("turns off an AI plugin another plugin's setup adds", async () => {
    expect((await loadedPlugin([adder(aiPlugin())]))?.enabled).toBe(false);
  });

  it("leaves AI plugins on when AI is on", async () => {
    vi.stubEnv("NEXTLY_AI", undefined);
    expect((await loadedPlugin([aiPlugin()]))?.enabled).not.toBe(false);
  });
});
