import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { aiTurnedOff, forgetAILock } from "../domains/ai/ai-switch";
import { NextlyError } from "../errors/nextly-error";

import {
  aiProviderPermissions,
  capabilityProvider,
  forgetCapabilityProviders,
  permissionKey,
  recordCapabilityProviders,
  resolveProvides,
  validateCapabilities,
  validateRequires,
} from "./capabilities";
import type { PluginDefinition } from "./plugin-context";

function plugin(over: Partial<PluginDefinition>): PluginDefinition {
  return {
    name: "@test/p",
    version: "1.0.0",
    nextly: ">=0.0.1",
    ...over,
  } as PluginDefinition;
}

/** The refusal reason, which is what the boot failure is judged on. */
function reasonOf(fn: () => void): string | undefined {
  try {
    fn();
  } catch (err) {
    if (NextlyError.is(err)) {
      return (err.logContext as { reason?: string } | undefined)?.reason;
    }
    throw err;
  }
  return undefined;
}

describe("validateCapabilities", () => {
  it("refuses an unknown capability key and names the plugin", () => {
    const err = (() => {
      try {
        validateCapabilities([plugin({ capabilities: { fs: {} } as never })]);
      } catch (e) {
        return e as NextlyError;
      }
      return undefined;
    })();
    expect(err && NextlyError.is(err)).toBe(true);
    expect((err?.logContext as { reason?: string }).reason).toBe(
      "unknown-capability"
    );
    expect((err?.logContext as { plugin?: string }).plugin).toBe("@test/p");
  });

  it.each([
    ["http://x", "a URL rather than a host"],
    ["*", "a bare wildcard"],
    ["a*.b", "a wildcard that is not a whole label"],
    ["10.0.0.1", "an IP literal"],
    ["", "empty"],
  ])("refuses the outbound host %s (%s)", host => {
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({ capabilities: { net: { outbound: [host] } } }),
        ])
      )
    ).toBe("invalid-outbound-host");
  });

  it.each([["example.com"], ["*.example.com"], ["sub.example.co.uk"]])(
    "accepts the outbound host %s",
    host => {
      expect(() =>
        validateCapabilities([
          plugin({ capabilities: { net: { outbound: [host] } } }),
        ])
      ).not.toThrow();
    }
  );

  it.each<[unknown, string]>([
    [301, "past the 300-second ceiling"],
    [0, "zero"],
    [-5, "negative"],
    [1.5, "not a whole number"],
    [Number.NaN, "not a number at all"],
    [Number.POSITIVE_INFINITY, "infinite"],
    [-0, "negative zero"],
    [null, "null"],
    ["60", "a string"],
  ])("refuses the outbound time limit %s (%s)", timeoutSeconds => {
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            capabilities: {
              net: { outbound: ["api.example.com"], timeoutSeconds },
            },
          } as never),
        ])
      )
    ).toBe("invalid-outbound-timeout");
  });

  it.each<[string, unknown, string]>([
    ["a bigint", 120n, "as a bigint"],
    ["a boxed number", new Number(120), "as an object"],
    ["an array", [120], "as an array"],
    [
      "an object whose toString throws",
      {
        toString() {
          throw new Error("not readable");
        },
      },
      "as an object",
    ],
    ["a string with a separator in it", "60; 1", "as a string"],
  ])(
    "refuses %s by naming its kind, never reading it as a number",
    (_, timeoutSeconds, named) => {
      let error: unknown;
      try {
        validateCapabilities([
          plugin({
            capabilities: {
              net: { outbound: ["api.example.com"], timeoutSeconds },
            },
          } as never),
        ]);
      } catch (caught) {
        error = caught;
      }
      expect(NextlyError.is(error)).toBe(true);
      const refusal = error as NextlyError;
      expect((refusal.logContext as { reason?: string }).reason).toBe(
        "invalid-outbound-timeout"
      );
      // One "; ", which the CLI reads as the line between what and why.
      expect(refusal.logMessage).toBe(
        `Plugin "@test/p" declares capabilities.net.timeoutSeconds ${named}; it must be a whole number of seconds from 1 to 300.`
      );
    }
  );

  it.each([[1], [120], [300]])(
    "accepts the outbound time limit %s",
    timeoutSeconds => {
      expect(() =>
        validateCapabilities([
          plugin({
            capabilities: {
              net: { outbound: ["api.example.com"], timeoutSeconds },
            },
          }),
        ])
      ).not.toThrow();
    }
  );

  it("refuses an outbound time limit declared without outbound hosts", () => {
    // A limit only `ctx.fetch` reads, on a plugin given no `ctx.fetch`, would
    // read as a reach the plugin does not have.
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({ capabilities: { net: { timeoutSeconds: 120 } } } as never),
        ])
      )
    ).toBe("invalid-outbound-timeout");
  });

  it("refuses a nested secret path whose LAST segment does not exist", () => {
    // Checking only the head accepted this: `providers` exists, so the typo
    // passed and `mapSecrets` then matched nothing — the real `clientSecret`
    // stored in plain text and returned unredacted, which is the exact
    // failure this validation exists to prevent.
    const settings = z.object({
      providers: z.object({ google: z.object({ clientSecret: z.string() }) }),
    });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: ["providers.google.clientSecrett"] },
          } as never),
        ])
      )
    ).toBe("unknown-secret-path");
  });

  it("accepts the same path spelled correctly", () => {
    // The control. A check that refused every nested path would satisfy the
    // test above while making the feature unusable.
    const settings = z.object({
      providers: z.object({ google: z.object({ clientSecret: z.string() }) }),
    });
    expect(() =>
      validateCapabilities([
        plugin({
          contributes: { settings },
          capabilities: { secrets: ["providers.google.clientSecret"] },
        } as never),
      ])
    ).not.toThrow();
  });

  it("refuses a typoed suffix reached through an ARRAY of objects", () => {
    // An array exposes an element schema rather than a record value schema,
    // and treating "no value schema" as "accept" waved the typo through —
    // `mapSecrets` then never matched the real field, so every element's
    // credential was stored in plain text and returned unredacted.
    const settings = z.object({
      providers: z.array(
        z.object({ clientSecret: z.string(), name: z.string() })
      ),
    });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: ["providers.*.clientSecrett"] },
          } as never),
        ])
      )
    ).toBe("unknown-secret-path");
  });

  it("accepts a correctly spelled secret path through an array's elements", () => {
    // The control for the case above: the wildcard descends into the ELEMENT
    // schema, so the real field is found and the path is legitimate.
    const settings = z.object({
      providers: z.array(
        z.object({ clientSecret: z.string(), name: z.string() })
      ),
    });
    expect(() =>
      validateCapabilities([
        plugin({
          contributes: { settings },
          capabilities: { secrets: ["providers.*.clientSecret"] },
        } as never),
      ])
    ).not.toThrow();
  });

  it("refuses a NAMED member of an array, whose elements have no names", () => {
    const settings = z.object({
      providers: z.array(z.object({ clientSecret: z.string() })),
    });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: ["providers.google.clientSecret"] },
          } as never),
        ])
      )
    ).toBe("unknown-secret-path");
  });

  it("refuses a path that descends past a scalar into a typo", () => {
    // `clientSecret.typo` over a plain string: the string is neither an
    // object nor a record, and accepting whatever cannot be enumerated let
    // this typo pass too — nothing inside a string can match the secret map.
    const settings = z.object({ clientSecret: z.string() });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: ["clientSecret.typo"] },
          } as never),
        ])
      )
    ).toBe("unknown-secret-path");
  });

  it("refuses a path descending past a scalar behind an optional", () => {
    // The wrapper is unwrapped before the leaf is judged, so an optional
    // credential is protected exactly where a required one is.
    const settings = z.object({ clientSecret: z.string().optional() });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: ["clientSecret.oops"] },
          } as never),
        ])
      )
    ).toBe("unknown-secret-path");
  });

  it("accepts a path below a union when ONE alternative holds it", () => {
    // The union's alternatives are enumerable schemas, so the path is checked
    // against each — a union value takes exactly one of them, and a path any
    // option can hold is a path the value may carry.
    const settings = z.object({
      config: z.union([
        z.object({ apiKey: z.string() }),
        z.object({ token: z.string() }),
      ]),
    });
    expect(() =>
      validateCapabilities([
        plugin({
          contributes: { settings },
          capabilities: { secrets: ["config.apiKey"] },
        } as never),
      ])
    ).not.toThrow();
  });

  it("refuses a typoed suffix below a union", () => {
    // Treating unions as opaque let this pass while every variant spelled the
    // real field — `mapSecrets` matched nothing, so the credential was stored
    // in plain text and returned unredacted.
    const settings = z.object({
      config: z.union([
        z.object({ apiKey: z.string() }),
        z.object({ token: z.string() }),
      ]),
    });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: ["config.apiKeyy"] },
          } as never),
        ])
      )
    ).toBe("unknown-secret-path");
  });

  it("accepts a path below a DISCRIMINATED union's variant", () => {
    // Discriminated unions carry the same alternatives array; a path any
    // variant can hold is a path the value may take.
    const settings = z.object({
      credentials: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("api"), apiKey: z.string() }),
        z.object({ kind: z.literal("oauth"), token: z.string() }),
      ]),
    });
    expect(() =>
      validateCapabilities([
        plugin({
          contributes: { settings },
          capabilities: { secrets: ["credentials.apiKey"] },
        } as never),
      ])
    ).not.toThrow();
  });

  it("accepts a path below a record, whose keys cannot be enumerated", () => {
    // Traversal has to stop where the schema stops being enumerable, or every
    // legitimate per-tenant secret would be refused.
    const settings = z.object({
      tenants: z.record(z.string(), z.object({ apiKey: z.string() })),
    });
    expect(() =>
      validateCapabilities([
        plugin({
          contributes: { settings },
          capabilities: { secrets: ["tenants.acme.apiKey"] },
        } as never),
      ])
    ).not.toThrow();
  });

  it("accepts a wildcard segment and everything under it", () => {
    const settings = z.object({
      providers: z.object({ google: z.object({ clientSecret: z.string() }) }),
    });
    expect(() =>
      validateCapabilities([
        plugin({
          contributes: { settings },
          capabilities: { secrets: ["providers.*.clientSecret"] },
        } as never),
      ])
    ).not.toThrow();
  });

  it("checks the segments after a wildcard over an OBJECT", () => {
    // A `*` over an object matches whichever keys it HAS — but the suffix
    // still has to exist under one of them. Accepting at the wildcard was the
    // record case's defect wearing the other shape, and the consequence is the
    // same: `mapSecrets` matches nothing, so the credential is stored in plain
    // text and returned unredacted.
    const settings = z.object({
      providers: z.object({ google: z.object({ clientSecret: z.string() }) }),
    });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: ["providers.*.clientSecrett"] },
          } as never),
        ])
      )
    ).toBe("unknown-secret-path");
  });

  it("accepts a wildcard suffix that exists under ONE of the keys", () => {
    // The control, and the reason the rule is "some" rather than "every": a
    // wildcard names any key, so a suffix present under one of them is a
    // declaration that matches something real.
    const settings = z.object({
      providers: z.object({
        google: z.object({ clientSecret: z.string() }),
        anonymous: z.object({ enabled: z.boolean() }),
      }),
    });
    expect(() =>
      validateCapabilities([
        plugin({
          contributes: { settings },
          capabilities: { secrets: ["providers.*.clientSecret"] },
        } as never),
      ])
    ).not.toThrow();
  });

  it("checks the segments AFTER a wildcard over a record", () => {
    // A record accepts any KEY, which says nothing about what is beneath it.
    // Stopping at the `*` accepted this typo exactly as stopping at the head
    // accepted `providers.google.clientSecrett` — and a secret path matching
    // nothing is not inert: `mapSecrets` never finds the real credential, so
    // it is stored in plain text and returned unredacted.
    const settings = z.object({
      providers: z.record(z.string(), z.object({ clientSecret: z.string() })),
    });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: ["providers.*.clientSecrett"] },
          } as never),
        ])
      )
    ).toBe("unknown-secret-path");
  });

  it("accepts the correct suffix through that same record", () => {
    // The control. Refusing everything below a record would satisfy the test
    // above while rejecting the per-tenant declarations this feature is for.
    const settings = z.object({
      providers: z.record(z.string(), z.object({ clientSecret: z.string() })),
    });
    expect(() =>
      validateCapabilities([
        plugin({
          contributes: { settings },
          capabilities: { secrets: ["providers.*.clientSecret"] },
        } as never),
      ])
    ).not.toThrow();
  });

  it("resolves through an optional object rather than stopping at it", () => {
    // `.optional()` wraps the object, so the shape is one level in. Reading
    // only the outer node would find no shape and accept anything below it.
    const settings = z.object({
      smtp: z.object({ password: z.string() }).optional(),
    });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: ["smtp.passwrod"] },
          } as never),
        ])
      )
    ).toBe("unknown-secret-path");
  });

  it("refuses a duplicated secret path", () => {
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            capabilities: { secrets: ["a.b", "a.b"] },
            contributes: {
              settings: z.object({ a: z.object({ b: z.string() }) }),
            },
          }),
        ])
      )
    ).toBe("invalid-secret-path");
  });

  it.each([[0], [1.5], [-1]])("refuses schemaVersion %s", version => {
    expect(
      reasonOf(() => validateCapabilities([plugin({ schemaVersion: version })]))
    ).toBe("invalid-schema-version");
  });

  it("accepts a positive integer schemaVersion", () => {
    expect(() =>
      validateCapabilities([plugin({ schemaVersion: 3 })])
    ).not.toThrow();
  });

  it("ignores a disabled plugin's manifest entirely", () => {
    expect(() =>
      validateCapabilities([
        plugin({
          enabled: false,
          capabilities: { net: { outbound: ["not a host"] } },
        }),
      ])
    ).not.toThrow();
  });
});

