/**
 * Where the package's provider requests go: through core's plugin transport,
 * the `ctx.fetch` the plugin is given at its start, to the hosts it declares
 * for the configured providers and no other. The global `fetch` is replaced
 * with one that fails, so a request sent any other way fails the case.
 */
import type { PluginContext, PluginDefinition } from "@nextlyhq/plugin-sdk";
import type { AIProvider, AIProviderRunRequest } from "nextly/ai-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { aiPlugin } from "./plugin";
import { directRunner } from "./provider";
import type { FetchFunction } from "./providers/catalog";
import { startContext } from "./test-support/start-context";

/** A chat completion answering `{"alt":"A red bicycle."}`, as OpenAI's API answers one. */
const ANSWER = JSON.stringify({
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1_764_720_000,
  model: "m1",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: '{"alt":"A red bicycle."}' },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
});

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

/** The plugin's answer to core's "ai" capability, as core resolves it. */
function providerOf(plugin: PluginDefinition): AIProvider {
  const factory = plugin.contributes?.services?.ai;
  if (factory === undefined) throw new Error("the plugin offers no ai service");
  // The factory reads nothing from the context it is given, so an empty one
  // stands in for the one core passes.
  return factory({} as PluginContext) as AIProvider;
}

/** A plugin context holding the transport, as core hands it over. */
function contextWith(fetch: FetchFunction | undefined): PluginContext {
  return startContext(fetch);
}

let globalFetch: ReturnType<typeof vi.fn<FetchFunction>>;

beforeEach(() => {
  globalFetch = vi.fn<FetchFunction>(() =>
    Promise.reject(new Error("a provider request used the global fetch"))
  );
  vi.stubGlobal("fetch", globalFetch);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const options = {
  providers: [
    {
      kind: "openai-compatible",
      id: "box",
      baseURL: "https://models.example.com/v1",
    },
  ],
  roles: { writer: { provider: "box", model: "m1" } },
};

describe("the package's provider requests", () => {
  it("go through the ctx.fetch the plugin is given at its start, never the global fetch", async () => {
    const transport = vi.fn<FetchFunction>(
      async () =>
        new Response(ANSWER, {
          status: 200,
          headers: { "content-type": "application/json" },
        })
    );
    const plugin = aiPlugin(options, directRunner);
    await plugin.init?.(contextWith(transport));

    const outcome = await providerOf(plugin).run(REQUEST);

    expect(outcome.output).toEqual({ alt: "A red bicycle." });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(String(transport.mock.calls[0]?.[0])).toBe(
      "https://models.example.com/v1/chat/completions"
    );
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("are refused before the plugin has started, rather than sent another way", async () => {
    const plugin = aiPlugin(options, directRunner);

    await expect(providerOf(plugin).run(REQUEST)).rejects.toMatchObject({
      logContext: { reason: "ai-transport-missing" },
    });
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("refuse a start that is given no transport", async () => {
    const plugin = aiPlugin(options, directRunner);
    await expect(plugin.init?.(contextWith(undefined))).rejects.toMatchObject({
      logContext: { reason: "ai-plugin-transport-missing" },
    });
  });
});

describe("the hosts the plugin declares", () => {
  it("are the configured providers' hosts, each once, with a port only where it isn't the usual one", () => {
    const plugin = aiPlugin({
      providers: [
        { kind: "openai" },
        { kind: "openai", id: "second", apiKeyEnv: "SECOND_KEY" },
        { kind: "anthropic" },
        { kind: "azure", resourceName: "acme" },
        { kind: "bedrock", region: "eu-west-1" },
        {
          kind: "openai",
          id: "proxy",
          baseURL: "https://ai.example.com:8443/v1",
        },
        {
          kind: "openai-compatible",
          id: "ollama",
          baseURL: "http://localhost:11434/v1",
        },
      ],
    });
    expect(plugin.capabilities?.net?.outbound).toEqual([
      "api.openai.com",
      "api.anthropic.com",
      "acme.openai.azure.com",
      "bedrock-runtime.eu-west-1.amazonaws.com",
      "ai.example.com:8443",
      "localhost:11434",
    ]);
  });
});
