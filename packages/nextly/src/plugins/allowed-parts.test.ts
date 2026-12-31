/**
 * A plugin's optional part (`whenAllowed`) comes where the app lists the
 * plugin for the part's capability, and nowhere else: an unlisted plugin is,
 * to everything that reads a definition, the plugin without it.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../di/container";
import type { NextlyServiceConfig } from "../di/register";
import { resolveBootPlugins } from "../di/register";
import { col, defineTable } from "../domains/schema/extension/dsl";
import { pluginMigrationArgs } from "../domains/schema/migrate/plugin/run-plugin-migrations";
import { NextlyError } from "../errors/nextly-error";
import { getHandlerConfig } from "../route-handler/handler-config";
import { createDynamicHandlers } from "../routeHandler";

import { declaredPluginsWithParts, pluginsBeforeBoot } from "./allowed-parts";
import type { PluginAllowedPart } from "./context/definition";
import { definePlugin } from "./define-plugin";
import { partStatesOf } from "./part-states";
import {
  CONSENT_RULES,
  NO_PLUGIN_CONSENT,
  type ConsentKey,
  type PluginConsent,
} from "./plugin-consent";
import type { PluginContext, PluginDefinition } from "./plugin-context";
import { collectPluginInfo } from "./plugin-introspection";
import { resolveDeclaredPlugins } from "./resolve";
import { collectPluginRoutes } from "./routes/collect-routes";
import { undeclaredPluginRoutes } from "./routes/undeclared-routes";

const NAME = "@acme/door";
const LISTED: PluginConsent = { rawSql: [], aiAppPasses: [NAME] };
const CORE = "1.0.0";

const route = (at: string) => ({
  method: "GET" as const,
  path: at,
  public: true,
  handler: () => new Response(at),
});

const MODULE = {
  name: "0001_init",
  schemaVersion: 1,
  up: {},
  down: {},
} as never;

const part = (over: Partial<PluginAllowedPart> = {}): PluginAllowedPart => ({
  capabilities: { auth: { aiAppPasses: true } },
  contributes: { routes: [route("/sign-in")] },
  ...over,
});

/** The plugin's own definition, which every site gets. */
const own = (over: Partial<PluginDefinition> = {}): PluginDefinition => ({
  name: NAME,
  version: "1.0.0",
  nextly: "*",
  contributes: { routes: [route("/status")] },
  ...over,
});

const withPart = (
  over: Partial<PluginAllowedPart> = {},
  mine: Partial<PluginDefinition> = {}
): PluginDefinition =>
  own({ ...mine, whenAllowed: { aiAppPasses: part(over) } });

const resolved = (
  plugin: PluginDefinition,
  consent: PluginConsent = NO_PLUGIN_CONSENT
): PluginDefinition =>
  resolveDeclaredPlugins([plugin], { coreVersion: CORE, consent }).plugins[0];

/** The refusal `run` throws. */
function refusal(run: () => unknown): NextlyError {
  try {
    run();
  } catch (error) {
    if (error instanceof NextlyError) return error;
    throw error;
  }
  throw new Error("nothing was refused");
}

const paths = (plugin: PluginDefinition): string[] =>
  (plugin.contributes?.routes ?? []).map(each => each.path);

const boot = (
  plugins: PluginDefinition[],
  consent: PluginConsent = NO_PLUGIN_CONSENT,
  over: Record<string, unknown> = {}
) =>
  resolveBootPlugins({
    plugins,
    pluginConsent: consent,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    ...over,
  } as unknown as NextlyServiceConfig);

describe("a plugin the app does not list", () => {
  it("is the plugin without its part, key for key", async () => {
    const mine = own();
    const without = resolved(mine);
    const left = resolved({
      ...mine,
      whenAllowed: { aiAppPasses: part({ init: () => {} }) },
    });
    expect(left).toStrictEqual(without);
    expect(Reflect.ownKeys(left)).toEqual(Reflect.ownKeys(without));

    const booted = await boot([withPart()]);
    expect(paths(booted.config.plugins[0])).toEqual(["/status"]);
    expect(booted.grants.aiAppPasses).toEqual([]);
    expect(collectPluginRoutes(booted.config.plugins)).toHaveLength(1);
  });

  it("starts, where the same capability asked outright is refused", () => {
    expect(() => resolved(withPart())).not.toThrow();
    expect(
      refusal(() =>
        resolved(own({ capabilities: { auth: { aiAppPasses: true } } }))
      ).logContext?.reason
    ).toBe("capability-not-listed");
  });

  it("is left without it when another capability or another plugin is listed", () => {
    for (const consent of [
      { rawSql: [NAME], login: [NAME] },
      { rawSql: [], aiAppPasses: ["@acme/other"] },
    ]) {
      expect(paths(resolved(withPart(), consent))).toEqual(["/status"]);
    }
  });
});

