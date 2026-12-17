import { afterEach, describe, expect, it, vi } from "vitest";

import { toCliError } from "../../../cli/errors/from-thrown";
import { NextlyError } from "../../../errors/nextly-error";
import { recordCapabilityProviders } from "../../../plugins/capabilities";
import {
  aiLockSourceOfBoot,
  aiPluginsForStart,
  aiQuietNotice,
  aiQuietPlugins,
  aiQuietPluginsOfBoot,
  aiTurnedOff,
  forgetAILock,
  recordAILock,
  recordAIQuietPlugins,
  type LockedPlugin,
} from "../ai-switch";

const aiPackage: LockedPlugin = {
  name: "@nextlyhq/plugin-ai",
  provides: ["ai"],
};
const seo: LockedPlugin = {
  name: "@nextlyhq/plugin-seo",
  provides: ["page-metadata"],
};
/** A plugin that needs AI, with a `setup` of its own. */
const writer: LockedPlugin = {
  name: "@acme/writer",
  requires: { ai: ">=1.0.0" },
  setup: (config: unknown) => config,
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

describe("a plugin that needs AI while AI is turned off", () => {
  it.each([
    ["NEXTLY_AI=off", LOCKED_BY_ENVIRONMENT],
    ['ai: "off"', LOCKED_BY_CONFIG],
  ] as const)(
    "is turned off under %s with its setup kept, as a plugin the config turned off is",
    (_label, sources) => {
      const [provider, needer, other] = aiPluginsForStart(
        [aiPackage, writer, seo],
        sources
      );
      expect(provider?.enabled).toBe(false);
      // Turned off, so it does not start and nothing checks what it needs,
      // while its own `setup` still runs, so its schema stays.
      expect(needer).toEqual({ ...writer, enabled: false });
      expect(needer?.setup).toBe(writer.setup);
      expect(writer).not.toHaveProperty("enabled");
      expect(other).toBe(seo);
    }
  );

  it("is left as written when AI is on", () => {
    const [, needer] = aiPluginsForStart([aiPackage, writer], {
      environment: {},
    });
    expect(needer).toBe(writer);
  });

  it("is told apart from a plugin providing AI", () => {
    expect(
      aiQuietPlugins([aiPackage, writer, seo], LOCKED_BY_ENVIRONMENT)
    ).toEqual({
      providing: ["@nextlyhq/plugin-ai"],
      needing: ["@acme/writer"],
    });
    expect(aiQuietPlugins([aiPackage, writer], { environment: {} })).toEqual({
      providing: [],
      needing: [],
    });
  });
});

describe("a plugin quiet before any setup ran", () => {
  const before = aiQuietPlugins([aiPackage, writer], LOCKED_BY_ENVIRONMENT);

  it("stays turned off when a setup strips what made it quiet and turns it on", () => {
    const [provider, needer] = aiPluginsForStart(
      [
        { ...aiPackage, provides: [], enabled: true },
        { ...writer, requires: {}, enabled: true },
      ],
      LOCKED_BY_ENVIRONMENT,
      before
    );
    expect(provider?.enabled).toBe(false);
    expect(needer?.enabled).toBe(false);
  });

  it("is still named in the line", () => {
    expect(
      aiQuietNotice(
        [
          { ...aiPackage, provides: [] },
          { ...writer, requires: {} },
        ],
        LOCKED_BY_ENVIRONMENT,
        before
      )
    ).toContain(
      'so "@nextlyhq/plugin-ai" stays quiet, and "@acme/writer", which'
    );
  });

  it("is not turned off by name when AI is on", () => {
    const plugin = { ...aiPackage, provides: [] };
    expect(aiPluginsForStart([plugin], { environment: {} }, before)[0]).toBe(
      plugin
    );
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
        plugins: ["@nextlyhq/plugin-ai"],
      });
      expect(refusal?.message).toContain('"@nextlyhq/plugin-ai"');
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

  it("is refused in one sentence that reads right for several plugins", () => {
    const other = { ...withSetup, name: "@acme/ai" };
    let thrown: unknown;
    try {
      aiPluginsForStart([withSetup, other], { environment: {} });
    } catch (error) {
      thrown = error;
    }
    expect(toCliError(thrown).next).toBe(
      'Move what the `setup` functions of "@nextlyhq/plugin-ai" and "@acme/ai" add into their `contributes`, then remove each `setup`, or install releases of them that do.'
    );
  });

  it("is refused in one sentence that reads right for one plugin", () => {
    let thrown: unknown;
    try {
      aiPluginsForStart([withSetup], { environment: {} });
    } catch (error) {
      thrown = error;
    }
    expect(toCliError(thrown).next).toBe(
      'Move what the `setup` of "@nextlyhq/plugin-ai" adds into its `contributes`, then remove `setup`, or install a release of it that does.'
    );
  });

  it("leaves a plugin providing nothing AI to keep its setup", () => {
    const seoWithSetup = { ...seo, setup: (config: unknown) => config };
    expect(aiPluginsForStart([seoWithSetup], LOCKED_BY_ENVIRONMENT)[0]).toBe(
      seoWithSetup
    );
  });
});

describe("the line a start logs while AI is turned off", () => {
  const KEPT =
    "pages, tasks, routes and requests are off, %s permissions are kept but not enforced, and %s settings and data are kept.";
  const kept = (own: string) => `${own} ${KEPT.replaceAll("%s", own)}`;

  it("names the plugin and NEXTLY_AI=off", () => {
    expect(aiQuietNotice([seo, aiPackage], LOCKED_BY_ENVIRONMENT)).toBe(
      `AI is turned off for this site by NEXTLY_AI=off, so "@nextlyhq/plugin-ai" stays quiet: ${kept("its")}`
    );
  });

  it('names the config\'s ai: "off", and every plugin providing AI', () => {
    const other = { name: "@acme/ai", provides: ["ai"] };
    expect(aiQuietNotice([aiPackage, other], LOCKED_BY_CONFIG)).toBe(
      `AI is turned off for this site by ai: "off" in the Nextly config, so "@nextlyhq/plugin-ai" and "@acme/ai" stay quiet: ${kept("their")}`
    );
  });

  it("names a plugin that needs AI too, in the same line", () => {
    expect(aiQuietNotice([aiPackage, writer, seo], LOCKED_BY_ENVIRONMENT)).toBe(
      `AI is turned off for this site by NEXTLY_AI=off, so "@nextlyhq/plugin-ai" stays quiet, and "@acme/writer", which needs AI, stays quiet too: ${kept("their")}`
    );
  });

  it("names several plugins that need AI, with no provider listed", () => {
    const other = { name: "@acme/reader", requires: { ai: "*" } };
    expect(aiQuietNotice([writer, other], LOCKED_BY_ENVIRONMENT)).toBe(
      `AI is turned off for this site by NEXTLY_AI=off, so "@acme/writer" and "@acme/reader", which need AI, stay quiet: ${kept("their")}`
    );
  });

  it.each([
    ["AI is on", [aiPackage, writer], { environment: {} }],
    ["no plugin provides or needs AI", [seo], LOCKED_BY_ENVIRONMENT],
  ] as const)("is not logged when %s", (_label, plugins, sources) => {
    expect(aiQuietNotice([...plugins], sources)).toBeUndefined();
  });
});

describe("the lock a boot records, and where it came from", () => {
  afterEach(() => {
    recordCapabilityProviders([]);
    forgetAILock();
    vi.unstubAllEnvs();
  });

  it.each([
    ["NEXTLY_AI=off", LOCKED_BY_ENVIRONMENT, "environment"],
    ['ai: "off"', LOCKED_BY_CONFIG, "configuration"],
    ["neither", { environment: {} }, null],
  ] as const)("records %s as its source", (_label, sources, source) => {
    recordAILock(sources);
    expect(aiLockSourceOfBoot()).toBe(source);
    expect(aiTurnedOff()).toBe(source !== null);
  });

  it("keeps the source whatever the environment says after", () => {
    vi.stubEnv("NEXTLY_AI", "off");
    recordAILock({ environment: { NEXTLY_AI: "off" } });
    vi.stubEnv("NEXTLY_AI", undefined);
    expect(aiLockSourceOfBoot()).toBe("environment");
    expect(aiTurnedOff()).toBe(true);
  });

  it("reads the environment as it is now before any boot has recorded one", () => {
    vi.stubEnv("NEXTLY_AI", "off");
    expect(aiLockSourceOfBoot()).toBe("environment");
    vi.stubEnv("NEXTLY_AI", undefined);
    expect(aiLockSourceOfBoot()).toBeNull();
    expect(aiTurnedOff()).toBe(false);
  });

  it("is recorded with the providers from the snapshot the start took, not the environment now", () => {
    // The snapshot a start takes before any setup ran says NEXTLY_AI=off; by
    // the time the providers are recorded, a plugin has deleted the variable.
    vi.stubEnv("NEXTLY_AI", undefined);
    recordCapabilityProviders([], {
      aiLock: { environment: { NEXTLY_AI: "off" } },
    });
    expect(aiLockSourceOfBoot()).toBe("environment");
    expect(aiTurnedOff()).toBe(true);
  });

  it("is not locked by the environment now when the snapshot says AI was on", () => {
    vi.stubEnv("NEXTLY_AI", "off");
    recordCapabilityProviders([], { aiLock: { environment: {} } });
    expect(aiLockSourceOfBoot()).toBeNull();
  });
});

describe("the plugins a boot records as kept quiet", () => {
  afterEach(() => {
    forgetAILock();
    vi.unstubAllEnvs();
  });

  it.each([
    ["NEXTLY_AI=off", LOCKED_BY_ENVIRONMENT],
    ['ai: "off"', LOCKED_BY_CONFIG],
  ] as const)(
    "names those providing AI and those needing it under %s",
    (_label, sources) => {
      recordAIQuietPlugins(aiQuietPlugins([seo, writer, aiPackage], sources));
      expect(aiQuietPluginsOfBoot()).toEqual([aiPackage.name, writer.name]);
    }
  );

  it("names none with AI on", () => {
    recordAIQuietPlugins(
      aiQuietPlugins([aiPackage, writer], { environment: {} })
    );
    expect(aiQuietPluginsOfBoot()).toEqual([]);
  });

  it("keeps the boot's record whatever the environment says after", () => {
    vi.stubEnv("NEXTLY_AI", "off");
    recordAIQuietPlugins(
      aiQuietPlugins([aiPackage], { environment: { NEXTLY_AI: "off" } })
    );
    // Lifting the variable, or setting it with another plugin in mind, judges
    // nothing again: the record is the start's.
    vi.stubEnv("NEXTLY_AI", undefined);
    expect(aiQuietPluginsOfBoot()).toEqual([aiPackage.name]);
  });

  it("names none before any boot has recorded, and none once the boot is forgotten", () => {
    // Before a record, the variable alone names no plugin: which plugins are
    // quiet is the start's judgement, not the environment's.
    vi.stubEnv("NEXTLY_AI", "off");
    expect(aiQuietPluginsOfBoot()).toEqual([]);
    recordAIQuietPlugins({ providing: [aiPackage.name], needing: [] });
    forgetAILock();
    expect(aiQuietPluginsOfBoot()).toEqual([]);
  });
});
