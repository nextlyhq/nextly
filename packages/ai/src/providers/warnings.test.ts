import { describe, expect, it } from "vitest";

import { resolveOptions, type AIProviderOptions } from "../options";

import { providerWarnings } from "./warnings";

/** The warnings for one provider, resolved as `ai(...)` resolves it. */
function warningsFor(provider: AIProviderOptions): string[] {
  const [resolved] = resolveOptions({ providers: [provider] }).providers;
  if (resolved === undefined) throw new Error("no provider resolved");
  return providerWarnings(resolved);
}

describe("a provider's warnings", () => {
  it.each([
    ["OpenAI", { kind: "openai" }, []],
    ["Anthropic", { kind: "anthropic" }, []],
    ["Azure OpenAI", { kind: "azure", resourceName: "acme" }, []],
    ["Amazon Bedrock", { kind: "bedrock", region: "us-east-1" }, []],
    ["Google", { kind: "google" }, ["free-tier-may-train"]],
    ["Mistral", { kind: "mistral" }, ["free-tier-may-train"]],
    [
      "Vercel AI Gateway",
      { kind: "gateway" },
      ["gateway-falls-back-to-vercel-keys"],
    ],
    [
      "Ollama on this machine",
      {
        kind: "openai-compatible",
        id: "ollama",
        baseURL: "http://localhost:11434/v1",
      },
      ["local-model-best-effort"],
    ],
    [
      "LM Studio on the loopback address",
      {
        kind: "openai-compatible",
        id: "lm-studio",
        baseURL: "http://127.0.0.1:1234/v1",
      },
      ["local-model-best-effort"],
    ],
    [
      "a model on the local network over http",
      {
        kind: "openai-compatible",
        id: "box",
        baseURL: "http://192.168.1.20:11434/v1",
      },
      ["local-model-best-effort", "unencrypted-address"],
    ],
    [
      "OpenRouter over https",
      {
        kind: "openai-compatible",
        id: "openrouter",
        baseURL: "https://openrouter.ai/api/v1",
      },
      [],
    ],
    [
      "a remote service over plain http",
      {
        kind: "openai-compatible",
        id: "remote",
        baseURL: "http://models.example.com/v1",
      },
      ["unencrypted-address"],
    ],
    [
      "OpenAI moved to a plain-http address",
      { kind: "openai", baseURL: "http://proxy.example.com/v1" },
      ["unencrypted-address"],
    ],
  ] satisfies Array<[string, AIProviderOptions, string[]]>)(
    "%s: %j",
    (_label, provider, expected) => {
      expect(warningsFor(provider)).toEqual(expected);
    }
  );
});