describe("validateRequires", () => {
  const provider = plugin({
    name: "@test/provider",
    version: "1.2.0",
    provides: ["auth-provider"],
  });

  it("refuses a requirement nothing provides", () => {
    expect(
      reasonOf(() =>
        validateRequires([plugin({ requires: { "auth-provider": ">=1.0.0" } })])
      )
    ).toBe("missing-capability");
  });

  it("is satisfied by a provider inside the range", () => {
    expect(() =>
      validateRequires([
        provider,
        plugin({ requires: { "auth-provider": ">=1.0.0" } }),
      ])
    ).not.toThrow();
  });

  it("refuses a provider outside the range, naming both plugins", () => {
    const err = (() => {
      try {
        validateRequires([
          plugin({
            name: "@test/old",
            version: "0.9.0",
            provides: ["auth-provider"],
          }),
          plugin({ requires: { "auth-provider": ">=1.0.0" } }),
        ]);
      } catch (e) {
        return e as NextlyError;
      }
      return undefined;
    })();
    const ctx = err?.logContext as {
      reason?: string;
      plugin?: string;
      provider?: string;
    };
    expect(ctx.reason).toBe("capability-version-incompatible");
    expect(ctx.plugin).toBe("@test/p");
    expect(ctx.provider).toBe("@test/old");
  });

  it("does not let a disabled plugin satisfy a requirement", () => {
    // A disabled plugin contributes nothing, so treating it as a provider
    // would let boot succeed and the capability be missing at runtime.
    expect(
      reasonOf(() =>
        validateRequires([
          { ...provider, enabled: false },
          plugin({ requires: { "auth-provider": ">=1.0.0" } }),
        ])
      )
    ).toBe("missing-capability");
  });

  it("does not require anything from a disabled plugin", () => {
    expect(() =>
      validateRequires([
        plugin({ enabled: false, requires: { "auth-provider": ">=1.0.0" } }),
      ])
    ).not.toThrow();
  });
});

