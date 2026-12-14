/**
 * A provider whose address core's plugin transport won't send to refuses the
 * plugin's start, naming the provider, its address and why, rather than
 * failing a first run later. Driven through the plugin's own `init`, with the
 * transport core would hand it, so the refusal is the start's.
 */
import type { PluginContext, PluginDefinition } from "@nextlyhq/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { aiPlugin } from "../plugin";

import type { FetchFunction } from "./catalog";

/** A plugin context holding only a transport, as core hands it over. */
function started(plugin: PluginDefinition): Promise<void> | undefined {
  const fetch: FetchFunction = () =>
    Promise.reject(new Error("no request is sent at a start"));
  return plugin.init?.({ fetch } as unknown as PluginContext);
}

/** The plugin with one OpenAI-compatible provider at `baseURL`. */
function withProviderAt(baseURL: string): PluginDefinition {
  return aiPlugin({
    providers: [{ kind: "openai-compatible", id: "own-model", baseURL }],
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a provider's address at the plugin's start", () => {
  it("refuses localhost outside development and tests, naming the provider, the address and why", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const plugin = withProviderAt("https://localhost:11434/v1");

    const refusal = await Promise.resolve(started(plugin)).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(refusal).toMatchObject({
      logContext: {
        reason: "ai-provider-unreachable",
        provider: "own-model",
        address: "https://localhost:11434",
      },
    });
    expect((refusal as Error).message).toContain('"own-model"');
    expect((refusal as Error).message).toContain("https://localhost:11434");
    expect((refusal as Error).message).toContain(
      "only while the site runs in development or a test"
    );
  });

  it.each(["development", "test"])(
    "lets localhost through while NODE_ENV is %s",
    async mode => {
      vi.stubEnv("NODE_ENV", mode);
      const plugin = withProviderAt("http://localhost:11434/v1");

      await expect(started(plugin)).resolves.toBeUndefined();
    }
  );

  it.each([
    "https://models.local/v1",
    "https://ollama.home.arpa/v1",
    "https://ai.internal/v1",
    "https://gpu-box.lan/v1",
  ])(
    "refuses %s, a name on the owner's own network, even in development",
    async baseURL => {
      vi.stubEnv("NODE_ENV", "development");
      const plugin = withProviderAt(baseURL);

      await expect(started(plugin)).rejects.toMatchObject({
        logContext: {
          reason: "ai-provider-unreachable",
          provider: "own-model",
        },
      });
    }
  );

  it("lets a public host through in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const plugin = withProviderAt("https://models.example.com/v1");

    await expect(started(plugin)).resolves.toBeUndefined();
  });
});
