/**
 * `ctx.auth.aiAppPasses` is a declared capability: only a plugin whose
 * manifest declared `capabilities.auth.aiAppPasses` when the boot resolved it
 * is given the calls, and a plugin that turns the flag on in `init` is not.
 * The app lists such a plugin in `auth.aiAppPassPlugins`, as it lists a
 * login plugin, or the boot refuses, naming the line to add. An audience
 * belongs to the one plugin that registered it at boot: a second plugin
 * registering it is refused, which fails its boot, and once every `init` has
 * run, registering throws.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { CompleteLoginDeps } from "../../auth/plugin-auth-api";
import { NextlyError } from "../../errors/nextly-error";
import {
  closeAiAppAudiences,
  getPluginAuthApiFor,
  resetPluginAuthApi,
  setPluginAuthDepsResolver,
} from "../plugin-auth-provider";
import {
  assertPluginConsent,
  decidePluginGrants,
  NO_PLUGIN_CONSENT,
  pluginConsentFromConfig,
} from "../plugin-consent";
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

  it("refuses a registration once the boot closes the registry, until the next boot", () => {
    boot();
    const door = plugin("@acme/ai-door", true);
    const passes = getPluginAuthApiFor(
      door,
      decidePluginGrants([door])
    ).aiAppPasses;
    if (!passes) throw new Error("capability not given");

    passes.registerAudience(AUDIENCE);
    closeAiAppAudiences();
    expect(() =>
      passes.registerAudience("https://late.example/admin/api/mcp")
    ).toThrow(NextlyError);
    // A new boot opens a new registry, for that boot's `init`s.
    boot();
    expect(() =>
      passes.registerAudience("https://late.example/admin/api/mcp")
    ).not.toThrow();
  });
});

describe("the app's listing for capabilities.auth.aiAppPasses", () => {
  /** The refusal `assertPluginConsent` raises, or undefined when it passes. */
  function refusal(
    plugins: PluginDefinition[],
    consent = NO_PLUGIN_CONSENT
  ): NextlyError | undefined {
    try {
      assertPluginConsent(plugins, consent);
      return undefined;
    } catch (error) {
      if (!NextlyError.is(error)) throw error;
      return error;
    }
  }

  it("refuses a declaring plugin the app does not list, naming the line to add", () => {
    const error = refusal([plugin("@acme/ai-door", true)]);
    expect(error?.logContext).toMatchObject({
      reason: "capability-not-listed",
      plugins: ["@acme/ai-door"],
      capability: "capabilities.auth.aiAppPasses",
      configLine: 'auth: { aiAppPassPlugins: ["@acme/ai-door"] }',
      consentKey: "aiAppPasses",
    });
    expect(error?.logMessage).toContain(
      'Review the plugin, then add this line to nextly.config.ts: auth: { aiAppPassPlugins: ["@acme/ai-door"] }'
    );
  });

  it("starts a declaring plugin the app lists in auth.aiAppPassPlugins", () => {
    const consent = pluginConsentFromConfig({
      auth: { aiAppPassPlugins: ["@acme/ai-door"] },
    });
    expect(consent.aiAppPasses).toEqual(["@acme/ai-door"]);
    expect(refusal([plugin("@acme/ai-door", true)], consent)).toBeUndefined();
    // A plugin that does not declare it needs no listing.
    expect(refusal([plugin("@acme/other", false)])).toBeUndefined();
  });

  it("is not satisfied by another listing", () => {
    // Listed to finish logins is not listed to issue AI-app passes.
    const consent = pluginConsentFromConfig({
      auth: { loginPlugins: ["@acme/ai-door"] },
      db: { rawSqlPlugins: ["@acme/ai-door"] },
    });
    expect(
      refusal([plugin("@acme/ai-door", true)], consent)?.logContext
    ).toMatchObject({
      reason: "capability-not-listed",
      consentKey: "aiAppPasses",
    });
  });
});