describe("resolveProvides", () => {
  it("maps each capability to the plugin and version providing it", () => {
    const map = resolveProvides([
      plugin({ name: "@test/a", version: "2.0.0", provides: ["x", "y"] }),
    ]);
    expect(map.get("x")).toEqual({ plugin: "@test/a", version: "2.0.0" });
    expect(map.get("y")?.version).toBe("2.0.0");
    expect(map.has("z")).toBe(false);
  });
});

describe("a capability has ONE provider", () => {
  const providing = (name: string, capability: string) =>
    ({
      name,
      version: "1.0.0",
      nextly: ">=0.0.1",
      provides: [capability],
    }) as unknown as PluginDefinition;

  it("REFUSES two plugins providing the same capability, naming both", () => {
    // Overwriting made the winner depend on config array order, so a
    // consumer's version requirement passed or failed for a reason no
    // manifest records.
    let caught: unknown;
    try {
      validateRequires([
        providing("@acme/a", "webhook-signing"),
        providing("@acme/b", "webhook-signing"),
      ]);
    } catch (err) {
      caught = err;
    }
    const context = (caught as NextlyError | undefined)?.logContext as
      | { reason?: string; providers?: string[] }
      | undefined;
    expect(context?.reason).toBe("capability-provided-twice");
    expect(context?.providers).toEqual(["@acme/a", "@acme/b"]);
  });

  it("allows two plugins providing DIFFERENT capabilities", () => {
    // The control: refusing any two providers at all would satisfy the test
    // above while making a second plugin impossible to install.
    expect(() =>
      validateRequires([
        providing("@acme/a", "webhook-signing"),
        providing("@acme/b", "image-resizing"),
      ])
    ).not.toThrow();
  });

  it("ignores a DISABLED plugin's provides", () => {
    // A plugin that is off provides nothing, so it cannot collide.
    expect(() =>
      validateRequires([
        providing("@acme/a", "webhook-signing"),
        {
          ...providing("@acme/b", "webhook-signing"),
          enabled: false,
        } as unknown as PluginDefinition,
      ])
    ).not.toThrow();
  });
});

