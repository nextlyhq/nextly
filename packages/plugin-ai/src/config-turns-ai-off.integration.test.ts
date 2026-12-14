/**
 * The config's `ai: "off"` on a start of the package as an app starts: the
 * config written with `defineConfig` and started with `getNextly`. The site
 * starts, and the package stays quiet: its `init` never runs, no request goes
 * out, and AI's status says it is turned off.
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

/**
 * `plugin` with its `init` counted, still doing its own work. Only `init`: a
 * plugin that provides AI may have no `setup`, so wrapping one in would be
 * refused at the start for a reason of the wrapper's own.
 */
function counted(plugin: PluginDefinition) {
  const ran = { init: 0 };
  const watched: PluginDefinition = {
    ...plugin,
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

  it("starts the site with the package quiet: none of its code runs and nothing calls out", async () => {
    const server = await startStubModelServer({ alt: "unused" });
    // No address is allowed: any request sent outside core's transport is
    // recorded here and fails.
    const guard = installNetworkGuard([]);
    const options = {
      providers: [
        {
          kind: "openai-compatible" as const,
          id: "stub",
          baseURL: server.baseURL,
        },
      ],
      // With an embedding role: an embedding runs no task, so it is what
      // would reach the provider if anything did.
      roles: {
        fast: { provider: "stub", model: "small" },
        embedding: { provider: "stub", model: "embed" },
      },
    };
    const locked = counted(ai(options));
    const adapter = createSqliteAdapter({ url });
    await adapter.connect();
    const second = createSqliteAdapter({ url });
    await second.connect();
    try {
      const nextly = await getNextly({
        config: defineConfig({ ai: "off", plugins: [locked.plugin] }),
        adapter,
      });
      expect(await nextly.ai.status({ overrideAccess: true })).toMatchObject({
        configured: false,
        reason: "turned-off",
      });
      const refused = await nextly.ai
        .embed({ overrideAccess: true, texts: ["a red bicycle"] })
        .then(
          () => undefined,
          (error: unknown) => error
        );
      expect(
        NextlyError.is(refused) ? refused.logContext : undefined
      ).toMatchObject({ reason: "ai-turned-off" });
      expect(locked.ran).toEqual({ init: 0 });
      expect(server.requests).toEqual([]);
      expect(guard.requested).toEqual([]);
      await shutdownNextly();

      // The control: the same plugin, counted the same way, starts without
      // the setting, and its `init` runs. The shutdown above disconnected the
      // first adapter, so this start is given one of its own.
      const open = counted(ai(options));
      const started = await getNextly({
        config: defineConfig({ plugins: [open.plugin] }),
        adapter: second,
      });
      expect(open.ran).toEqual({ init: 1 });
      expect(await started.ai.status({ overrideAccess: true })).toMatchObject({
        configured: true,
      });
      // The same embedding reaches the provider, so the empty record above is
      // the setting's doing.
      await started.ai
        .embed({ overrideAccess: true, texts: ["a red bicycle"] })
        .catch(() => undefined);
      expect(server.requests.map(request => request.path)).toEqual([
        "/v1/embeddings",
      ]);
    } finally {
      guard.restore();
      await shutdownNextly();
      await adapter.disconnect();
      await second.disconnect();
      await server.close();
    }
  }, 180_000);
});
