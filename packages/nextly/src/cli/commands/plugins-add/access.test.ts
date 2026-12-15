/**
 * What a plugin may access, in the words the plan shows: one test per kind
 * of access a declaration names (the content it reads and writes, each kind
 * of content it names, the public addresses and admin screens it adds, the
 * hosts it calls, the secrets it keeps, and the two that need the app's own
 * line), and the line the app adds for each of those two, read from the
 * consent check the site starts with.
 */
import { describe, expect, it } from "vitest";

import {
  NO_PLUGIN_CONSENT,
  assertPluginConsent,
  pluginConsentFromConfig,
} from "../../../plugins/plugin-consent";

import {
  accessWords,
  consentLines,
  consentNeeded,
  NO_DECLARATION_WORDS,
} from "./access";

describe("accessWords", () => {
  it("words the content it reads", () => {
    expect(accessWords({ access: { content: { reads: ["posts"] } } })).toEqual([
      "reads posts",
    ]);
  });

  it("words the content it writes", () => {
    expect(
      accessWords({ access: { content: { writes: ["posts", "pages"] } } })
    ).toEqual(["writes posts and pages"]);
  });

  it("words every collection, every single, and every one of both but some", () => {
    expect(
      accessWords({
        access: {
          content: {
            reads: [{ every: ["collection"] }],
            writes: [{ every: ["single"] }],
          },
        },
      })
    ).toEqual(["reads every collection", "writes every single"]);
    expect(
      accessWords({
        access: {
          content: {
            reads: [
              { every: ["collection", "single"], except: ["users", "media"] },
            ],
          },
        },
      })
    ).toEqual(["reads every collection and single, except users and media"]);
  });

  it("words the public addresses it adds to the site", () => {
    expect(
      accessWords({
        access: { publicAddresses: ["/sitemap.xml", "/robots.txt"] },
      })
    ).toEqual(["adds /sitemap.xml and /robots.txt"]);
  });

  it("words the admin screens it adds", () => {
    expect(
      accessWords({
        admin: { pages: [{ path: "overview" }, { path: "reports/monthly" }] },
      })
    ).toEqual(["adds the admin screens overview and reports/monthly"]);
    expect(accessWords({ admin: { pages: [{ path: "overview" }] } })).toEqual([
      "adds the admin screen overview",
    ]);
  });

  it("words the outside hosts it calls", () => {
    expect(
      accessWords({ access: { outbound: ["api.example.com", "*.cdn.net"] } })
    ).toEqual(["calls api.example.com and *.cdn.net"]);
  });

  it("words the secrets it keeps", () => {
    expect(accessWords({ access: { secrets: ["apiKey"] } })).toEqual([
      "keeps secrets: apiKey",
    ]);
  });

  it("words direct database access and deciding who is signed in", () => {
    expect(accessWords({ access: { rawSql: true } })).toEqual([
      "reaches the database directly",
    ]);
    expect(accessWords({ access: { login: true } })).toEqual([
      "decides who is signed in",
    ]);
  });

  it("words every kind at once, in the plan's order", () => {
    expect(
      accessWords({
        access: {
          content: {
            reads: [{ every: ["collection", "single"], except: ["users"] }],
            writes: ["posts"],
          },
          publicAddresses: ["/sitemap.xml"],
          outbound: ["api.example.com"],
          secrets: ["apiKey"],
          rawSql: true,
          login: true,
        },
        admin: { pages: [{ path: "overview" }] },
      })
    ).toEqual([
      "reads every collection and single, except users",
      "writes posts",
      "adds /sitemap.xml",
      "adds the admin screen overview",
      "calls api.example.com",
      "keeps secrets: apiKey",
      "reaches the database directly",
      "decides who is signed in",
    ]);
  });

  it("says so when a declaration names no access, and when there is no declaration", () => {
    expect(accessWords({})).toEqual(["declares no access beyond its own data"]);
    expect(accessWords({ access: { rawSql: false, login: false } })).toEqual([
      "declares no access beyond its own data",
    ]);
    expect(accessWords(undefined)).toEqual([NO_DECLARATION_WORDS]);
    expect(NO_DECLARATION_WORDS).toBe("does not declare what it may access");
  });
});

describe("consentNeeded", () => {
  it("names each kind a declaration asks for that the app does not list the plugin for", () => {
    const declaration = { access: { rawSql: true, login: true } };
    expect(consentNeeded(declaration, "@acme/p", NO_PLUGIN_CONSENT)).toEqual([
      "rawSql",
      "login",
    ]);
    expect(
      consentNeeded(
        declaration,
        "@acme/p",
        pluginConsentFromConfig({ db: { rawSqlPlugins: ["@acme/p"] } })
      )
    ).toEqual(["login"]);
    expect(
      consentNeeded(
        declaration,
        "@acme/p",
        pluginConsentFromConfig({
          db: { rawSqlPlugins: ["@acme/p"] },
          auth: { loginPlugins: ["@acme/p"] },
        })
      )
    ).toEqual([]);
  });

  it("names nothing for a declaration that asks for neither, or none", () => {
    expect(
      consentNeeded(
        { access: { outbound: ["api.example.com"] } },
        "@acme/p",
        NO_PLUGIN_CONSENT
      )
    ).toEqual([]);
    expect(consentNeeded(undefined, "@acme/p", NO_PLUGIN_CONSENT)).toEqual([]);
  });
});

describe("consentLines", () => {
  /** The line the site's own start refusal names, for a plugin asking for `capabilities`. */
  const lineTheStartNames = (
    capabilities: { db?: { rawSql: boolean }; auth?: { login: boolean } },
    consent = NO_PLUGIN_CONSENT
  ): unknown => {
    try {
      assertPluginConsent(
        [{ name: "@acme/p", version: "1.0.0", nextly: "*", capabilities }],
        consent
      );
    } catch (error) {
      return (error as { logContext?: { configLine?: unknown } }).logContext
        ?.configLine;
    }
    return undefined;
  };

  it("is the line the site's start refusal names, for direct database access", () => {
    const [line] = consentLines(["rawSql"], "@acme/p", NO_PLUGIN_CONSENT);
    expect(line).toBe('db: { rawSqlPlugins: ["@acme/p"] }');
    expect(line).toBe(lineTheStartNames({ db: { rawSql: true } }));
  });

  it("is the line the site's start refusal names, for deciding who is signed in", () => {
    const [line] = consentLines(["login"], "@acme/p", NO_PLUGIN_CONSENT);
    expect(line).toBe('auth: { loginPlugins: ["@acme/p"] }');
    expect(line).toBe(lineTheStartNames({ auth: { login: true } }));
  });

  it("keeps the names the app lists already, so pasting the line loses none", () => {
    const consent = pluginConsentFromConfig({
      db: { rawSqlPlugins: ["@acme/other"] },
    });
    expect(consentLines(["rawSql", "login"], "@acme/p", consent)).toEqual([
      'db: { rawSqlPlugins: ["@acme/other", "@acme/p"] }',
      'auth: { loginPlugins: ["@acme/p"] }',
    ]);
  });
});