describe("localhost is declarable for development", () => {
  const outbound = (host: string) =>
    ({
      name: "@acme/p",
      version: "1.0.0",
      nextly: ">=0.0.1",
      capabilities: { net: { outbound: [host] } },
    }) as unknown as PluginDefinition;

  it("accepts the bare name, which has no dot", () => {
    // The documented development-only loopback exception was unreachable
    // through a real manifest: the hostname pattern requires a dot, so a
    // plugin could not declare the host its own tests need.
    expect(() => validateCapabilities([outbound("localhost")])).not.toThrow();
  });

  it("still refuses an address literal", () => {
    // The control, and the reason the exception is a NAME rather than a
    // loosened pattern: `ctx.fetch` vets the resolved address, and a literal
    // declared here would bypass the name it is supposed to check.
    expect(() => validateCapabilities([outbound("127.0.0.1")])).toThrow();
  });
});

describe("settings identifiers against the storage columns", () => {
  it("refuses a settings key longer than the storage holds", () => {
    // The owner and key columns are bounded on MySQL (191), so a longer key
    // booted normally on every dialect and failed its first write under
    // MySQL's strict mode. The bound is read from the table itself, and the
    // narrowest dialect decides what a portable manifest may declare.
    const settings = z.object({ [`${"k".repeat(191)}x`]: z.string() });
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            contributes: { settings },
            capabilities: { secrets: [] },
          } as never),
        ])
      )
    ).toBe("settings-key-too-long");
  });

  it("accepts a key of exactly the storage width", () => {
    // The control: a plugin using the full column is legitimate.
    const settings = z.object({ [`${"k".repeat(191)}`]: z.string() });
    expect(() =>
      validateCapabilities([plugin({ contributes: { settings } } as never)])
    ).not.toThrow();
  });

  it("refuses a settings-storing plugin whose NAME exceeds the owner column", () => {
    const longName = `@scope/${"p".repeat(200)}`;
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            name: longName,
            contributes: { settings: z.object({ ok: z.string() }) },
          } as never),
        ])
      )
    ).toBe("plugin-name-too-long-for-settings");
  });
});

