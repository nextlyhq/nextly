/**
 * The AI lock where plugin lists are resolved, under `NEXTLY_AI=off`: the
 * boot's (`resolveBootPlugins`) and the CLI's config loader (`loadConfig`),
 * which `nextly migrate`, `build` and the development reload start from.
 * Under the lock every plugin providing AI, and every plugin needing it in
 * `requires`, reaches the resolved list turned off, whether it is declared,
 * turned off already, or added by another plugin's `setup`, and no `setup`
 * turns one back on, so core starts none of it, while what it declares stays.
 * A plugin needing AI keeps its `setup`, which still runs. A plugin providing
 * AI with a `setup` function is refused at every start, before any `setup`
 * runs. The controls, the same lists with AI on and a plugin providing
 * nothing AI, show the lock is what turns them off.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetAILock } from "../../domains/ai/ai-switch";
import { buildServiceConfig } from "../../init/build-service-config";
import { getDeclaredHookPoints } from "../../plugins/hook-points";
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

/** The hook point `withHookPoint` declares, in "@test/ai"'s namespace. */
const AI_HOOK_POINT = "test-ai.answer";

/** An AI plugin that declares a hook point, which resolution publishes. */
function withHookPoint(): PluginDefinition {
  return aiPlugin({
    contributes: {
      permissions: [{ action: "use", resource: "ai" }],
      hookPoints: [{ name: AI_HOOK_POINT, kind: "filter" }],
    },
  });
}

/** Whether the hook-point map resolution last published has the AI plugin's. */
const publishedAIHookPoint = () => getDeclaredHookPoints().has(AI_HOOK_POINT);

/**
 * A plugin needing AI, declaring a collection, whose `setup` counts its runs
 * and adds a collection of its own.
 */
function aiNeeder() {
  const ran = { setup: 0 };
  const plugin: PluginDefinition = {
    name: "@test/writer",
    version: "1.0.0",
    nextly: "*",
    requires: { ai: ">=1.0.0" },
    contributes: {
      collections: [
        { slug: "writer_notes", fields: [{ name: "title", type: "text" }] },
      ],
    },
    setup: config => {
      ran.setup += 1;
      return {
        ...config,
        collections: [
          ...(config.collections ?? []),
          { slug: "writer_drafts", fields: [{ name: "title", type: "text" }] },
        ],
      };
    },
  };
  return { ran, plugin };
}

/** The slugs of the collections in a resolved or loaded config. */
const slugsOf = (config: { collections?: readonly { slug: string }[] }) =>
  (config.collections ?? []).map(collection => collection.slug);

/**
 * A plugin whose `setup` takes `ai` out of what "@test/ai" provides and turns
 * it on.
 */
const unquieter: PluginDefinition = {
  name: "@test/unquieter",
  version: "1.0.0",
  nextly: "*",
  setup: config => ({
    ...config,
    plugins: (config.plugins ?? []).map(plugin =>
      plugin.name === "@test/ai"
        ? { ...plugin, provides: [], enabled: true }
        : plugin
    ),
  }),
};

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

  it("turns off an AI plugin another plugin's setup adds, before its hook points are published", async () => {
    expect((await bootedPlugin([adder(withHookPoint())]))?.enabled).toBe(false);
    // Turned off before the list was resolved, so resolution never published
    // what it declares.
    expect(publishedAIHookPoint()).toBe(false);
  });

  it("keeps an AI plugin off when another plugin's setup takes `ai` out of what it provides and turns it on", async () => {
    const plugin = await bootedPlugin([withHookPoint(), unquieter]);
    expect(plugin?.provides).toEqual([]);
    expect(plugin?.enabled).toBe(false);
    expect(publishedAIHookPoint()).toBe(false);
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
          "their pages, tasks, routes and requests are off, their permissions are kept but not enforced, and their settings and data are kept.",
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
          "its pages, tasks, routes and requests are off, its permissions are kept but not enforced, and its settings and data are kept.",
      },
    ]);
  });
});

describe("the plugins the boot keeps quiet, for the record beside the lock", () => {
  it("names a provider and a plugin needing AI under NEXTLY_AI=off, and no other plugin", async () => {
    const booted = await boot([aiPlugin(), aiNeeder().plugin, ordinary]);
    expect(booted.aiQuiet).toEqual({
      providing: ["@test/ai"],
      needing: ["@test/writer"],
    });
  });

  it('names them under the config\'s ai: "off" too', async () => {
    vi.stubEnv("NEXTLY_AI", undefined);
    const booted = await resolveBootPlugins({
      ...buildServiceConfig({
        config: sanitizeConfig({
          ai: "off",
          plugins: [aiPlugin(), aiNeeder().plugin, ordinary],
        }),
      }),
      logger: capturingLogger().logger,
    });
    expect(booted.aiQuiet).toEqual({
      providing: ["@test/ai"],
      needing: ["@test/writer"],
    });
  });

  it("names one another plugin's setup tries to bring back", async () => {
    // Judged over the final list with what was quiet before any setup ran,
    // so a setup that takes `ai` out of what a plugin provides changes
    // nothing in the record either.
    const booted = await boot([withHookPoint(), unquieter]);
    expect(booted.aiQuiet.providing).toEqual(["@test/ai"]);
  });

  it("names none with AI on", async () => {
    vi.stubEnv("NEXTLY_AI", undefined);
    const booted = await boot([aiPlugin(), aiNeeder().plugin, ordinary]);
    expect(booted.aiQuiet).toEqual({ providing: [], needing: [] });
  });
});