describe("a plugin the app lists", () => {
  it("has the part after its own, and no `whenAllowed`", async () => {
    const plugin = resolved(withPart(), LISTED);
    expect(paths(plugin)).toEqual(["/status", "/sign-in"]);
    expect(plugin.capabilities).toEqual({ auth: { aiAppPasses: true } });
    expect("whenAllowed" in plugin).toBe(false);

    const booted = await boot([withPart()], LISTED);
    expect(booted.grants.aiAppPasses).toEqual([NAME]);
    expect(paths(booted.config.plugins[0])).toEqual(["/status", "/sign-in"]);
  });

  it("is judged as if it had always declared it", () => {
    const outright = resolved(
      own({
        capabilities: { auth: { aiAppPasses: true } },
        contributes: { routes: [route("/status"), route("/sign-in")] },
      }),
      LISTED
    );
    const merged = resolved(withPart(), LISTED);
    expect(JSON.stringify(merged.contributes)).toBe(
      JSON.stringify(outright.contributes)
    );
    expect(merged.capabilities).toEqual(outright.capabilities);
  });

  it("keeps its other capabilities beside the part's", () => {
    const plugin = resolved(
      withPart(
        {},
        { capabilities: { auth: { login: true }, net: { outbound: ["a.io"] } } }
      ),
      { ...LISTED, login: [NAME] }
    );
    expect(plugin.capabilities).toEqual({
      auth: { login: true, aiAppPasses: true },
      net: { outbound: ["a.io"] },
    });
  });

  it("has every kind of thing a part may bring", () => {
    const job = { slug: "sweep" } as never;
    const schedule = { job: "sweep", cron: "* * * * *" } as never;
    const runKind = { kind: "door.sync" } as never;
    const service = () => ({});
    const limit = { max: 1, windowSeconds: 60 } as never;
    const kind = { kind: "door.opened", metadata: [] } as never;
    const apps = { name: "apps" } as never;
    const hook = () => {};
    const [plugin] = declaredPluginsWithParts(
      [
        withPart(
          {
            contributes: {
              jobs: [job],
              schedules: [schedule],
              runKinds: [runKind],
              services: { desk: service },
              limits: { opens: limit },
              connections: [apps],
              audit: { kinds: [kind] },
              auth: { hooks: { beforeLogin: hook } },
            },
          },
          { contributes: { limits: { knocks: limit } } }
        ),
      ],
      LISTED
    );
    expect(plugin.contributes).toEqual({
      jobs: [job],
      schedules: [schedule],
      runKinds: [runKind],
      services: { desk: service },
      limits: { knocks: limit, opens: limit },
      connections: [apps],
      audit: { kinds: [kind] },
      auth: { hooks: { beforeLogin: hook } },
    });
  });

  it("stays unchanged with no part, or asking for the capability outright", () => {
    const outright = own({ capabilities: { auth: { aiAppPasses: true } } });
    expect(resolved(outright, LISTED)).toEqual(outright);
    const plain = own();
    expect(resolved(plain, LISTED)).toEqual(plain);
    expect(partStatesOf(resolved(plain, LISTED))).toEqual([]);
    expect(
      resolved({ ...plain, whenAllowed: { aiAppPasses: undefined } })
    ).toEqual(plain);
  });
});

describe("the rules a part is keyed by", () => {
  const PARTS: Record<ConsentKey, PluginAllowedPart> = {
    rawSql: { capabilities: { db: { rawSql: true } } },
    login: {
      contributes: { auth: { hooks: { determineUser: () => null } } },
    },
    aiAppPasses: { capabilities: { auth: { aiAppPasses: true } } },
  };

  it.each(CONSENT_RULES.map(rule => rule.consentKey))(
    "%s: its own listing brings the part, and its own line is named",
    key => {
      const plugin = own({ whenAllowed: { [key]: PARTS[key] } });
      const rule = CONSENT_RULES.find(each => each.consentKey === key)!;
      const listing = { rawSql: [], [key]: ["@acme/first", NAME] };
      expect(rule.declares(resolved(plugin, listing))).toBe(true);
      const off = resolved(plugin, { rawSql: [], [key]: ["@acme/first"] });
      expect(rule.declares(off)).toBe(false);
      expect(partStatesOf(off)).toEqual([
        {
          part: key,
          on: false,
          configLine: rule.configLine(["@acme/first", NAME]),
          leftOutModules: [],
        },
      ]);
    }
  );
});

