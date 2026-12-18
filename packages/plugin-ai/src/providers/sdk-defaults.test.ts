/**
 * Each kind's usual address against the provider SDK's own: a provider the
 * owner gives no `baseURL` is called exactly where its SDK, built with no
 * address either, calls, and that host is the one the plugin declares for it.
 * The package keeps its own table of usual addresses only for what it
 * declares, so an SDK that moves its default shows up here rather than as a
 * request to a host the plugin never declared.
 *
 * And a kind's usual key, unset or empty, refuses the run before any request,
 * by the plugin's transport or the process's own `fetch`: an SDK left without
 * a key may look for one elsewhere, as the gateway's does over the network.
 */
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createAzure } from "@ai-sdk/azure";
import { createGateway } from "@ai-sdk/gateway";
import { createGoogle } from "@ai-sdk/google";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAI } from "@ai-sdk/openai";
import { generateText, type LanguageModel } from "ai";
import type { AIProviderRunRequest } from "nextly/ai-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveOptions, type AIProviderOptions } from "../options";
import { createAIProvider, directRunner } from "../provider";
import { createAIRuntime } from "../runtime";

import { providerHost, type FetchFunction } from "./catalog";

/**
 * A transport that keeps each request's address and answers each with a 400,
 * which no SDK retries, so a call ends at its first request.
 */
function addressesOnly(): { fetch: FetchFunction; urls: string[] } {
  const urls: string[] = [];
  const fetch: FetchFunction = input => {
    urls.push(new Request(input).url);
    return Promise.resolve(
      new Response(JSON.stringify({ error: { message: "recorded" } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })
    );
  };
  return { fetch, urls };
}

function runRequest(): AIProviderRunRequest {
  return {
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
}

/** The address the package's provider for `provider` sends a run to. */
async function packageAddress(provider: AIProviderOptions): Promise<string> {
  const options = resolveOptions({ providers: [provider] });
  const id = options.providers[0]?.id ?? "";
  const runtime = createAIRuntime(
    { ...options, roles: { writer: { provider: id, model: "m1" } } },
    directRunner
  );
  const { fetch, urls } = addressesOnly();
  runtime.useTransport(fetch);
  await createAIProvider(runtime)
    .run(runRequest())
    .catch(() => undefined);
  return urls[0] ?? "";
}

/** The address the SDK's own model, built with no address, sends a run to. */
async function sdkAddress(
  model: (fetch: FetchFunction) => LanguageModel
): Promise<string> {
  const { fetch, urls } = addressesOnly();
  await generateText({
    model: model(fetch),
    prompt: "{}",
    maxRetries: 0,
  }).catch(() => undefined);
  return urls[0] ?? "";
}

const KEYS = {
  OPENAI_API_KEY: "test-key",
  ANTHROPIC_API_KEY: "test-key",
  GOOGLE_GENERATIVE_AI_API_KEY: "test-key",
  MISTRAL_API_KEY: "test-key",
  AZURE_API_KEY: "test-key",
  AI_GATEWAY_API_KEY: "test-key",
  AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
  AWS_SECRET_ACCESS_KEY: "test-secret",
};

const KINDS: Array<
  [string, AIProviderOptions, (fetch: FetchFunction) => LanguageModel]
> = [
  ["openai", { kind: "openai" }, fetch => createOpenAI({ fetch })("m1")],
  [
    "anthropic",
    { kind: "anthropic" },
    fetch => createAnthropic({ fetch })("m1"),
  ],
  ["google", { kind: "google" }, fetch => createGoogle({ fetch })("m1")],
  ["mistral", { kind: "mistral" }, fetch => createMistral({ fetch })("m1")],
  [
    "azure",
    { kind: "azure", resourceName: "acme" },
    fetch => createAzure({ resourceName: "acme", fetch })("m1"),
  ],
  [
    "bedrock",
    { kind: "bedrock", region: "eu-west-1" },
    fetch => createAmazonBedrock({ region: "eu-west-1", fetch })("m1"),
  ],
  ["gateway", { kind: "gateway" }, fetch => createGateway({ fetch })("m1")],
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a kind's usual address", () => {
  it.each(KINDS)(
    "%s: is where its SDK calls with no address given, at the host the plugin declares",
    async (_kind, provider, model) => {
      for (const [name, value] of Object.entries(KEYS)) vi.stubEnv(name, value);

      const ours = await packageAddress(provider);
      const theirs = await sdkAddress(model);

      // The control: both sides reached a request, so the comparison is of
      // two addresses, not of two failures to build one.
      expect(theirs).toMatch(/^https:\/\//);
      expect(ours).toBe(theirs);
      const [resolved] = resolveOptions({ providers: [provider] }).providers;
      if (resolved === undefined) throw new Error("no provider resolved");
      expect(new URL(ours).host).toBe(providerHost(resolved));
    }
  );
});

describe("a kind's usual key, unset or empty", () => {
  it.each([
    ["openai", "OPENAI_API_KEY"],
    ["anthropic", "ANTHROPIC_API_KEY"],
    ["google", "GOOGLE_GENERATIVE_AI_API_KEY"],
    ["mistral", "MISTRAL_API_KEY"],
    ["gateway", "AI_GATEWAY_API_KEY"],
  ] as const)(
    "%s: refuses the run, naming %s, and nothing is sent by any fetch",
    async (kind, variable) => {
      for (const value of [undefined, ""]) {
        vi.stubEnv(variable, value);
        const globalFetch = vi.fn<FetchFunction>(() =>
          Promise.reject(new Error("the process's own fetch was called"))
        );
        vi.stubGlobal("fetch", globalFetch);
        const options = resolveOptions({ providers: [{ kind }] });
        const runtime = createAIRuntime(
          { ...options, roles: { writer: { provider: kind, model: "m1" } } },
          directRunner
        );
        const { fetch, urls } = addressesOnly();
        runtime.useTransport(fetch);

        await expect(
          createAIProvider(runtime).run(runRequest())
        ).rejects.toMatchObject({
          logContext: {
            reason: "ai-provider-key-missing",
            provider: kind,
            variable,
          },
        });
        expect(urls).toEqual([]);
        expect(globalFetch).not.toHaveBeenCalled();
      }
    }
  );

  it("azure: refuses the run with AZURE_API_KEY empty", async () => {
    vi.stubEnv("AZURE_API_KEY", "");
    const options = resolveOptions({
      providers: [{ kind: "azure", resourceName: "acme" }],
    });
    const runtime = createAIRuntime(
      { ...options, roles: { writer: { provider: "azure", model: "m1" } } },
      directRunner
    );
    const { fetch, urls } = addressesOnly();
    runtime.useTransport(fetch);

    await expect(
      createAIProvider(runtime).run(runRequest())
    ).rejects.toMatchObject({
      logContext: {
        reason: "ai-provider-key-missing",
        variable: "AZURE_API_KEY",
      },
    });
    expect(urls).toEqual([]);
  });
});
