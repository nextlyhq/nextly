import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { iconsTheAdminCannotDraw } from "@nextlyhq/plugin-sdk/testing/admin";

import { AI_APPS_PAGE, CONSENT_PAGE } from "../admin/contract";
import { BLOCKS_AUDIT, blockedAppsRoutes } from "../blocks/routes";
import { CALL_LIMIT_RULES } from "../limits/call-limits";
import { APPS_AUDIT, appsByHandRoutes } from "../oauth/apps-by-hand";
import { FORGET_SCHEDULE, forgetJob } from "../oauth/document-rows";
import { CLIENT_DOCUMENT_LIMIT_RULES } from "../oauth/registry";
import { SIGN_IN_AUDIT } from "../oauth/sign-in/audit";
import { signInRoutes } from "../oauth/sign-in/routes";
import { TOKEN_LIMIT_RULES } from "../oauth/sign-in/token-limits";
import { buildMcpPlugin, mcpPlugin } from "../plugin";
import { mcpSchema, mcpSchemaPlugin } from "../schema/definition";

import { EVERY_PART } from "./oauth/every-part";

const require = createRequire(import.meta.url);
const manifest = require("../../package.json") as {
  name: string;
  version: string;
  description: string;
};

/**
 * What a published-but-inert package has to be true about.
 *
 * The risk of shipping a skeleton is that "it does nothing yet" is a claim
 * nobody checks, and the release that starts doing something does it to every
 * install at once. These hold the claim to the contributions themselves.
 */