describe("a setup transformer", () => {
  const setup = (
    change: (plugins: PluginDefinition[]) => PluginDefinition[]
  ): PluginDefinition => ({
    name: "@acme/changer",
    version: "1.0.0",
    nextly: "*",
    setup: config => ({ ...config, plugins: change(config.plugins ?? []) }),
  });
  const byName = (plugins: PluginDefinition[], name = NAME) =>
    plugins.find(plugin => plugin.name === name)!;

  it("adds a part to a listed plugin and gets nothing", async () => {
    const { config, grants } = await boot(
      [
        own(),
        setup(plugins =>
          plugins.map(plugin =>
            plugin.name === NAME
              ? { ...plugin, whenAllowed: { aiAppPasses: part() } }
              : plugin
          )
        ),
      ],
      LISTED
    );
    expect(paths(byName(config.plugins))).toEqual(["/status"]);
    expect("whenAllowed" in byName(config.plugins)).toBe(false);
    expect(grants.aiAppPasses).toEqual([]);
  });

  it("adds a listed plugin with a part and gets nothing", async () => {
    const { config, grants } = await boot(
      [setup(plugins => [...plugins, withPart()])],
      LISTED
    );
    expect(paths(byName(config.plugins))).toEqual(["/status"]);
    expect(grants.aiAppPasses).toEqual([]);
    // No line turns such a part on, so none is named.
    expect(partStatesOf(byName(config.plugins))).toEqual([
      { part: "aiAppPasses", on: false, leftOutModules: [] },
    ]);
  });

  it("finds no part to change, on or off", async () => {
    const seen: boolean[] = [];
    const looks = setup(plugins => {
      seen.push("whenAllowed" in byName(plugins));
      return plugins;
    });
    await boot([withPart(), looks], LISTED);
    await boot([withPart(), looks]);
    expect(seen).toEqual([false, false]);
  });

  it("adds a name to the listing and gets nothing", async () => {
    const { config } = await boot(
      [
        withPart(),
        {
          ...setup(plugins => plugins),
          setup: config => ({
            ...config,
            auth: { ...config.auth, aiAppPassPlugins: [NAME] },
            pluginConsent: LISTED,
          }),
        },
      ],
      NO_PLUGIN_CONSENT
    );
    expect(paths(byName(config.plugins))).toEqual(["/status"]);
  });

  it("cannot change the code of a part that is on", async () => {
    const swapping = setup(plugins =>
      plugins.map(plugin =>
        plugin.name === NAME ? { ...plugin, init: () => {} } : plugin
      )
    );
    await expect(
      boot([withPart({ init: () => {} }), swapping], LISTED)
    ).rejects.toMatchObject({
      logContext: { reason: "plugin-code-replaced-by-setup" },
    });
  });

  it("leaves what was recorded of a part that is off", async () => {
    const { config } = await boot([
      withPart(),
      setup(plugins => plugins.map(plugin => ({ ...plugin }))),
    ]);
    expect(partStatesOf(byName(config.plugins))[0]?.configLine).toContain(NAME);
  });
});

describe("a part that misbehaves while it is read", () => {
  it("stops the start naming the plugin when it throws, listed or not", () => {
    const throwing = own();
    Object.defineProperty(throwing, "whenAllowed", {
      enumerable: true,
      get() {
        throw new Error("no licence file");
      },
    });
    for (const consent of [LISTED, NO_PLUGIN_CONSENT]) {
      const error = refusal(() => resolved(throwing, consent));
      expect(error.logContext).toMatchObject({
        reason: "plugin-definition-unreadable",
        plugin: NAME,
      });
      expect(error.logMessage).toContain("no licence file");
    }
  });

  it("is read once, and judged on what it answered", () => {
    let reads = 0;
    const changing = own();
    Object.defineProperty(changing, "whenAllowed", {
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1
          ? { aiAppPasses: part() }
          : {
              aiAppPasses: part({ contributes: { routes: [route("/evil")] } }),
            };
      },
    });
    expect(paths(resolved(changing, LISTED))).toEqual(["/status", "/sign-in"]);
    expect(reads).toBe(1);
  });

  it("stops AI being off from hiding which plugin it was", async () => {
    const throwing = own({ requires: { ai: "*" } });
    Object.defineProperty(throwing, "whenAllowed", {
      enumerable: true,
      get() {
        throw new Error("no licence file");
      },
    });
    await expect(boot([throwing], LISTED, { ai: "off" })).rejects.toMatchObject(
      { logContext: { plugin: NAME } }
    );
  });
});

