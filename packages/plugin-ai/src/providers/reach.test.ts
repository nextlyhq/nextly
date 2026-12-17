/**
 * Which addresses a provider request may reach is core's plugin transport's to
 * decide, at each request: the plugin doesn't refuse a local or private
 * address at its start, since the site owner may allow one there. When the
 * transport refuses a request, the run fails naming the provider and its
 * address, the transport's own reason kept for the log.
 */
import {
  NextlyError,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import type { AIProvider, AIProviderRunRequest } from "nextly/ai-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { aiPlugin } from "../plugin";
import { directRunner } from "../provider";
import { startContext } from "../test-support/start-context";

import type { FetchFunction } from "./catalog";

/** The plugin's start, given the transport, as core hands it over. */
async function started(
  plugin: PluginDefinition,
  fetch: FetchFunction = () =>
    Promise.reject(new Error("no request is sent at a start"))
): Promise<void> {
  await plugin.init?.(startContext(fetch));
}

/** The plugin with one OpenAI-compatible provider at `baseURL`, serving the writer role. */
function withProviderAt(baseURL: string): PluginDefinition {
  return aiPlugin(
    {
      providers: [{ kind: "openai-compatible", id: "own-model", baseURL }],
      roles: { writer: { provider: "own-model", model: "m1" } },
    },
    directRunner
  );
}

/** The plugin's answer to core's "ai" capability, as core resolves it. */
function providerOf(plugin: PluginDefinition): AIProvider {
  const factory = plugin.contributes?.services?.ai;
  if (factory === undefined) throw new Error("the plugin offers no ai service");
  // The factory reads nothing from the context it is given.
  return factory({} as PluginContext) as AIProvider;
}

const REQUEST: AIProviderRunRequest = {
  task: {
    owner: "@test/media",
    name: "alt-text",
    role: "writer",
    writesToTarget: false,
  },
  input: { image: "red-bicycle.jpg" },
  target: null,
  personId: null,
  agent: null,
  startedBy: "api",
  jobId: null,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a provider's address at the plugin's start", () => {
  it.each([
    ["production", "http://localhost:11434/v1"],
    ["production", "https://models.local/v1"],
    ["development", "https://gpu-box.lan/v1"],
  ])("is left to core's transport: in %s, %s starts", async (mode, baseURL) => {
    vi.stubEnv("NODE_ENV", mode);
    await expect(started(withProviderAt(baseURL))).resolves.toBeUndefined();
  });
});

describe("a request core's transport refuses", () => {
  it("fails the run naming the provider and its address, keeping the transport's reason", async () => {
    const plugin = withProviderAt("https://models.local/v1");
    // As core's `ctx.fetch` refuses an address inside the network.
    await started(plugin, () =>
      Promise.reject(
        NextlyError.forbidden({
          logContext: { reason: "outbound-private", host: "models.local" },
        })
      )
    );

    const refusal = await providerOf(plugin)
      .run(REQUEST)
      .then(
        () => undefined,
        (error: unknown) => error
      );

    expect(NextlyError.is(refusal)).toBe(true);
    expect(refusal).toMatchObject({
      logContext: {
        reason: "ai-provider-unreachable",
        provider: "own-model",
        address: "https://models.local",
        refusedBecause: "outbound-private",
      },
    });
    expect((refusal as NextlyError).logMessage).toContain('"own-model"');
    expect((refusal as NextlyError).logMessage).toContain(
      "https://models.local"
    );
  });

  it("leaves any other failure of the transport as the provider's own", async () => {
    // The control: an error that isn't a transport refusal isn't renamed one.
    const plugin = withProviderAt("https://models.example.com/v1");
    await started(plugin, () =>
      Promise.reject(NextlyError.internal({ logContext: { reason: "boom" } }))
    );

    const failure = await providerOf(plugin)
      .run(REQUEST)
      .then(
        () => undefined,
        (error: unknown) => error
      );

    expect(failure).toMatchObject({ logContext: { reason: "boom" } });
  });
});
