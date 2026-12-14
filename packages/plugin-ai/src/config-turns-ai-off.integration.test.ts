/**
 * The config's `ai: "off"` on a start of the package as an app starts: the
 * config written with `defineConfig` and started with `getNextly`. The start
 * stops with the refusal naming the package and the setting, before the
 * package's `setup` or `init` runs and before any request goes out.
 *
 * SQLite only: the setting is read from the config, never from the database,
 * so another dialect adds nothing. The environment's switch is covered on every
 * dialect by `plugin-start.integration.test.ts`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import {
  NextlyError,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import { getNextly, shutdownNextly } from "nextly";
import { defineConfig } from "nextly/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ai } from "./index";
import {
  installNetworkGuard,
  startStubModelServer,
} from "./test-support/stub-model-server";

/** `plugin` with its `setup` and `init` counted, each still doing its own work. */
function counted(plugin: PluginDefinition) {
  const ran = { setup: 0, init: 0 };
  const watched: PluginDefinition = {
    ...plugin,
    setup: config => {
      ran.setup += 1;
      return plugin.setup ? plugin.setup(config) : config;
    },
    init: async (ctx: PluginContext) => {
      ran.init += 1;
      await plugin.init?.(ctx);
    },
  };
  return { ran, plugin: watched };
}

describe('the config\'s ai: "off" on a start with @nextlyhq/plugin-ai (sqlite)', () => {
  let dir: string;
  let url: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nextly-ai-config-off-"));
    url = `file:${join(dir, "site.db")}`;
    // The start validates the environment, which names the database here as
    // a deployment's does, and holds no switch of its own: only the config
    // turns AI off.
    vi.stubEnv("DB_DIALECT", "sqlite");
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv(
      "NEXTLY_SECRET",
      process.env.NEXTLY_SECRET ??
        "test-secret-must-be-at-least-32-characters-long!!"
    );
    vi.stubEnv("NEXTLY_AI", undefined);
  });

  afterEach(async () => {
    await shutdownNextly();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("stops the start, naming the package and the setting, before any of its code runs or calls out", async () => {
    const server = await startStubModelServer({ alt: "unused" });
    // No address is allowed: any request the package makes is recorded and fails.
    const guard = installNetworkGuard([]);
    const locked = counted(
      ai({
        providers: [
          { kind: "openai-compatible", id: "stub", baseURL: server.baseURL },
        ],
        roles: { fast: { provider: "stub", model: "small" } },
      })
    );
    const adapter = createSqliteAdapter({ url });
    await adapter.connect();
    try {
      const refused = await getNextly({
        config: defineConfig({ ai: "off", plugins: [locked.plugin] }),
        adapter,
      }).then(
        () => undefined,
        (error: unknown) => error
      );
      expect(NextlyError.is(refused)).toBe(true);
      expect(
        NextlyError.is(refused) ? refused.logContext : undefined
      ).toMatchObject({
        reason: "ai-plugin-while-ai-off",
        plugins: ["@nextlyhq/plugin-ai"],
        switch: 'ai: "off" in the Nextly config',
      });
      expect(locked.ran).toEqual({ setup: 0, init: 0 });
      expect(server.requests).toEqual([]);
      expect(guard.requested).toEqual([]);
    } finally {
      guard.restore();
      await adapter.disconnect();
      await server.close();
    }
  }, 180_000);
});