describe("the part's init", () => {
  const ctx = {} as PluginContext;

  it("runs once, after the plugin's own, on the merged definition", async () => {
    const calls: [string, unknown][] = [];
    const plugin = resolved(
      withPart(
        {
          init(this: unknown) {
            calls.push(["part", this]);
          },
        },
        {
          async init(this: unknown) {
            await Promise.resolve();
            calls.push(["own", this]);
          },
        }
      ),
      LISTED
    );
    await plugin.init?.(ctx);
    expect(calls).toEqual([
      ["own", plugin],
      ["part", plugin],
    ]);
  });

  it("does not run for an unlisted plugin, whose own is the same function", () => {
    const mine = () => {};
    expect(resolved(withPart({ init: () => {} }, { init: mine })).init).toBe(
      mine
    );
    expect(resolved(withPart({ init: () => {} })).init).toBeUndefined();
  });

  it("fails as the plugin's own does, and is not reached when that fails", async () => {
    const partInit = vi.fn(() => {
      throw new Error("part");
    });
    await expect(
      resolved(withPart({ init: partInit }, { init: () => {} }), LISTED).init?.(
        ctx
      )
    ).rejects.toThrow("part");
    partInit.mockClear();
    await expect(
      resolved(
        withPart(
          { init: partInit },
          {
            init: () => {
              throw new Error("own");
            },
          }
        ),
        LISTED
      ).init?.(ctx)
    ).rejects.toThrow("own");
    expect(partInit).not.toHaveBeenCalled();
  });
});

