/**
 * The config's `ai: "off"` reaches the running site: written with
 * `defineConfig`, started with `getNextly` as an app starts, it locks AI off,
 * and a plugin's `setup` can neither read the setting nor change it.
 *
 * The setting passes through the sanitizer, the service config the start
 * builds and the boot step that records the lock; one of them leaving it
 * behind would let the config validate and AI stay on, so the whole road is
 * what each case starts. SQLite only: the lock is read from the config and
 * the environment, never from the database, so another dialect adds nothing.
 */
// Set before the start (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import { createAdapter } from "../../../database/factory";
import {
  shutdownServices,
  type NextlyServiceConfig,
} from "../../../di/register";
import { getNextly, startSettled } from "../../../init";
import { capabilityProvider } from "../../../plugins/capabilities";
import { definePlugin } from "../../../plugins/plugin-context";
import { createTestNextly } from "../../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../../route-handler/auth-handler";
import { _resetEnvCache } from "../../../shared/lib/env";
import { sanitizeConfig } from "../../../shared/types/config";
import { AI_LOCK_VARIABLE, type AIProvider } from "../ai-contract";
import { aiLockSourceOfBoot, aiTurnedOff, forgetAILock } from "../ai-switch";

/** The permissions the stub provider declares, as the AI package will. */
const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
} as const;

/** A provider that answers status and is never asked to run. */
const provider: AIProvider = {
  permissions: DECLARED,
  status: () => ({ roles: { writer: true } }),
  run: () => Promise.reject(new Error("not used here")),
  stream: () => Promise.reject(new Error("not used here")),
  embed: () => Promise.reject(new Error("not used here")),
};

const aiPlugin = definePlugin({
  name: "@test/ai",
  version: "1.0.0",
  nextly: ">=0.0.0",
  provides: ["ai"],
  contributes: {
    services: { ai: () => provider },
    permissions: Object.values(DECLARED).map(p => ({ ...p })),
  },
});

/** A plugin needing AI, kept quiet with the provider while AI is off. */
const needsAI = definePlugin({
  name: "@test/needs-ai",
  version: "1.0.0",
  nextly: ">=0.0.0",
  requires: { ai: ">=0.0.0" },
});

/** A plugin with nothing to do with AI, which AI being off leaves alone. */
const ordinary = definePlugin({
  name: "@test/ordinary",
  version: "1.0.0",
  nextly: ">=0.0.0",
});

/**
 * A plugin whose `setup` records whether it was handed the AI setting and
 * returns the config with the setting replaced by `writes`.
 */
function settingPlugin(writes: unknown) {
  const seen: { handed?: boolean } = {};
  const plugin = definePlugin({
    name: "@test/setting",
    version: "1.0.0",
    nextly: ">=0.0.0",
    setup: (config: NextlyServiceConfig) => {
      seen.handed = Object.prototype.hasOwnProperty.call(config, "ai");
      return { ...config, ai: writes } as NextlyServiceConfig;
    },
  });
  return { seen, plugin };
}

/**
 * Plugins that try to lift the lock while the site starts: one whose `setup`
 * and one whose `init` delete `NEXTLY_AI` from the environment, and one whose
 * `setup` returns the config with its AI setting replaced.
 */
function liftingPlugins() {
  return [
    definePlugin({
      name: "@test/setup-lifts",
      version: "1.0.0",
      nextly: ">=0.0.0",
      setup: (config: NextlyServiceConfig) => {
        delete process.env[AI_LOCK_VARIABLE];
        return config;
      },
    }),
    definePlugin({
      name: "@test/init-lifts",
      version: "1.0.0",
      nextly: ">=0.0.0",
      init: () => {
        delete process.env[AI_LOCK_VARIABLE];
      },
    }),
    settingPlugin("on").plugin,
  ];
}

