/**
 * `ctx.auth.aiAppPasses` is a declared capability: only a plugin whose
 * manifest declared `capabilities.auth.aiAppPasses` when the boot resolved it
 * is given the calls, and a plugin that turns the flag on in `init` is not.
 * An audience belongs to the one plugin that registered it at boot: a second
 * plugin registering it is refused, which fails its boot.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { CompleteLoginDeps } from "../../auth/plugin-auth-api";
import {
  getPluginAuthApiFor,
  resetPluginAuthApi,
  setPluginAuthDepsResolver,
} from "../plugin-auth-provider";
import { decidePluginGrants } from "../plugin-consent";
import type { PluginDefinition } from "../plugin-context";

const AUDIENCE = "https://site.example/admin/api/mcp";

/** A plugin definition, declaring the capability when asked. */
function plugin(name: string, declares: boolean): PluginDefinition {
  return {
    name,
    version: "1.0.0",
    nextly: "*",
    ...(declares ? { capabilities: { auth: { aiAppPasses: true } } } : {}),
  };
}

/** A boot: a resolver registered, which starts the audience registry again. */
function boot() {
  setPluginAuthDepsResolver(
    () =>
      ({
        secret: "test-secret-that-is-at-least-32-characters-long!!",
      }) as unknown as CompleteLoginDeps
  );
}

afterEach(() => {
  resetPluginAuthApi();
});

describe("ctx.auth.aiAppPasses", () => {
  it("is given to a plugin that declared the capability, and to no other", () => {
    boot();
    const door = plugin("@acme/ai-door", true);
    const other = plugin("@acme/other", false);
    const grants = decidePluginGrants([door, other]);

    expect(getPluginAuthApiFor(door, grants).aiAppPasses).toBeDefined();
    expect(getPluginAuthApiFor(other, grants).aiAppPasses).toBeUndefined();
  });

  it("is not given to a plugin that turns the capability on after the boot resolved it", () => {
    boot();
    const late = plugin("@acme/late", false);
    const grants = decidePluginGrants([late]);
    // As an `init` could: the definition is the plugin's own object.
    late.capabilities = { auth: { aiAppPasses: true } };
    expect(getPluginAuthApiFor(late, grants).aiAppPasses).toBeUndefined();
  });

  it("refuses a second plugin registering an audience another registered", () => {
    boot();
    const first = plugin("@acme/ai-door", true);
    const second = plugin("@acme/copycat", true);
    const grants = decidePluginGrants([first, second]);
    const firstPasses = getPluginAuthApiFor(first, grants).aiAppPasses;
    const secondPasses = getPluginAuthApiFor(second, grants).aiAppPasses;
    if (!firstPasses || !secondPasses) throw new Error("capability not given");

    firstPasses.registerAudience(AUDIENCE);
    expect(() => secondPasses.registerAudience(AUDIENCE)).toThrow();
    // A new boot starts the registry again: the second may take it then.
    boot();
    expect(() => secondPasses.registerAudience(AUDIENCE)).not.toThrow();
  });
});