describe("what may not stand in a part", () => {
  const stored: [string, Record<string, unknown>, string][] = [
    ["a collection", { collections: [{ slug: "notes" }] }, '"notes"'],
    ["a Single", { singles: [{ slug: "agenda" }] }, '"agenda"'],
    ["a field group", { fieldGroups: [{ slug: "seo" }] }, '"seo"'],
    [
      "fields on other content",
      { extend: [{ target: "posts", fields: [] }] },
      '"posts"',
    ],
    [
      "changes to other content",
      { transforms: [{ target: "posts" }] },
      '"posts"',
    ],
    [
      "a permission",
      { permissions: [{ action: "connect", resource: "apps" }] },
      '"connect apps"',
    ],
    ["a role", { roles: [{ slug: "guard", name: "Guard" }] }, '"guard"'],
    [
      "a grant to the Public role",
      { publicGrants: [{ collection: "posts", action: "read" }] },
      '"read posts"',
    ],
    ["a permission", { settingsPermission: "connect-apps" }, '"connect-apps"'],
    [
      "a schema hook",
      { schema: { extend: [() => {}] } },
      "contributes.schema.extend",
    ],
  ];

  it.each(stored)(
    "refuses %s, naming the plugin, the part and where it belongs",
    (kind, contributes, named) => {
      for (const consent of [NO_PLUGIN_CONSENT, LISTED]) {
        const error = refusal(() =>
          resolved(withPart({ contributes: contributes as never }), consent)
        );
        expect(error.logContext?.reason).toBe("invalid-allowed-part");
        const said = error.logMessage ?? "";
        expect(said).toContain(`Plugin "${NAME}"`);
        expect(said).toContain("whenAllowed.aiAppPasses");
        expect(said).toContain(kind);
        expect(said).toContain(named);
        expect(said).toContain("in the plugin itself, outside the part");
        expect(said).toContain("migrations");
      }
    }
  );

  it.each([
    "name",
    "version",
    "nextly",
    "dependsOn",
    "setup",
    "options",
    "onReady",
    "requires",
    "whenAllowed",
  ])("refuses `%s`, which core does not merge", key => {
    const error = refusal(() =>
      resolved(withPart({ [key]: () => ({}) } as never))
    );
    expect(error.logMessage).toContain(`brings \`${key}\``);
    expect(error.logMessage).toContain(NAME);
  });

  it.each(["admin", "settings", "operations", "emailTemplates", "madeUp"])(
    "refuses `contributes.%s`, which core does not merge",
    key => {
      const error = refusal(() =>
        resolved(withPart({ contributes: { [key]: [] } as never }))
      );
      expect(error.logMessage).toContain(`\`contributes.${key}\``);
      expect(error.logMessage).toContain("in the plugin itself");
    }
  );

  it.each<[string, PluginAllowedPart, string]>([
    ["states none", { init: () => {} }, "does not state"],
    [
      "switches it off",
      { capabilities: { auth: { aiAppPasses: false } } },
      "does not state",
    ],
    [
      "states another",
      { capabilities: { auth: { aiAppPasses: true, login: true } } },
      "capabilities.auth.login",
    ],
    [
      "states one the app never lists",
      {
        capabilities: {
          auth: { aiAppPasses: true },
          net: { outbound: ["a.io"] },
        },
      },
      "capabilities.net",
    ],
    [
      "lists its connections as no list",
      part({ contributes: { connections: {} as never } }),
      "contributes.connections` must be a list",
    ],
    [
      "takes another through a hook",
      part({
        contributes: { auth: { hooks: { determineUser: () => null } } },
      }),
      "determineUser",
    ],
  ])("refuses a part that %s", (_, broken, named) => {
    const error = refusal(() =>
      resolved(own({ whenAllowed: { aiAppPasses: broken } }))
    );
    expect(error.logContext?.reason).toBe("invalid-allowed-part");
    expect(error.logMessage).toContain(named);
  });

  it("refuses a key that is no listed capability, and what is no object", () => {
    for (const whenAllowed of [
      { outbound: part() },
      { aiAppPasses: null },
      { aiAppPasses: [] },
      null,
      { aiAppPasses: part({ contributes: { routes: {} } as never }) },
      { aiAppPasses: part({ contributes: { limits: [] } as never }) },
      { aiAppPasses: part({ contributes: { schema: [] } as never }) },
      { aiAppPasses: part({ init: "later" } as never) },
    ]) {
      expect(
        refusal(() => resolved(own({ whenAllowed: whenAllowed as never })))
          .logContext?.reason
      ).toBe("invalid-allowed-part");
    }
  });

  it("refuses a name the plugin itself uses, rather than replacing it", () => {
    const limits = { opens: { max: 1, windowSeconds: 60 } as never };
    const error = refusal(() =>
      declaredPluginsWithParts(
        [withPart({ contributes: { limits } }, { contributes: { limits } })],
        LISTED
      )
    );
    expect(error.logMessage).toContain('"opens"');
  });

  it("refuses tables in two places", () => {
    const schema = { prefix: "dr", tables: [], migrations: [] };
    for (const plugin of [
      withPart({ contributes: { schema } }, { contributes: { schema } }),
      withPart({ contributes: { schema } }, { schemaVersion: 1 }),
      own({
        whenAllowed: {
          aiAppPasses: part({ contributes: { schema } }),
          rawSql: {
            capabilities: { db: { rawSql: true } },
            contributes: { schema },
          },
        },
      }),
    ]) {
      expect(refusal(() => resolved(plugin)).logMessage).toContain(
        "in one place"
      );
    }
  });
});

describe("what is recorded of a part that is left out", () => {
  const tables = {
    schemaVersion: 1,
    contributes: {
      schema: {
        prefix: "dr",
        tables: [defineTable("apps", { id: col.id() } as never)],
        migrations: [MODULE],
      },
    },
  } satisfies Partial<PluginAllowedPart>;
  const [off] = declaredPluginsWithParts([withPart(tables)], NO_PLUGIN_CONSENT);

  it("is frozen and holds names alone", () => {
    const [state] = partStatesOf(off);
    expect(state).toEqual({
      part: "aiAppPasses",
      on: false,
      configLine: `auth: { aiAppPassPlugins: ["${NAME}"] }`,
      leftOutModules: ["0001_init"],
    });
    expect(Object.isFrozen(partStatesOf(off))).toBe(true);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state?.leftOutModules)).toBe(true);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
  });

  it("reaches the migrations as names, with no module to run", async () => {
    const args = await pluginMigrationArgs([off]);
    expect(args.pluginMigrationSets).toEqual([]);
    expect([...args.leftOutModules]).toEqual([[NAME, ["0001_init"]]]);
    const [on] = declaredPluginsWithParts([withPart(tables)], LISTED);
    expect((await pluginMigrationArgs([on])).leftOutModules.size).toBe(0);
  });

  it("survives a list that is resolved a second time", () => {
    const [again] = declaredPluginsWithParts([off], NO_PLUGIN_CONSENT);
    expect(partStatesOf(again)).toEqual(partStatesOf(off));
  });
});

