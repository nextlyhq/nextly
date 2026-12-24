import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { isSetUp, resolveOptions } from "./options";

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
    ["an empty providers list", { providers: [] }],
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

  // A cloud provider's key goes with every request, so its address must be
  // https; only a self-hosted, OpenAI-compatible service may be plain http.
  it.each([
    "openai",
    "anthropic",
    "google",
    "mistral",
    "azure",
    "gateway",
    "bedrock",
  ])("refuses an http address for the %s kind", kind => {
    expect(
      reasonOf(() =>
        resolveOptions({
          providers: [{ kind, baseURL: "http://proxy.example/v1" }],
        })
      )
    ).toBe("ai-options-invalid");
  });

  // The plugin declares each provider's host for core's transport, which takes
  // host names only. An address carries no credentials or query of its own:
  // the key goes by its environment variable, and nothing else rides along.
  it.each([
    ["an IPv4 address", "https://203.0.113.7/v1"],
    ["the loopback IPv4 address", "http://127.0.0.1:1234/v1"],
    ["an IPv6 address", "https://[2001:db8::7]/v1"],
    ["a user name and password", "https://user:pass@models.example.com/v1"],
    ["a query string", "https://models.example.com/v1?key=abc"],
    ["a fragment", "https://models.example.com/v1#key"],
  ])("refuses %s for an OpenAI-compatible service", (_label, baseURL) => {
    expect(
      reasonOf(() =>
        resolveOptions({
          providers: [{ kind: "openai-compatible", id: "own", baseURL }],
        })
      )
    ).toBe("ai-options-invalid");
  });

  it.each([
    ["an IP address", "https://203.0.113.7/v1"],
    ["a user name and password", "https://user:pass@proxy.example/v1"],
    ["a query string", "https://proxy.example/v1?key=abc"],
  ])("refuses %s for a cloud kind, even over https", (_label, baseURL) => {
    expect(
      reasonOf(() =>
        resolveOptions({ providers: [{ kind: "openai", baseURL }] })
      )
    ).toBe("ai-options-invalid");
  });

  // Plain http to a host other than this machine is the transport's to allow
  // or refuse at each request, as the site's owner has set it, so the options
  // take it for a self-hosted service.
  it("takes plain http to a host on the owner's own network for a self-hosted service", () => {
    const resolved = resolveOptions({
      providers: [
        {
          kind: "openai-compatible",
          id: "lan",
          baseURL: "http://gpu-box.lan:11434/v1",
        },
      ],
    });
    expect(resolved.providers[0]?.baseURL).toBe("http://gpu-box.lan:11434/v1");
  });

  it.each([
    "NEXTLY_SECRET",
    "NEXTLY_SECRET_PREVIOUS",
    "DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "POSTGRES_URL",
    "POSTGRES_URL_NON_POOLING",
  ])("refuses an apiKeyEnv naming the site's own secret %s", variable => {
    expect(
      reasonOf(() =>
        resolveOptions({
          providers: [{ kind: "openai", apiKeyEnv: variable }],
        })
      )
    ).toBe("ai-options-invalid");
  });

  it.each([
    "cn-north-1",
    "us-iso-east-1",
    "us-isob-east-1",
    "eu-isoe-west-1",
    "us-isof-south-1",
    "eusc-de-east-1",
  ])(
    "refuses the Bedrock region %s, outside AWS's standard partition",
    region => {
      expect(
        reasonOf(() =>
          resolveOptions({ providers: [{ kind: "bedrock", region }] })
        )
      ).toBe("ai-options-invalid");
    }
  );

  it("takes a Bedrock region in AWS's standard partition", () => {
    // The control for the refusals above: the check names partitions, not
    // every region.
    expect(
      resolveOptions({ providers: [{ kind: "bedrock", region: "eu-west-1" }] })
        .providers[0]
    ).toMatchObject({ region: "eu-west-1" });
  });

  it("takes an https address for a cloud kind, and an http one for a self-hosted service", () => {
    const resolved = resolveOptions({
      providers: [
        { kind: "openai", baseURL: "https://proxy.example/v1" },
        {
          kind: "openai-compatible",
          id: "ollama",
          baseURL: "http://localhost:11434/v1",
        },
      ],
    });
    expect(resolved.providers.map(provider => provider.baseURL)).toEqual([
      "https://proxy.example/v1",
      "http://localhost:11434/v1",
    ]);
  });

  // How `nextly plugins add` writes the plugin, with no options, and the
  // same with an empty object: added, not set up, and nothing refused.
  it.each([
    ["no options at all", undefined],
    ["options with no providers", {}],
    ["options with keys saving turned off", { storedKeys: false }],
  ])("takes %s as the plugin added but not set up", (_label, options) => {
    const resolved = resolveOptions(options);
    expect(resolved.providers).toEqual([]);
    expect(resolved.roles).toEqual({});
    expect(isSetUp(resolved)).toBe(false);
    // The control: one provider named is set up.
    expect(isSetUp(resolveOptions({ providers: [{ kind: "openai" }] }))).toBe(
      true
    );
  });

  it("refuses a role while no provider is named, since it names one that isn't configured", () => {
    expect(
      reasonOf(() =>
        resolveOptions({
          roles: { fast: { provider: "openai", model: "gpt-5-mini" } },
        })
      )
    ).toBe("ai-role-provider-unknown");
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

// `ai({ provider: "openai" })` is what `nextly plugins add @nextlyhq/plugin-ai
// --option provider=openai` writes: an install option is one plain value, so
// the shorthand is the one spelling of a provider an install can write.
describe("ai({ provider })", () => {
  it.each(["openai", "anthropic", "google", "mistral", "gateway"])(
    "reads %s as one provider of that kind, the same as providers: [{ kind }]",
    kind => {
      const short = resolveOptions({ provider: kind });
      expect(short).toEqual(resolveOptions({ providers: [{ kind }] }));
      expect(isSetUp(short)).toBe(true);
    }
  );

  it("names the provider a role in the config can use", () => {
    const resolved = resolveOptions({
      provider: "openai",
      roles: { fast: { provider: "openai", model: "gpt-5-mini" } },
    });
    expect(resolved.roles.fast).toEqual({
      provider: "openai",
      model: "gpt-5-mini",
    });
  });

  // Azure, Bedrock and an OpenAI-compatible service each need an address or
  // a name besides the kind, which one plain value cannot carry.
  it.each([
    ["Azure", "azure"],
    ["Bedrock", "bedrock"],
    ["an OpenAI-compatible service", "openai-compatible"],
    ["an unknown kind", "telepathy"],
    ["an empty value", ""],
  ])("refuses %s, which the shorthand cannot say in full", (_label, kind) => {
    expect(reasonOf(() => resolveOptions({ provider: kind }))).toBe(
      "ai-options-invalid"
    );
  });

  it("points a kind that needs more than its name at providers", () => {
    let message = "";
    try {
      resolveOptions({ provider: "azure" });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain('providers: [{ kind: "azure"');
  });

  it("refuses provider and providers together, since the two would say which providers twice", () => {
    expect(
      reasonOf(() =>
        resolveOptions({
          provider: "openai",
          providers: [{ kind: "anthropic" }],
        })
      )
    ).toBe("ai-provider-and-providers");
  });
});