/**
 * The manifest's SHAPE is checked before anything reads it, so a typo fails
 * the boot rather than leaving a declared surface silently absent.
 */
describe("validateCapabilities: the manifest shape", () => {
  it.each([
    [
      "a misspelled nested key",
      { capabilities: { net: { outBound: ["a.com"] } } },
    ],
    ["a misspelled rawSql", { capabilities: { db: { rawSQL: true } } }],
    [
      "outbound as a string",
      { capabilities: { net: { outbound: "api.stripe.com" } } },
    ],
    ["secrets as a string", { capabilities: { secrets: "apiKey" } }],
    [
      "publicDocuments as a string",
      { capabilities: { publicDocuments: "true" } },
    ],
    ["an empty provided name", { provides: [""] }],
    [
      "a requires range that is not a range",
      { requires: { cap: "not-a-range" } },
    ],
  ])("refuses %s", (_label, over) => {
    expect(reasonOf(() => validateCapabilities([plugin(over as never)]))).toBe(
      "invalid-manifest"
    );
  });

  it("accepts a well-formed manifest", () => {
    expect(() =>
      validateCapabilities([
        plugin({
          capabilities: {
            net: { outbound: ["api.stripe.com"] },
            db: { rawSql: false },
            publicDocuments: true,
          },
          provides: ["acme/payments"],
          requires: {},
          schemaVersion: 2,
        }),
      ])
    ).not.toThrow();
  });
});