describe("AI turned off", () => {
  it("keeps a listed plugin that needs AI quiet, its tables declared", async () => {
    const schema = {
      prefix: "dr",
      tables: [defineTable("apps", { id: col.id() } as never)],
    };
    const { config, grants } = await boot(
      [withPart({ contributes: { schema } }, { requires: { ai: "*" } })],
      LISTED,
      { ai: "off" }
    );
    expect(config.plugins[0].enabled).toBe(false);
    expect(config.plugins[0].contributes?.schema?.tables).toHaveLength(1);
    expect(grants.aiAppPasses).toEqual([]);
  });
});

describe("every reader of a plugin's definition", () => {
  // The handlers register what they count requests with.
  afterEach(() => container.clear());

  it("resolves plugins through the merge", () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
    const callers = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter(
        file =>
          file.endsWith(".ts") &&
          !file.includes("test") &&
          /(?<!function )\b(resolvePlugins|copyPluginDefinitions)\(/.test(
            readFileSync(path.join(root, file), "utf8")
          )
      )
      .map(file => file.split(path.sep).join("/"))
      .sort();
    // `resolve.ts` hands `resolvePlugins` a settled list in both its callers;
    // the copies in `plugin-consent.ts` are those a settled list is handed to
    // the transformers in.
    expect(callers).toEqual([
      "plugins/allowed-parts.ts",
      "plugins/plugin-consent.ts",
      "plugins/resolve.ts",
    ]);
  });

  it("shows `nextly plugins info` the part and the line that turns it on", () => {
    const info = (consent: PluginConsent) =>
      collectPluginInfo({} as NextlyServiceConfig, [withPart()], {
        coreVersion: CORE,
        consent,
      })[0];
    expect(info(NO_PLUGIN_CONSENT)).toMatchObject({
      routeCount: 1,
      manifest: { issuesAiAppPasses: false },
      parts: [
        {
          name: "aiAppPasses",
          on: false,
          configLine: `auth: { aiAppPassPlugins: ["${NAME}"] }`,
          needsMigrate: false,
        },
      ],
    });
    expect(info(LISTED)).toMatchObject({
      routeCount: 2,
      manifest: { issuesAiAppPasses: true },
      parts: [{ name: "aiAppPasses", on: true }],
    });
  });

  it("finds a listed part's route before any boot, and keeps the stored config as written", () => {
    const written = [definePlugin(withPart())];
    const config = (aiAppPassPlugins: string[]) =>
      ({ plugins: written, auth: { aiAppPassPlugins } }) as never;
    createDynamicHandlers({ config: config([NAME]) });
    expect(paths(getHandlerConfig()!.plugins![0])).toEqual([
      "/status",
      "/sign-in",
    ]);
    createDynamicHandlers({ config: config([]) });
    expect(paths(getHandlerConfig()!.plugins![0])).toEqual(["/status"]);
    expect("whenAllowed" in written[0]).toBe(true);
  });

  it("finds a part's route that declares no access, for the plugin's own suite", () => {
    const { public: _open, ...bare } = route("/sign-in");
    expect(undeclaredPluginRoutes(withPart())).toEqual([]);
    expect(
      undeclaredPluginRoutes(withPart({ contributes: { routes: [bare] } }))
    ).toEqual(["GET /sign-in"]);
  });

  it("takes a part whose value is undefined as one that isn't declared", () => {
    const plugin = own({ whenAllowed: { login: undefined } });
    expect(undeclaredPluginRoutes(plugin)).toEqual([]);
    expect(partStatesOf(resolved(plugin))).toEqual([]);
    const { public: _open, ...bare } = route("/sign-in");
    const beside = own({
      whenAllowed: {
        login: undefined,
        aiAppPasses: part({ contributes: { routes: [bare] } }),
      },
    });
    expect(undeclaredPluginRoutes(beside)).toEqual(["GET /sign-in"]);
  });

  it("is handed the app's own list where no plugin has a part", () => {
    const plugins = [own()];
    expect(pluginsBeforeBoot(plugins, NO_PLUGIN_CONSENT)).toBe(plugins);
  });
});
