import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { resolveOptions } from "./options";

/** The reason a refusal names, so each case checks it refused for its own reason. */
function reasonOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return NextlyError.is(error) ? error.logContext?.reason : error;
  }
  return undefined;
}

describe("ai(...)'s options", () => {
  it("gives each provider its kind as its id unless it names one", () => {
    const resolved = resolveOptions({
      providers: [{ kind: "openai" }, { kind: "openai", id: "second-openai" }],
      roles: { fast: { provider: "second-openai", model: "gpt-5-mini" } },
    });
    expect(resolved.providers.map(provider => provider.id)).toEqual([
      "openai",
      "second-openai",
    ]);
    expect(resolved.roles.fast).toEqual({
      provider: "second-openai",
      model: "gpt-5-mini",
    });
  });

  it.each([
    ["no providers", { providers: [] }],
    ["an unknown kind", { providers: [{ kind: "telepathy" }] }],
    // A key written into the config itself would sit in the repository: only
    // the name of the variable holding it is accepted.
    [
      "a key in the config",
      { providers: [{ kind: "openai", apiKey: "sk-123" }] },
    ],
    ["an Azure provider with no address", { providers: [{ kind: "azure" }] }],
    ["a Bedrock provider with no region", { providers: [{ kind: "bedrock" }] }],
    [
      "an OpenAI-compatible service with no address",
      { providers: [{ kind: "openai-compatible", id: "local" }] },
    ],
    [
      "an address that isn't http or https",
      {
        providers: [
          {
            kind: "openai-compatible",
            id: "local",
            baseURL: "ftp://models.example",
          },
        ],
      },
    ],
    [
      "an unknown role",
      {
        providers: [{ kind: "openai" }],
        roles: { poet: { provider: "openai", model: "m" } },
      },
    ],
  ])("refuses %s, saying the options are not valid", (_label, options) => {
    expect(reasonOf(() => resolveOptions(options))).toBe("ai-options-invalid");
  });

  it("refuses two providers with one id", () => {
    expect(
      reasonOf(() =>
        resolveOptions({ providers: [{ kind: "openai" }, { kind: "openai" }] })
      )
    ).toBe("ai-provider-id-taken");
  });

  it("refuses a role naming a provider that isn't configured", () => {
    expect(
      reasonOf(() =>
        resolveOptions({
          providers: [{ kind: "openai" }],
          roles: {
            writer: { provider: "anthropic", model: "claude-sonnet-5-5" },
          },
        })
      )
    ).toBe("ai-role-provider-unknown");
  });

  it("says what is wrong in the error's own message", () => {
    let message = "";
    try {
      resolveOptions({ providers: [{ kind: "azure" }] });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("resourceName or its baseURL");
  });
});