describe("validateCapabilities: secrets and the settings schema", () => {
  it("refuses secrets declared without a settings schema", () => {
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({ capabilities: { secrets: ["apiKey"] } }),
        ])
      )
    ).toBe("secrets-without-settings");
  });

  it.each([
    [
      "an object group",
      "providers",
      z.object({ providers: z.object({ id: z.string() }) }),
    ],
    [
      "a record",
      "providers",
      z.object({
        providers: z.record(z.string(), z.object({ s: z.string() })),
      }),
    ],
    [
      "a record's entry",
      "providers.*",
      z.object({
        providers: z.record(z.string(), z.object({ s: z.string() })),
      }),
    ],
    [
      "every member of an object of groups",
      "providers.*",
      z.object({
        providers: z.object({ google: z.object({ clientId: z.string() }) }),
      }),
    ],
    [
      "a group among the top-level keys",
      "*",
      z.object({
        apiKey: z.string(),
        providers: z.object({ google: z.object({ clientId: z.string() }) }),
      }),
    ],
  ])("refuses a secret path naming %s", (_label, path, settings) => {
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            capabilities: { secrets: [path] },
            contributes: { settings },
          }),
        ])
      )
    ).toBe("secret-path-names-group");
  });

  it.each([
    ["a number", "port", z.object({ port: z.number() })],
    ["an optional boolean", "tls", z.object({ tls: z.boolean().optional() })],
    [
      "a number among an object's members",
      "keys.*",
      z.object({ keys: z.object({ primary: z.string(), count: z.number() }) }),
    ],
  ])("refuses a secret path naming %s", (_label, path, settings) => {
    // Booted, and then every save failed with "A secret setting must be a
    // string".
    expect(
      reasonOf(() =>
        validateCapabilities([
          plugin({
            capabilities: { secrets: [path] },
            contributes: { settings },
          }),
        ])
      )
    ).toBe("secret-path-not-string");
  });

  it.each([
    ["*", z.object({ apiKey: z.string(), signingKey: z.string() })],
    [
      "keys.*",
      z.object({ keys: z.object({ primary: z.string(), backup: z.string() }) }),
    ],
    [
      "providers.*.clientSecret",
      z.object({
        providers: z.object({
          google: z.object({ clientId: z.string(), clientSecret: z.string() }),
          port: z.number(),
        }),
      }),
    ],
  ])("accepts %s over members that are all strings", (path, settings) => {
    // The control: a wildcard over an object is refused for what its members
    // are, not for being a wildcard over an object. The last case's `port`
    // does not contain `clientSecret`, so the path does not name it.
    expect(() =>
      validateCapabilities([
        plugin({
          capabilities: { secrets: [path] },
          contributes: { settings },
        }),
      ])
    ).not.toThrow();
  });

  it("accepts a secret path naming the value inside a group", () => {
    expect(() =>
      validateCapabilities([
        plugin({
          capabilities: { secrets: ["providers.*.s"] },
          contributes: {
            settings: z.object({
              providers: z.record(z.string(), z.object({ s: z.string() })),
            }),
          },
        }),
      ])
    ).not.toThrow();
  });
});

