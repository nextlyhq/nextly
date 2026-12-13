import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import {
  aiPluginsForStart,
  aiQuietNotice,
  type LockedPlugin,
} from "../ai-switch";

const aiPackage: LockedPlugin = {
  name: "@nextlyhq/ai",
  provides: ["ai"],
};
const seo: LockedPlugin = {
  name: "@nextlyhq/plugin-seo",
  provides: ["page-metadata"],
};

/** What a refusal says, or undefined when the start may go on. */
function refusalOf(run: () => unknown): Record<string, unknown> | undefined {
  try {
    run();
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    return { code: error.code, message: error.logMessage, ...error.logContext };
  }
  return undefined;
}

const LOCKED_BY_ENVIRONMENT = { environment: { NEXTLY_AI: " OFF " } };
const LOCKED_BY_CONFIG = { environment: {}, configuration: true };

describe("an AI plugin while AI is turned off", () => {
  it.each([
    ["NEXTLY_AI=off", LOCKED_BY_ENVIRONMENT],
    ['ai: "off"', LOCKED_BY_CONFIG],
  ] as const)(
    "lets the start go on under %s, with the plugin turned off and everything it declares kept",
    (_label, sources) => {
      const declared = {
        ...aiPackage,
        contributes: { permissions: [{ action: "use", resource: "ai" }] },
      };
      const [quiet, other] = aiPluginsForStart([declared, seo], sources);
      // Turned off, so core runs none of its code, while what it declares
      // stays for the schema.
      expect(quiet).toEqual({ ...declared, enabled: false });
      // A copy: the app's own definition is left as written.
      expect(declared).not.toHaveProperty("enabled");
      // A plugin providing nothing AI is the same object.
      expect(other).toBe(seo);
    }
  );

  it("keeps an AI plugin the config turned off turned off", () => {
    const [quiet] = aiPluginsForStart(
      [{ ...aiPackage, enabled: false }],
      LOCKED_BY_ENVIRONMENT
    );
    expect(quiet?.enabled).toBe(false);
  });

  it.each([
    ["AI is not turned off", { environment: {} }],
    ["NEXTLY_AI has another value", { environment: { NEXTLY_AI: "on" } }],
  ] as const)("changes nothing when %s", (_label, sources) => {
    const plugins = [aiPackage, seo];
    const started = aiPluginsForStart(plugins, sources);
    expect(started).toHaveLength(2);
    expect(started[0]).toBe(aiPackage);
    expect(started[1]).toBe(seo);
  });
});

describe("a plugin providing AI with a setup function", () => {
  const withSetup = { ...aiPackage, setup: (config: unknown) => config };

  it.each([
    ["AI is on", { environment: {} }],
    ["NEXTLY_AI=off", LOCKED_BY_ENVIRONMENT],
    ['ai: "off"', LOCKED_BY_CONFIG],
  ] as const)(
    "is refused when %s, pointing its author to contributes",
    (_label, sources) => {
      const refusal = refusalOf(() =>
        aiPluginsForStart([seo, withSetup], sources)
      );
      expect(refusal).toMatchObject({
        code: "PLUGIN_RESOLUTION_ERROR",
        reason: "ai-plugin-with-setup",
        plugins: ["@nextlyhq/ai"],
      });
      expect(refusal?.message).toContain('"@nextlyhq/ai"');
      expect(refusal?.message).toContain("`contributes`");
    }
  );

  it("is refused when the config turned it off too", () => {
    expect(
      refusalOf(() =>
        aiPluginsForStart([{ ...withSetup, enabled: false }], {
          environment: {},
        })
      )
    ).toMatchObject({ reason: "ai-plugin-with-setup" });
  });

  it("leaves a plugin providing nothing AI to keep its setup", () => {
    const seoWithSetup = { ...seo, setup: (config: unknown) => config };
    expect(aiPluginsForStart([seoWithSetup], LOCKED_BY_ENVIRONMENT)[0]).toBe(
      seoWithSetup
    );
  });
});

describe("the line a start logs while AI is turned off", () => {
  it("names the plugin and NEXTLY_AI=off", () => {
    expect(aiQuietNotice([seo, aiPackage], LOCKED_BY_ENVIRONMENT)).toBe(
      'AI is turned off for this site by NEXTLY_AI=off, so "@nextlyhq/ai" stays quiet: ' +
        "its pages, permissions, tasks, routes and requests are off; its settings and data are kept."
    );
  });

  it('names the config\'s ai: "off", and every plugin providing AI', () => {
    const other = { name: "@acme/ai", provides: ["ai"] };
    expect(aiQuietNotice([aiPackage, other], LOCKED_BY_CONFIG)).toBe(
      'AI is turned off for this site by ai: "off" in the Nextly config, so "@nextlyhq/ai" and "@acme/ai" stay quiet: ' +
        "their pages, permissions, tasks, routes and requests are off; their settings and data are kept."
    );
  });

  it.each([
    ["AI is on", [aiPackage], { environment: {} }],
    ["no plugin provides AI", [seo], LOCKED_BY_ENVIRONMENT],
  ] as const)("is not logged when %s", (_label, plugins, sources) => {
    expect(aiQuietNotice([...plugins], sources)).toBeUndefined();
  });
});