describe("the plugin is published and inert", () => {
  it("declares the name the package publishes under", () => {
    // Two strings that must agree and live in different files. Drifted, the
    // admin lists a plugin under a name nothing installs.
    expect(mcpPlugin().name).toBe(manifest.name);
  });

  it("declares the version the package ships, not a copied one", () => {
    expect(mcpPlugin().version).toBe(manifest.version);
  });

  it("contributes nothing while it is off, so installing it changes nothing", () => {
    // The property the README states. Asserted over the WHOLE definition rather
    // than over a list of keys someone remembered: a contribution added in a
    // later change fails here, which is where the decision to start serving
    // should be made deliberately.
    const definition = mcpPlugin() as Record<string, unknown>;
    const contributing = [
      // The key every contribution actually travels under. Listing only the
      // individual kinds leaves the one that carries them, so a plugin that
      // began serving an endpoint would satisfy the whole list.
      "contributes",
      "routes",
      "fields",
      "collections",
      "singles",
      "permissions",
      "hooks",
      "components",
      "migrations",
      "jobs",
      "widgets",
      "blocks",
      "contributions",
      "init",
    ].filter(key => definition[key] !== undefined);

    expect(contributing).toEqual([]);
  });

  it("names the keys it DOES carry, so the check above cannot go vacuous", () => {
    // The control. The assertion above passes perfectly against a definition
    // that is empty for the wrong reason — a renamed factory, a builder that
    // returned nothing — and it would go on passing while the plugin stopped
    // being a plugin at all. This is what separates inert from absent.
    expect(Object.keys(mcpPlugin()).sort()).toEqual([
      "admin",
      "author",
      // A contract field, not a contribution: it says whether this plugin
      // runs, not what it adds.
      "enabled",
      "homepage",
      "license",
      "name",
      "nextly",
      // Attached by `definePlugin` to every plugin: it lets an integrator move
      // a contributed collection to a slug of their own. Part of the contract
      // rather than something this plugin contributes, and it is listed here
      // because the assertion is over the WHOLE key set.
      "rename",
      "repository",
      "version",
    ]);
  });

  it("is off unless an operator turns it on", () => {
    // Asserted on `enabled` itself. Reading the name instead passes for a
    // definition that resolved the option and dropped it, and core reads an
    // OMITTED `enabled` as ENABLED — so the assertion that looks like it
    // covers the default is the one that cannot see it being wrong.
    expect(mcpPlugin().enabled).toBe(false);
    expect(mcpPlugin({}).enabled).toBe(false);
    expect(mcpPlugin({ enabled: false }).enabled).toBe(false);
  });

  it("is on when an operator asks for it, which is what makes off a choice", () => {
    // The control. `enabled: false` on every path satisfies the case above and
    // would leave the option inert once the transport lands.
    expect(mcpPlugin({ enabled: true }).enabled).toBe(true);
  });

  it("serves the endpoint only once an operator turns it on", () => {
    // The other half of the case above, and the one that matters now that
    // there is something to serve. `enabled` reads as a flag either way; what
    // decides whether an install answers on the protocol is whether the route
    // exists at all.
    expect(mcpPlugin().contributes).toBeUndefined();
    // The endpoint's three methods, and nothing beside them.
    const { contributes } = mcpPlugin({ enabled: true });
    expect(contributes?.routes?.map(route => route.path)).toEqual([
      "/mcp",
      "/mcp",
      "/mcp",
    ]);
  });

  it("asks nothing of a site for AI apps while no sign-in is served", () => {
    // Over the whole of what the endpoint alone contributes, so a table, a
    // version to be behind of, an audit kind or a limit added to it fails here.
    const on = mcpPlugin({ enabled: true });
    expect(on.schemaVersion).toBeUndefined();
    expect(on.whenAllowed).toBeUndefined();
    expect(Object.keys(on.contributes ?? {})).toEqual(["routes", "limits"]);
    expect(on.contributes?.limits).toEqual(CALL_LIMIT_RULES);
    // A site must list a plugin that asks for AI-app passes before it starts.
    expect(on.capabilities).toBeUndefined();
    expect(on.init).toBeUndefined();
  });

  it("asks nothing of a site that doesn't list it, sign-in's parts in the package or not", () => {
    // What core gives an unlisted site is the definition without the part.
    const { whenAllowed, ...unlisted } = buildMcpPlugin(
      { enabled: true },
      EVERY_PART
    );
    expect(Object.keys(whenAllowed ?? {})).toEqual(["aiAppPasses"]);
    expect(unlisted.capabilities).toBeUndefined();
    expect(unlisted.schemaVersion).toBeUndefined();
    expect(unlisted.init).toBeUndefined();
    // The endpoint's own three, and the one each page of the admin asks first.
    expect(unlisted.contributes?.routes?.map(route => route.path)).toEqual([
      "/mcp",
      "/mcp",
      "/mcp",
      "/mcp/oauth/request",
      "/ai-apps-page",
    ]);
    // The admin is the same either way, so its pages are built once: the page
    // a person allows an app on, which only an app's request opens, and the
    // page in Settings, which every reader is offered.
    expect(Object.keys(unlisted.contributes ?? {})).toEqual([
      "routes",
      "limits",
      "admin",
    ]);
    // What the endpoint counts its callers by, and none of sign-in's.
    expect(unlisted.contributes?.limits).toEqual(CALL_LIMIT_RULES);
    expect(unlisted.contributes?.admin).toEqual({
      settingsGroups: [{ id: "ai", label: "AI", after: "people" }],
      settingsPages: [{ ...AI_APPS_PAGE, group: "ai" }],
      pages: [
        {
          ...CONSENT_PAGE,
          section: "none",
          frame: "solo",
          forbidsFraming: true,
        },
      ],
      clientConfig: { endpoint: "/mcp" },
    });
  });

  it("brings all that AI apps need in one part, and nothing of it while the endpoint is off", () => {
    // Read from where each part is defined, so one added there and forgotten
    // in the plugin fails.
    const on =
      buildMcpPlugin({ enabled: true }, EVERY_PART).whenAllowed?.aiAppPasses ??
      {};
    expect(on.capabilities).toEqual({ auth: { aiAppPasses: true } });
    expect(on.init).toBeTypeOf("function");
    expect(on.schemaVersion).toBe(mcpSchemaPlugin.schemaVersion);
    expect(on.contributes?.schema).toBe(mcpSchema);
    expect(on.contributes?.jobs?.map(job => job.slug)).toEqual([
      forgetJob(() => null).slug,
    ]);
    expect(on.contributes?.schedules).toEqual([FORGET_SCHEDULE]);
    expect(on.contributes?.connections).toMatchObject([
      {
        name: "ai-apps",
        title: "Connected by web address",
        about: expect.stringContaining("MCP plugin"),
        kinds: { app: { one: "AI app", many: "AI apps" } },
      },
    ]);
    expect(on.contributes?.limits).toEqual({
      ...CALL_LIMIT_RULES,
      ...CLIENT_DOCUMENT_LIMIT_RULES,
      ...TOKEN_LIMIT_RULES,
    });
    expect(on.contributes?.audit?.kinds).toEqual([
      ...APPS_AUDIT.kinds,
      ...SIGN_IN_AUDIT.kinds,
      ...BLOCKS_AUDIT.kinds,
    ]);
    const places = (routes: { method: string; path: string }[] = []) =>
      routes.map(({ method, path }) => `${method} ${path}`);
    const serving = {
      parts: EVERY_PART,
      allowedHosts: [],
      address: () => null,
    };
    expect(places(on.contributes?.routes)).toEqual([
      ...places(
        appsByHandRoutes("/mcp", {
          endConnections: async () => {},
          isOnSite: () => false,
        })
      ),
      ...places(signInRoutes("/mcp", serving)),
      ...places(blockedAppsRoutes("/mcp", serving)),
    ]);

    // The endpoint takes apps' passes with sign-in alone, on every method.
    const doors = (from: ReturnType<typeof mcpPlugin>) =>
      (from.contributes?.routes ?? [])
        .filter(route => route.path === "/mcp")
        .map(route => route.acceptsPass?.actsOnlyThroughAgent);
    expect(doors(buildMcpPlugin({ enabled: true }, EVERY_PART))).toEqual([
      true,
      true,
      true,
    ]);
    expect(doors(mcpPlugin({ enabled: true }))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);

    // One part short is as good as none: the same definition as shipped.
    const { fetchDocument: _missing, ...short } = EVERY_PART;
    const without = buildMcpPlugin({ enabled: true }, short);
    expect(without.whenAllowed).toBeUndefined();
    expect(Object.keys(without.contributes ?? {})).toEqual([
      "routes",
      "limits",
    ]);
    expect(places(without.contributes?.routes)).toEqual(
      places(mcpPlugin({ enabled: true }).contributes?.routes)
    );

    const off = buildMcpPlugin({}, EVERY_PART);
    expect(off.whenAllowed).toBeUndefined();
    expect(off.contributes).toBeUndefined();
  });

  it("reports as disabled through the rule core actually applies", () => {
    // Core decides with `plugin.enabled !== false`, so a definition that omits
    // the field reports as ENABLED. That is the shape this package must not
    // ship, and asserting the boolean alone does not say so.
    const asCoreReads = (p: { enabled?: boolean }) => p.enabled !== false;

    expect(asCoreReads(mcpPlugin())).toBe(false);
    expect(asCoreReads(mcpPlugin({ enabled: true }))).toBe(true);
  });
});