describe("validateCapabilities: an empty requires range", () => {
  it("is refused rather than read as any version", () => {
    // semver reads "" as "*", which would accept any provider version for a
    // range nobody wrote.
    expect(
      reasonOf(() => validateCapabilities([plugin({ requires: { x: "" } })]))
    ).toBe("invalid-manifest");
  });
});

describe("the providers a boot records", () => {
  // The record is process-wide, as the boot that writes it is, so each case
  // starts from a cleared one.
  afterEach(() => recordCapabilityProviders([]));

  const resolver = { resolve: () => ({}) };

  it("answers which started plugin provides a capability", () => {
    recordCapabilityProviders([
      plugin({
        name: "@test/seo",
        provides: ["page-metadata"],
        contributes: { services: { pageMetadata: () => resolver } },
      }),
    ]);
    expect(capabilityProvider("page-metadata")).toBe("@test/seo");
  });

  it("answers nothing for a capability no started plugin provides", () => {
    recordCapabilityProviders([plugin({ provides: ["other"] })]);
    expect(capabilityProvider("page-metadata")).toBeUndefined();
  });

  it("forgets the previous boot's providers when a boot records none", () => {
    recordCapabilityProviders([plugin({ provides: ["other"] })]);
    recordCapabilityProviders([]);
    expect(capabilityProvider("other")).toBeUndefined();
  });

  it("does not count a disabled plugin as a provider", () => {
    recordCapabilityProviders([
      plugin({ provides: ["other"], enabled: false }),
    ]);
    expect(capabilityProvider("other")).toBeUndefined();
  });

  it("refuses a page-metadata provider with no resolver service", () => {
    // Declaring the capability is a promise the route helpers act on: every
    // page would ask a provider that cannot answer, so the boot says so.
    expect(
      reasonOf(() =>
        recordCapabilityProviders([
          plugin({ name: "@test/seo", provides: ["page-metadata"] }),
        ])
      )
    ).toBe("page-metadata-service-missing");
  });

  it("refuses a capability two started plugins provide", () => {
    expect(
      reasonOf(() =>
        recordCapabilityProviders([
          plugin({ name: "@test/a", provides: ["other"] }),
          plugin({ name: "@test/b", provides: ["other"] }),
        ])
      )
    ).toBe("capability-provided-twice");
  });

  it("answers which started plugin provides AI", () => {
    recordCapabilityProviders([
      plugin({
        name: "@test/ai",
        provides: ["ai"],
        contributes: { services: { ai: () => ({}) } },
      }),
    ]);
    expect(capabilityProvider("ai")).toBe("@test/ai");
  });

  it("records the permissions the AI provider contributes, and only its", () => {
    recordCapabilityProviders([
      plugin({
        name: "@test/ai",
        provides: ["ai"],
        contributes: {
          services: { ai: () => ({}) },
          permissions: [{ action: "use", resource: "ai" }],
        },
      }),
      plugin({
        name: "@test/other",
        contributes: { permissions: [{ action: "run", resource: "other" }] },
      }),
    ]);
    expect([...aiProviderPermissions()]).toEqual([
      permissionKey({ action: "use", resource: "ai" }),
    ]);
    // Forgotten with the providers, and none on a boot without an AI provider.
    forgetCapabilityProviders();
    expect(aiProviderPermissions().size).toBe(0);
    recordCapabilityProviders([plugin({ provides: ["other"] })]);
    expect(aiProviderPermissions().size).toBe(0);
  });

  it("refuses an AI provider that contributes no ai service", () => {
    // Every AI run and status would ask a provider that cannot answer, so
    // the boot says so rather than the first run.
    expect(
      reasonOf(() =>
        recordCapabilityProviders([
          plugin({ name: "@test/ai", provides: ["ai"] }),
        ])
      )
    ).toBe("ai-service-missing");
  });

  it("refuses two AI providers", () => {
    const aiPlugin = (name: string) =>
      plugin({
        name,
        provides: ["ai"],
        contributes: { services: { ai: () => ({}) } },
      });
    expect(
      reasonOf(() =>
        recordCapabilityProviders([aiPlugin("@test/a"), aiPlugin("@test/b")])
      )
    ).toBe("capability-provided-twice");
  });
});