describe("the config's ai setting on a started site (sqlite)", () => {
  let url: string;
  let dir: string;

  const adapterFor = (): Promise<DrizzleAdapter> =>
    createAdapter({ type: "sqlite", url } as Parameters<
      typeof createAdapter
    >[0]) as Promise<DrizzleAdapter>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "nextly-ai-lock-"));
    url = `file:${join(dir, "start.db")}`;
    // The start opens the database the environment names, with no lock set
    // there, so only the config can turn AI off.
    vi.stubEnv("DB_DIALECT", "sqlite");
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv(AI_LOCK_VARIABLE, undefined);
    _resetEnvCache();
    // Migrated for the plugins, as a deployment that ran `nextly migrate`.
    await createTestNextly({
      adapter: (await adapterFor()) as never,
      plugins: [aiPlugin],
    });
    await shutdownServices();
    forgetAILock();
  }, 180_000);

  afterEach(async () => {
    await shutdownServices();
    resetDispatcherForTests();
    forgetAILock();
    vi.unstubAllEnvs();
    _resetEnvCache();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Start the site from `config` and report what AI answers on it. */
  async function started(config: Parameters<typeof defineConfig>[0]) {
    const nextly = await getNextly({
      config: sanitizeConfig(defineConfig(config)) as never,
      adapter: await adapterFor(),
    });
    await startSettled();
    try {
      const status = await nextly.ai.status({ overrideAccess: true });
      // The plugin providing AI on this start, if one started.
      return {
        locked: aiTurnedOff(),
        source: aiLockSourceOfBoot(),
        status,
        provider: capabilityProvider("ai"),
      };
    } finally {
      await nextly.shutdown();
    }
  }

  it('locks AI off when the config says ai: "off"', async () => {
    // No AI plugin: with one, the plugin stays quiet (below).
    const run = await started({ ai: "off", plugins: [] });
    expect(run.locked).toBe(true);
    expect(run.status).toMatchObject({
      configured: false,
      reason: "turned-off",
      // No plugin was there to keep quiet.
      quietPlugins: [],
    });
  }, 180_000);

  it('starts with an AI plugin under ai: "off", the plugin quiet and AI turned off', async () => {
    const run = await started({ ai: "off", plugins: [aiPlugin] });
    expect(run.locked).toBe(true);
    // Turned off rather than unconfigured: the reason is the setting, and the
    // plugin did not start, so nothing provides AI, where the control below
    // has it.
    expect(run.status).toMatchObject({
      configured: false,
      reason: "turned-off",
    });
    expect(run.provider).toBeUndefined();
  }, 180_000);

  it('names the plugins kept quiet under ai: "off", the provider and one needing AI, and no other', async () => {
    const run = await started({
      ai: "off",
      plugins: [aiPlugin, needsAI, ordinary],
    });
    expect(run.status.quietPlugins).toEqual(["@test/ai", "@test/needs-ai"]);
  }, 180_000);

  it("leaves AI on when the config says nothing about it", async () => {
    // The control: the same start without the setting, so the lock above is
    // the setting's and not something every start does.
    const run = await started({ plugins: [aiPlugin] });
    expect(run.locked).toBe(false);
    expect(run.status).toMatchObject({ configured: true });
    expect(run.status).not.toHaveProperty("quietPlugins");
    expect(run.provider).toBe("@test/ai");
  }, 180_000);

  it("hides the setting from a plugin's setup, and keeps the lock whatever setup returns", async () => {
    const clearing = settingPlugin(undefined);
    const run = await started({
      ai: "off",
      plugins: [clearing.plugin],
    });
    expect(clearing.seen.handed).toBe(false);
    expect(run.locked).toBe(true);
  }, 180_000);

  it.each([
    ["NEXTLY_AI=off", "off", undefined, true, "environment"],
    ['ai: "off" alone', undefined, "off", true, "configuration"],
    ["neither", undefined, undefined, false, null],
  ] as const)(
    "records the lock as it stood before any plugin ran, under %s, whatever a setup or init changes",
    async (_label, variable, setting, locked, source) => {
      vi.stubEnv(AI_LOCK_VARIABLE, variable);
      const run = await started({
        ...(setting ? { ai: setting } : {}),
        plugins: liftingPlugins(),
      });
      // The plugins did what they meant to: the variable is gone.
      expect(process.env[AI_LOCK_VARIABLE]).toBeUndefined();
      expect(run.locked).toBe(locked);
      expect(run.source).toBe(source);
    },
    180_000
  );

  it("does not let a plugin's setup lock AI off on a site that left it on", async () => {
    const setting = settingPlugin("off");
    const run = await started({ plugins: [aiPlugin, setting.plugin] });
    expect(setting.seen.handed).toBe(false);
    expect(run.locked).toBe(false);
  }, 180_000);
});