/**
 * Which paths may name the endpoint, decided while the config is being written.
 *
 * The refusal exists to catch a path that addresses more than one URL, because
 * an endpoint reachable at many addresses is not the one address an operator
 * published. What decides that is the matcher's grammar, so what this suite
 * really holds is that the two agree: a rule stricter than the matcher refuses
 * a path that would have worked, and a rule looser than it mounts a pattern.
 */
describe("the endpoint path names one address", () => {
  const pathsOf = (path?: string) =>
    (mcpPlugin({ enabled: true, path }).contributes?.routes ?? []).map(
      route => route.path
    );

  it("serves the path it was given, so accepting one is not accepting nothing", () => {
    // Without this every acceptance below is equally satisfied by a validation
    // that returns and a plugin that then routes somewhere else entirely.
    expect(pathsOf("/agents/mcp")).toEqual([
      "/agents/mcp",
      "/agents/mcp",
      "/agents/mcp",
    ]);
  });

  it("defaults to `/mcp` when an operator names none", () => {
    expect(pathsOf()).toEqual(["/mcp", "/mcp", "/mcp"]);
  });

  it("accepts a colon inside a segment, which addresses one URL", () => {
    // A capture is a SEGMENT beginning with `:`, so `mcp:v1` is a literal and
    // the matcher will route exactly one request to it. Refusing the character
    // wherever it appeared made this validation stricter than the matcher it
    // validates for, which refuses a path that works.
    expect(pathsOf("/mcp:v1")).toEqual(["/mcp:v1", "/mcp:v1", "/mcp:v1"]);
  });

  it("still refuses a segment that IS a capture", () => {
    // The control on the case above, and the reason the check exists. Both
    // strings contain a colon; only these two make the endpoint answer at every
    // path of that shape, which is the misconfiguration worth catching early.
    expect(() => mcpPlugin({ path: "/mcp/:id" })).toThrow(/:param/);
    expect(() => mcpPlugin({ path: "/:mcp" })).toThrow(/:param/);
  });

  it("refuses a path that is not one under the mount", () => {
    // The remaining shapes, each named by what it is rather than by a shared
    // "invalid": the message is the whole remedy for an error raised while the
    // developer's own config is being evaluated.
    expect(() => mcpPlugin({ path: "mcp" })).toThrow(/must start with/);
    expect(() => mcpPlugin({ path: "/mcp/" })).toThrow(/must not end with/);
    expect(() => mcpPlugin({ path: "/" })).toThrow(/not the mount itself/);
  });

  it("refuses before the plugin exists, not when a request arrives", () => {
    // Where the refusal lands is the point of doing it here at all. Raised on
    // construction, an operator sees it on the first boot; deferred, they see a
    // 404 and have nothing to connect it to.
    expect(() => mcpPlugin({ enabled: false, path: "/mcp/:id" })).toThrow();
  });
});