describe("the AI lock a boot records", () => {
  // The lock reads the process's environment, so each case sets the variable
  // and puts back what was there.
  const saved = process.env.NEXTLY_AI;
  afterEach(() => {
    recordCapabilityProviders([]);
    forgetAILock();
    if (saved === undefined) delete process.env.NEXTLY_AI;
    else process.env.NEXTLY_AI = saved;
  });

  it('locks AI off from the config\'s ai: "off" alone', () => {
    delete process.env.NEXTLY_AI;
    recordCapabilityProviders([], { ai: "off" });
    expect(aiTurnedOff()).toBe(true);
  });

  it("locks AI off from NEXTLY_AI=off alone", () => {
    process.env.NEXTLY_AI = "off";
    recordCapabilityProviders([]);
    expect(aiTurnedOff()).toBe(true);
  });

  it("keeps the environment's lock whatever the config says", () => {
    // The environment wins: a config that says anything else, or nothing,
    // cannot lift a lock set where the site is deployed.
    process.env.NEXTLY_AI = "off";
    recordCapabilityProviders([], { ai: "on" });
    expect(aiTurnedOff()).toBe(true);
    recordCapabilityProviders([], { ai: "off" });
    expect(aiTurnedOff()).toBe(true);
  });

  it.each([undefined, "on", "OFF ", true, false, ""])(
    "leaves AI on for a config ai of %j with no lock in the environment",
    value => {
      delete process.env.NEXTLY_AI;
      recordCapabilityProviders([], { ai: value });
      expect(aiTurnedOff()).toBe(false);
    }
  );

  it("decides the lock once per boot, not on each read", () => {
    delete process.env.NEXTLY_AI;
    recordCapabilityProviders([], { ai: "off" });
    // A later change to the environment does not lift the recorded lock.
    process.env.NEXTLY_AI = "on";
    expect(aiTurnedOff()).toBe(true);
  });
});
