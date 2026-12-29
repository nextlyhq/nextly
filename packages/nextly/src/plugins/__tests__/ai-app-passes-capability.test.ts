/**
 * `ctx.auth.aiAppPasses` is a declared capability: only a plugin whose
 * manifest declared `capabilities.auth.aiAppPasses` when the boot resolved it
 * is given the calls, and a plugin that turns the flag on in `init` is not.
 * The app lists such a plugin in `auth.aiAppPassPlugins`, as it lists a
 * login plugin, or the boot refuses, naming the line to add. An audience
 * belongs to the one plugin that registered it at boot: a second plugin
 * registering it is refused, which fails its boot, and once every `init` has
 * run, registering throws. `ctx.auth.aiAccess` comes with the same
 * capability, and answers the site's setting as it is at each call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CompleteLoginDeps } from "../../auth/plugin-auth-api";
import { NextlyError } from "../../errors/nextly-error";
import { _resetEnvCache } from "../../shared/lib/env";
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

const SECRET = "test-secret-that-is-at-least-32-characters-long!!";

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
        secret: SECRET,
      }) as unknown as CompleteLoginDeps
  );
}

// The site's configured address, which a door's path is joined to.
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://site.example");
  _resetEnvCache();
});

afterEach(() => {
  resetPluginAuthApi();
  vi.unstubAllEnvs();
  _resetEnvCache();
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

    expect(firstPasses.registerAudience("/admin/api/mcp")).toBe(AUDIENCE);
    expect(() => secondPasses.registerAudience("/admin/api/mcp")).toThrow();
    // A new boot starts the registry again: the second may take it then.
    boot();
    expect(() => secondPasses.registerAudience("/admin/api/mcp")).not.toThrow();
  });

  it("refuses a registration once the boot closes the registry, until the next boot", () => {
    boot();
    const door = plugin("@acme/ai-door", true);
    const passes = getPluginAuthApiFor(
      door,
      decidePluginGrants([door])
    ).aiAppPasses;
    if (!passes) throw new Error("capability not given");

    passes.registerAudience("/admin/api/mcp");
    closeAiAppAudiences();
    expect(() => passes.registerAudience("/admin/api/late-door")).toThrow(
      NextlyError
    );
    // A new boot opens a new registry, for that boot's `init`s.
    boot();
    expect(() => passes.registerAudience("/admin/api/late-door")).not.toThrow();
  });

  it("joins only the configured NEXT_PUBLIC_APP_URL, and with none registers nothing and answers null", () => {
    boot();
    const door = plugin("@acme/ai-door", true);
    const passes = getPluginAuthApiFor(
      door,
      decidePluginGrants([door])
    ).aiAppPasses;
    if (!passes) throw new Error("capability not given");
    // No configured address: the site still starts, and the door takes no
    // pass. A host platform's address or a request's Host is never used.
    vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined);
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "site.vercel.example");
    _resetEnvCache();
    expect(passes.registerAudience("/admin/api/mcp")).toBeNull();
  });
});

describe("ctx.auth.aiAccess", () => {
  const door = plugin("@acme/ai-door", true);
  const other = plugin("@acme/other", false);

  it("is given with the passes, and to no other plugin", () => {
    boot();
    const grants = decidePluginGrants([door, other]);
    expect(getPluginAuthApiFor(door, grants).aiAccess).toBeDefined();
    expect(getPluginAuthApiFor(other, grants).aiAccess).toBeUndefined();
    expect("aiAccess" in getPluginAuthApiFor(other, grants)).toBe(false);
  });

  it("answers what the site's setting is at each call", async () => {
    let level: "off" | "drafts" = "off";
    setPluginAuthDepsResolver(
      () =>
        ({
          aiAccess: async () => ({ level, paused: false }),
        }) as unknown as CompleteLoginDeps
    );
    const { aiAccess } = getPluginAuthApiFor(door, decidePluginGrants([door]));
    expect(await aiAccess?.()).toEqual({ level: "off", paused: false });
    level = "drafts";
    expect(await aiAccess?.()).toEqual({ level: "drafts", paused: false });
  });

  it("rejects, rather than answering, where no site's setting can be read", async () => {
    boot();
    const { aiAccess } = getPluginAuthApiFor(door, decidePluginGrants([door]));
    await expect(aiAccess?.()).rejects.toBeInstanceOf(NextlyError);
  });
});

describe("ctx.auth.aiAppPasses.mayConnect", () => {
  it("answers false with no session on the request, and asks the site nothing", async () => {
    const door = plugin("@acme/ai-door", true);
    const asked = vi.fn(async (_userId: string) => true);
    setPluginAuthDepsResolver(
      () =>
        ({
          secret: SECRET,
          mayConnectAIApps: asked,
        }) as unknown as CompleteLoginDeps
    );
    const passes = getPluginAuthApiFor(
      door,
      decidePluginGrants([door])
    ).aiAppPasses;
    expect(
      await passes?.mayConnect(new Request("https://site.example/consent"))
    ).toBe(false);
    expect(asked).not.toHaveBeenCalled();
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