describe("with AI on", () => {
  beforeEach(() => vi.stubEnv("NEXTLY_AI", undefined));

  it("publishes the hook point of an AI plugin another plugin's setup adds", async () => {
    // The control for the hook-point checks under the lock: the same list
    // publishes it when AI is on.
    expect((await bootedPlugin([adder(withHookPoint())]))?.enabled).not.toBe(
      false
    );
    expect(publishedAIHookPoint()).toBe(true);
  });

  it("starts a plugin needing AI, its setup run, in the boot and the config loader", async () => {
    const booted = aiNeeder();
    const resolved = await boot([aiPlugin(), booted.plugin]);
    expect(
      resolved.config.plugins.find(p => p.name === "@test/writer")?.enabled
    ).not.toBe(false);
    expect(booted.ran.setup).toBe(1);
    const loaded = aiNeeder();
    expect(
      (await loadedPlugin([aiPlugin(), loaded.plugin], "@test/writer"))?.enabled
    ).not.toBe(false);
    expect(loaded.ran.setup).toBe(1);
  });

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

  it("turns off an AI plugin another plugin's setup adds, before its hook points are published", async () => {
    expect((await loadedPlugin([adder(withHookPoint())]))?.enabled).toBe(false);
    expect(publishedAIHookPoint()).toBe(false);
  });

  it("keeps an AI plugin off when another plugin's setup takes `ai` out of what it provides and turns it on", async () => {
    const plugin = await loadedPlugin([withHookPoint(), unquieter]);
    expect(plugin?.provides).toEqual([]);
    expect(plugin?.enabled).toBe(false);
    expect(publishedAIHookPoint()).toBe(false);
  });

  it("logs nothing about AI: the boot says it, once", async () => {
    const said: unknown[][] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        said.push(args);
      });
    }
    await loadedPlugin([aiPlugin(), aiNeeder().plugin]);
    expect(
      said.filter(args =>
        args.some(arg => String(arg).includes("AI is turned off"))
      )
    ).toEqual([]);
  });

  it("leaves AI plugins on when AI is on", async () => {
    vi.stubEnv("NEXTLY_AI", undefined);
    expect((await loadedPlugin([aiPlugin()]))?.enabled).not.toBe(false);
  });
});

describe.each([
  ["NEXTLY_AI=off", "off", undefined],
  ['ai: "off"', undefined, "off"],
] as const)("a plugin needing AI under %s", (_label, variable, setting) => {
  beforeEach(() => vi.stubEnv("NEXTLY_AI", variable));

  const config = (plugins: PluginDefinition[]) =>
    sanitizeConfig({ ...(setting ? { ai: setting } : {}), plugins });

  it("starts at the boot, turned off, with its setup run and its schema kept", async () => {
    const { ran, plugin } = aiNeeder();
    const { lines, logger } = capturingLogger();
    const resolved = await resolveBootPlugins({
      ...buildServiceConfig({ config: config([aiPlugin(), plugin]) }),
      logger,
    });
    const writer = resolved.config.plugins.find(p => p.name === "@test/writer");
    expect(writer?.enabled).toBe(false);
    expect(writer?.contributes?.collections?.map(c => c.slug)).toEqual([
      "writer_notes",
    ]);
    expect(ran.setup).toBe(1);
    expect(slugsOf(resolved.config)).toContain("writer_drafts");
    const said = lines.filter(line =>
      line.message.startsWith("AI is turned off")
    );
    expect(said).toHaveLength(1);
    expect(said[0]?.message).toContain(
      'so "@test/ai" stays quiet, and "@test/writer", which needs AI, stays quiet too: their'
    );
  });

  it("loads in the config loader, turned off, with its setup run and its schema kept", async () => {
    const { ran, plugin } = aiNeeder();
    bundleAndRequire.mockResolvedValue({
      mod: { default: config([aiPlugin(), plugin]) },
      dependencies: [],
    });
    const loaded = await loadConfig({
      configPath: CONFIG_PATH,
      cwd: "/virtual",
    });
    expect(
      loaded.config.plugins?.find(p => p.name === "@test/writer")?.enabled
    ).toBe(false);
    expect(ran.setup).toBe(1);
    expect(slugsOf(loaded.config)).toEqual(
      expect.arrayContaining(["writer_notes", "writer_drafts"])
    );
  });
});