describe("where the site serves Nextly", () => {
  it.each(["/admin/api", "/admin/nextly/api"])("takes %s", apiRoute => {
    expect(() => mcpPlugin({ apiRoute })).not.toThrow();
  });

  it.each([
    // Outside the admin the browser sends no session, so nobody could allow
    // an app.
    ["/api", /inside `\/admin`/],
    ["/admin", /inside `\/admin`/],
    ["/adminx/api", /inside `\/admin`/],
    ["/admin/api/", /plain path/],
    ["/admin//api", /plain path/],
    ["/admin/../api", /plain path/],
  ])("refuses %s, naming why", (apiRoute, why) => {
    expect(() => mcpPlugin({ apiRoute })).toThrow(why);
  });
});

/**
 * What the plugin tells an operator it can change, where an operator reads it: the admin's
 * plugin list and the package's own description.
 *
 * Both once said the plugin was read-only. With a tool that writes, that sentence is the one an
 * operator would rely on when deciding to turn the endpoint on, so it must name the write and
 * what stays out of an agent's reach.
 */
describe("the plugin says what an agent may change", () => {
  const descriptions = () => [
    ["admin", mcpPlugin().admin?.description ?? ""],
    ["package", manifest.description],
  ];

  it.each(descriptions())(
    "the %s description names the one tool that writes, and no longer claims read-only",
    (_where, description) => {
      expect(description).not.toMatch(/read-only/i);
      expect(description).toContain("submit for review");
      expect(description).toMatch(/approves/);
      expect(description).toMatch(/publishes/);
    }
  );
});

describe("the plugin's face in the admin", () => {
  it("declares its own icon, so the admin draws it rather than a generic package", () => {
    // Without a declared icon the plugins list and the plugin's page fall back
    // to a generic glyph. `Bot` is the glyph the admin already draws for an
    // agent.
    expect(mcpPlugin().admin?.appearance?.icon).toBe("Bot");
    expect(iconsTheAdminCannotDraw(mcpPlugin())).toEqual([]);
  });

  it("gives its page in Settings an icon the admin can draw", () => {
    const plugin = buildMcpPlugin({ enabled: true }, EVERY_PART);
    expect(plugin.contributes?.admin?.settingsPages?.[0]?.icon).toBe("Plug");
    expect(iconsTheAdminCannotDraw(plugin)).toEqual([]);
  });
});
