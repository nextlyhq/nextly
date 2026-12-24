/**
 * Comparing a declaration with the plugin's own definition: one case per kind
 * of difference, each made by changing one side of a pair that agrees, so a
 * case fails only when the comparison stops seeing that one difference.
 */
import { describe, expect, it } from "vitest";

import { col, defineTable } from "../../domains/schema/extension/dsl";
import { definePlugin, type PluginDefinition } from "../plugin-context";

import { comparePluginPackageDeclaration } from "./compare";
import type { PluginPackageDeclaration } from "./format";

/** A definition that has one of everything the comparison reads. */
function definition(
  overrides: Partial<PluginDefinition> = {}
): PluginDefinition {
  return definePlugin({
    name: "@acme/seo",
    version: "1.0.0",
    nextly: "^0.0.2-alpha.81",
    dependsOn: { "@acme/forms": "^2.0.0" },
    optionalDependsOn: { "@acme/media-tools": ">=1.0.0" },
    capabilities: {
      net: { outbound: ["api.example.com"] },
      secrets: ["apiKey"],
    },
    contributes: {
      schema: {
        tables: [defineTable("seo_redirects", { id: col.id() })],
      },
      collections: [{ slug: "redirects", fields: [] }],
      singles: [{ slug: "seo-settings", fields: [] }],
      extend: [
        { target: "posts", fields: [] },
        {
          target: { every: ["single", "collection"], except: ["users"] },
          fields: [],
        },
      ],
    },
    onInstall: () => {},
    ...overrides,
  });
}

/** The declaration that agrees with {@link definition}. */
function declaration(
  overrides: Partial<PluginPackageDeclaration> = {}
): PluginPackageDeclaration {
  return {
    format: 1,
    core: "^0.0.2-alpha.81",
    databases: ["postgresql", "mysql", "sqlite"],
    plugins: {
      requires: { "@acme/forms": "^2.0.0" },
      worksWith: { "@acme/media-tools": ">=1.0.0" },
    },
    access: { outbound: ["api.example.com"], secrets: ["apiKey"] },
    tables: ["seo_redirects"],
    collections: ["redirects"],
    singles: ["seo-settings"],
    extends: ["posts", { every: ["collection", "single"], except: ["users"] }],
    steps: { install: true, uninstall: false },
    ...overrides,
  };
}

describe("comparing a declaration with the plugin's definition", () => {
  it("finds nothing when they agree", () => {
    // The positive control every case below changes one side of.
    expect(
      comparePluginPackageDeclaration(declaration(), definition())
    ).toEqual([]);
  });

  it.each<
    [
      string,
      Partial<PluginPackageDeclaration>,
      Partial<PluginDefinition>,
      string,
      RegExp,
    ]
  >([
    [
      "a different Nextly range",
      { core: "^1.0.0" },
      {},
      "core",
      /"\^1\.0\.0".*"\^0\.0\.2-alpha\.81"/,
    ],
    [
      "a required plugin only the definition names",
      { plugins: { worksWith: { "@acme/media-tools": ">=1.0.0" } } },
      {},
      "requires",
      /definition has the required plugin "@acme\/forms"/,
    ],
    [
      "a required plugin's range",
      {
        plugins: {
          requires: { "@acme/forms": "^3.0.0" },
          worksWith: { "@acme/media-tools": ">=1.0.0" },
        },
      },
      {},
      "requires",
      /"@acme\/forms" the range "\^3\.0\.0".*"\^2\.0\.0"/,
    ],
    [
      "a plugin it works with only the declaration names",
      {},
      { optionalDependsOn: {} },
      "works-with",
      /declaration lists the plugin it works with "@acme\/media-tools"/,
    ],
    [
      "an outbound host only the definition calls",
      { access: { secrets: ["apiKey"] } },
      {},
      "access",
      /outbound host "api\.example\.com", which the declaration does not list/,
    ],
    [
      "an outbound time limit only the definition raises",
      {},
      {
        capabilities: {
          net: { outbound: ["api.example.com"], timeoutSeconds: 120 },
          secrets: ["apiKey"],
        },
      },
      "access",
      /definition gives each outbound request 120 seconds \(capabilities\.net\.timeoutSeconds\), and the declaration's access gives it 30/,
    ],
    [
      "an outbound time limit only the declaration raises",
      {
        access: {
          outbound: ["api.example.com"],
          secrets: ["apiKey"],
          timeoutSeconds: 120,
        },
      },
      {},
      "access",
      /definition gives each outbound request 30 seconds \(capabilities\.net\.timeoutSeconds\), and the declaration's access gives it 120/,
    ],
    [
      "a secret only the declaration keeps",
      {
        access: { outbound: ["api.example.com"], secrets: ["apiKey", "token"] },
      },
      {},
      "access",
      /secret setting "token", which the plugin's definition does not have/,
    ],
    [
      "raw SQL the declaration leaves out",
      {},
      {
        capabilities: {
          net: { outbound: ["api.example.com"] },
          secrets: ["apiKey"],
          db: { rawSql: true },
        },
      },
      "access",
      /runs raw SQL/,
    ],
    [
      "deciding who is signed in, through a determineUser hook",
      {},
      {
        contributes: {
          ...definition().contributes,
          auth: { hooks: { determineUser: () => null } },
        },
      },
      "access",
      /decides who is signed in/,
    ],
    [
      "a login the declaration claims and the definition lacks",
      {
        access: {
          outbound: ["api.example.com"],
          secrets: ["apiKey"],
          login: true,
        },
      },
      {},
      "access",
      /declaration's access says the plugin decides who is signed in/,
    ],
    [
      "a table only the declaration lists",
      { tables: ["seo_redirects", "seo_logs"] },
      {},
      "tables",
      /table "seo_logs", which the plugin's definition does not have/,
    ],
    [
      "a collection only the definition adds",
      { collections: [] },
      {},
      "collections",
      /collection "redirects", which the declaration does not list/,
    ],
    [
      "a Single only the declaration lists",
      { singles: ["seo-settings", "robots"] },
      {},
      "singles",
      /Single "robots"/,
    ],
    [
      "an extended content type only the definition extends",
      { extends: [{ every: ["collection", "single"], except: ["users"] }] },
      {},
      "extends",
      /extended content type "posts", which the declaration does not list/,
    ],
    [
      "an install step the declaration leaves out",
      { steps: { install: false, uninstall: false } },
      {},
      "steps",
      /has an install step \(onInstall\)/,
    ],
    [
      "an uninstall step the definition lacks",
      { steps: { install: true, uninstall: true } },
      {},
      "steps",
      /steps\.uninstall says .* no onUninstall/,
    ],
    [
      "a command the definition does not register",
      { commands: ["seo.audit"] },
      {},
      "commands",
      /command "seo\.audit", which the plugin's definition does not have/,
    ],
    [
      "an agent tool the definition does not register",
      { agentTools: ["seo.suggest-title"] },
      {},
      "agent-tools",
      /agent tool "seo\.suggest-title"/,
    ],
  ])("names %s", (_, declared, defined, kind, message) => {
    const differences = comparePluginPackageDeclaration(
      declaration(declared),
      definition(defined)
    );
    expect(differences).toHaveLength(1);
    expect(differences[0]?.kind).toBe(kind);
    expect(differences[0]?.message).toMatch(message);
  });

  it("names a scope of extended types that excepts different types on each side", () => {
    // A scope is one target: a different exception is the definition's scope
    // missing from the declaration and the declaration's absent from the
    // definition, with the kinds in either order reading the same.
    expect(
      comparePluginPackageDeclaration(
        declaration({
          extends: [
            "posts",
            { every: ["collection", "single"], except: ["media"] },
          ],
        }),
        definition()
      )
    ).toEqual([
      {
        kind: "extends",
        direction: "more",
        message:
          'The plugin\'s definition has the extended content type "every collection and single except users", which the declaration does not list.',
      },
      {
        kind: "extends",
        direction: "less",
        message:
          'The declaration lists the extended content type "every collection and single except media", which the plugin\'s definition does not have.',
      },
    ]);
  });

  it("says which way the code differs: a host it reaches beyond the declaration is more, one declared and unreached is less", () => {
    const reaching = (hosts: string[], timeoutSeconds?: number) =>
      definition({
        capabilities: {
          net: {
            outbound: hosts,
            ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
          },
        },
      });
    const declared = declaration({
      access: { outbound: ["api.example.com"], timeoutSeconds: 60 },
    });
    const directions = (found: { kind: string; direction: string }[]) =>
      found.map(each => `${each.kind}:${each.direction}`);
    expect(
      directions(
        comparePluginPackageDeclaration(
          declared,
          reaching(["api.example.com", "evil.example"], 60)
        )
      )
    ).toEqual(["access:more"]);
    expect(
      directions(comparePluginPackageDeclaration(declared, reaching([])))
    ).toEqual(["access:less", "access:less"]);
    // A longer time limit holds a request open longer; a shorter one less.
    expect(
      directions(
        comparePluginPackageDeclaration(
          declared,
          reaching(["api.example.com"], 120)
        )
      )
    ).toEqual(["access:more"]);
    expect(
      directions(
        comparePluginPackageDeclaration(
          declared,
          reaching(["api.example.com"], 10)
        )
      )
    ).toEqual(["access:less"]);
  });

  describe("outbound hosts, judged as the runtime matches them", () => {
    /** The access differences between declared hosts and the hosts the definition calls. */
    const hostsDiffer = (declared: string[], defined: string[]) =>
      comparePluginPackageDeclaration(
        declaration({ access: { outbound: declared } }),
        definition({ capabilities: { net: { outbound: defined } } })
      ).map(each => ({ direction: each.direction, message: each.message }));

    it("a host under a declared wildcard is less", () => {
      expect(hostsDiffer(["*.example.com"], ["api.example.com"])).toEqual([
        {
          direction: "less",
          message:
            'The plugin\'s definition has the outbound host "api.example.com", which the declaration allows without naming it.',
        },
      ]);
    });

    it("a host no declared entry allows is more, a declared wildcard's port included", () => {
      expect(
        hostsDiffer(
          ["*.example.com"],
          ["api.example.com", "evil.example", "api.example.com:8443"]
        )
      ).toEqual([
        {
          direction: "more",
          message:
            'The plugin\'s definition has the outbound host "evil.example" and "api.example.com:8443", which the declaration does not list.',
        },
        {
          direction: "less",
          message:
            'The plugin\'s definition has the outbound host "api.example.com", which the declaration allows without naming it.',
        },
      ]);
    });

    it("a wider pattern than the declared exact host is more", () => {
      expect(hostsDiffer(["api.example.com"], ["*.example.com"])).toEqual([
        {
          direction: "more",
          message:
            'The plugin\'s definition has the outbound host "*.example.com", which the declaration does not list.',
        },
        {
          direction: "less",
          message:
            'The declaration lists the outbound host "api.example.com", which the plugin\'s definition does not have.',
        },
      ]);
    });
  });

  it("finds nothing when both sides give the same raised time limit, or one spells out the default", () => {
    const raised = definition({
      capabilities: {
        net: { outbound: ["api.example.com"], timeoutSeconds: 120 },
        secrets: ["apiKey"],
      },
    });
    const access = { outbound: ["api.example.com"], secrets: ["apiKey"] };
    expect(
      comparePluginPackageDeclaration(
        declaration({ access: { ...access, timeoutSeconds: 120 } }),
        raised
      )
    ).toEqual([]);
    expect(
      comparePluginPackageDeclaration(
        declaration({ access: { ...access, timeoutSeconds: 30 } }),
        definition()
      )
    ).toEqual([]);
  });

  it("says a definition with no net has no outbound access, rather than a limit", () => {
    const noNet = definition({ capabilities: { secrets: ["apiKey"] } });
    expect(
      comparePluginPackageDeclaration(
        declaration({ access: { secrets: ["apiKey"], timeoutSeconds: 120 } }),
        noNet
      )
    ).toEqual([
      {
        kind: "access",
        direction: "less",
        message:
          "The declaration's access gives each outbound request 120 seconds, and the plugin's definition has no outbound access (capabilities.net).",
      },
    ]);
    // The control: neither side names a limit, so there is nothing to claim.
    expect(
      comparePluginPackageDeclaration(
        declaration({ access: { secrets: ["apiKey"] } }),
        noNet
      )
    ).toEqual([]);
  });

  it("names a range for a plugin it works with that differs", () => {
    expect(
      comparePluginPackageDeclaration(
        declaration(),
        definition({ optionalDependsOn: { "@acme/media-tools": "^2.0.0" } })
      )
    ).toEqual([
      {
        kind: "works-with",
        direction: "other",
        message:
          'The declaration\'s plugins.worksWith gives "@acme/media-tools" the range ">=1.0.0", and the definition\'s optionalDependsOn gives it "^2.0.0".',
      },
    ]);
  });

  it("names a range a plugin written in JavaScript left out or gave as something else", () => {
    // Types do not hold a JavaScript plugin: the comparison names what it
    // finds instead of throwing on it.
    const untyped = {
      ...definition(),
      nextly: undefined,
      dependsOn: { "@acme/forms": 2 },
    } as unknown as PluginDefinition;
    expect(comparePluginPackageDeclaration(declaration(), untyped)).toEqual([
      {
        kind: "core",
        direction: "other",
        message:
          'The declaration says the plugin works with Nextly "^0.0.2-alpha.81", and its definition says no range.',
      },
      {
        kind: "requires",
        direction: "other",
        message:
          'The declaration\'s plugins.requires gives "@acme/forms" the range "^2.0.0", and the definition\'s dependsOn gives it no range.',
      },
    ]);
  });

  it("names a collection the definition adds the older way", () => {
    // `collections` beside `contributes` is still read at start, so it is a
    // collection the plugin adds.
    const differences = comparePluginPackageDeclaration(
      declaration(),
      definition({ collections: [{ slug: "legacy", fields: [] }] })
    );
    expect(differences).toEqual([
      {
        kind: "collections",
        direction: "more",
        message:
          'The plugin\'s definition has the collection "legacy", which the declaration does not list.',
      },
    ]);
  });

  it("names a plugin that says it sends email on one side only, or with other words", () => {
    const sends = { reason: "your forms need it" };
    // The must-differ half: both sides saying the same agree.
    expect(
      comparePluginPackageDeclaration(
        declaration({ sendsEmail: sends }),
        definition({ sendsEmail: sends })
      )
    ).toEqual([]);
    expect(
      comparePluginPackageDeclaration(
        declaration(),
        definition({ sendsEmail: sends })
      )
    ).toEqual([
      {
        kind: "sends-email",
        direction: "more",
        message:
          'The plugin\'s definition says it sends email ("your forms need it"), and the declaration does not say so.',
      },
    ]);
    expect(
      comparePluginPackageDeclaration(
        declaration({ sendsEmail: sends }),
        definition()
      )
    ).toEqual([
      {
        kind: "sends-email",
        direction: "less",
        message:
          "The declaration says the plugin sends email, and its definition does not say so.",
      },
    ]);
    expect(
      comparePluginPackageDeclaration(
        declaration({ sendsEmail: sends }),
        definition({ sendsEmail: { reason: "your newsletter needs it" } })
      )
    ).toEqual([
      {
        kind: "sends-email",
        direction: "other",
        message:
          'The declaration says the plugin sends email because "your forms need it", and its definition says "your newsletter needs it".',
      },
    ]);
  });

  it("names every difference at once", () => {
    const kinds = comparePluginPackageDeclaration(
      declaration({ core: "^9", tables: [], commands: ["x"] }),
      definition()
    ).map(difference => difference.kind);
    expect(kinds).toEqual(["core", "tables", "commands"]);
  });
});

describe("comparing where the plugin shows in the admin", () => {
  const BASE_HREF = "/admin/plugins/acme-seo";

  /**
   * A definition with admin pages placed each way a page can be: by its own
   * `section`, by a menu item linking to it, by the plugin's placement, and
   * nowhere; with a main, settings and setup page, an icon and a tint.
   */
  function withAdmin(
    admin: PluginDefinition["admin"] = {},
    pages = [
      { path: "overview", component: "@acme/seo/admin#Overview" },
      {
        path: "settings",
        component: "@acme/seo/admin#Settings",
        section: "settings" as const,
      },
      { path: "reports", component: "@acme/seo/admin#Reports" },
      {
        path: "import",
        component: "@acme/seo/admin#Import",
        section: "none" as const,
      },
    ]
  ): PluginDefinition {
    const base = definition();
    return definePlugin({
      ...base,
      admin: {
        placement: "standalone",
        landing: `${BASE_HREF}/overview`,
        settingsPage: `${BASE_HREF}/settings`,
        setup: { page: `${BASE_HREF}/overview`, progress: "/setup-progress" },
        appearance: { icon: "Search", tint: "blue" },
        ...admin,
      },
      contributes: {
        ...base.contributes,
        admin: {
          pages,
          // A menu item puts Reports under Users, ahead of the plugin's placement.
          menu: [
            { label: "Reports", to: `${BASE_HREF}/reports`, section: "users" },
          ],
        },
      },
    });
  }

  /** The `admin` block that agrees with {@link withAdmin}. */
  const ADMIN: NonNullable<PluginPackageDeclaration["admin"]> = {
    pages: [
      { path: "overview", place: "standalone" },
      { path: "settings", place: "settings" },
      { path: "reports", place: "users" },
      { path: "import", place: "none" },
    ],
    main: "overview",
    settings: "settings",
    setup: "overview",
    icon: "Search",
    tint: "blue",
  };

  const compare = (
    admin: PluginPackageDeclaration["admin"],
    defined: PluginDefinition = withAdmin()
  ) => comparePluginPackageDeclaration(declaration({ admin }), defined);

  it("finds nothing when they agree", () => {
    // The positive control: every case below changes one side of it.
    expect(compare(ADMIN)).toEqual([]);
  });

  it("names a page declared but not registered", () => {
    expect(
      compare({
        ...ADMIN,
        pages: [...(ADMIN.pages ?? []), { path: "audit", place: "settings" }],
      })
    ).toEqual([
      {
        kind: "admin-pages",
        direction: "less",
        message:
          'The declaration lists the admin page "audit", which the plugin\'s definition does not have.',
      },
    ]);
  });

  it("names a page registered but not declared", () => {
    expect(
      compare({
        ...ADMIN,
        pages: (ADMIN.pages ?? []).filter(page => page.path !== "reports"),
      })
    ).toEqual([
      {
        kind: "admin-pages",
        direction: "more",
        message:
          'The plugin\'s definition has the admin page "reports", which the declaration does not list.',
      },
    ]);
  });

  it("names a page whose place differs, read as the admin draws it", () => {
    // Reports is under Users through the menu item linking to it, not in the
    // plugin's own standalone place.
    expect(
      compare({
        ...ADMIN,
        pages: (ADMIN.pages ?? []).map(page =>
          page.path === "reports" ? { ...page, place: "standalone" } : page
        ),
      })
    ).toEqual([
      {
        kind: "admin-pages",
        direction: "other",
        message:
          'The declaration puts the admin page "reports" in "standalone", and the plugin\'s definition puts it in "users".',
      },
    ]);
  });

  it("tells a page that names no place from one put nowhere by choice", () => {
    // Without the plugin's placement, Overview names no place in the
    // definition; a declaration putting it nowhere by choice disagrees, and
    // one that names no place for it agrees.
    const unplaced = withAdmin({ placement: undefined });
    const pages = (place?: "none") =>
      (ADMIN.pages ?? []).map(page =>
        page.path === "overview" ? { path: "overview", place } : page
      );
    expect(compare({ ...ADMIN, pages: pages("none") }, unplaced)).toEqual([
      {
        kind: "admin-pages",
        direction: "other",
        message:
          'The declaration puts the admin page "overview" in "none", and the plugin\'s definition puts it in no place.',
      },
    ]);
    expect(compare({ ...ADMIN, pages: pages() }, unplaced)).toEqual([]);
  });

  it("names a main page that differs, and a main collection", () => {
    expect(compare({ ...ADMIN, main: "reports" })).toEqual([
      {
        kind: "main-page",
        direction: "other",
        message:
          'For the plugin\'s main page, the declaration\'s admin.main names the page "reports", and its definition\'s admin.landing names the page "overview".',
      },
    ]);
    // A collection landing agrees with a declared main collection.
    expect(
      compare(
        { ...ADMIN, main: { collection: "redirects" } },
        withAdmin({ landing: "/admin/collections/redirects" })
      )
    ).toEqual([]);
  });

  it("names a settings page on one side only", () => {
    const { settings: _settings, ...withoutSettings } = ADMIN;
    expect(compare(withoutSettings)).toEqual([
      {
        kind: "settings-page",
        direction: "other",
        message:
          "For the plugin's settings page, the declaration's admin.settings names nothing, and its definition's admin.settingsPage names the page \"settings\".",
      },
    ]);
  });

  it("names a setup page that differs, or that only the declaration names", () => {
    expect(compare({ ...ADMIN, setup: "reports" })).toEqual([
      {
        kind: "setup-page",
        direction: "other",
        message:
          'For the plugin\'s setup page, the declaration\'s admin.setup names the page "reports", and its definition\'s admin.setup.page names the page "overview".',
      },
    ]);
    expect(compare(ADMIN, withAdmin({ setup: undefined }))).toEqual([
      {
        kind: "setup-page",
        direction: "other",
        message:
          "For the plugin's setup page, the declaration's admin.setup names the page \"overview\", and its definition's admin.setup.page names nothing.",
      },
    ]);
  });

  it("names an icon that differs", () => {
    expect(compare({ ...ADMIN, icon: "Globe" })).toEqual([
      {
        kind: "icon",
        direction: "other",
        message:
          'The declaration\'s admin.icon is "Globe", and the plugin\'s definition\'s admin.appearance.icon is "Search".',
      },
    ]);
  });

  it("names a tint that differs, or that one side leaves out", () => {
    expect(compare({ ...ADMIN, tint: "violet" })).toEqual([
      {
        kind: "tint",
        direction: "other",
        message:
          'The declaration\'s admin.tint is "violet", and the plugin\'s definition\'s admin.appearance.tint is "blue".',
      },
    ]);
    const { tint: _tint, ...withoutTint } = ADMIN;
    expect(compare(withoutTint)).toEqual([
      {
        kind: "tint",
        direction: "other",
        message:
          "The declaration's admin.tint is none, and the plugin's definition's admin.appearance.tint is \"blue\".",
      },
    ]);
  });

  it("names a definition's admin pages when the declaration has no admin block", () => {
    // A declaration written before the block existed now disagrees with a
    // plugin that has pages, so its author adds them.
    const kinds = compare(undefined).map(difference => difference.kind);
    expect(kinds).toEqual([
      "admin-pages",
      "main-page",
      "settings-page",
      "setup-page",
      "icon",
      "tint",
    ]);
  });
});

describe("the emails to the site's owners each side names", () => {
  const email = {
    event: "providers-changed",
    label: "AI providers changed",
    why: "Content may go to a new provider.",
  };
  const withEmail = (superAdminEmails: (typeof email)[]) =>
    definition({
      contributes: {
        ...definition().contributes,
        superAdminEmails,
      },
    });
  const declaring = (superAdminEmails: (typeof email)[]) =>
    declaration({
      access: {
        outbound: ["api.example.com"],
        secrets: ["apiKey"],
        superAdminEmails,
      },
    });

  it("agree when both name the same emails in the same words", () => {
    expect(
      comparePluginPackageDeclaration(declaring([email]), withEmail([email]))
    ).toEqual([]);
  });

  it("differ when only the definition declares one", () => {
    expect(
      comparePluginPackageDeclaration(declaration(), withEmail([email]))
    ).toEqual([
      expect.objectContaining({
        kind: "access",
        direction: "more",
        message: expect.stringMatching(
          /email to the site's owners "providers-changed", which the declaration does not list/
        ),
      }),
    ]);
  });

  it("differ when only the declaration lists one", () => {
    expect(
      comparePluginPackageDeclaration(declaring([email]), definition())
    ).toEqual([expect.objectContaining({ kind: "access", direction: "less" })]);
  });

  it("differ when the two describe one in other words", () => {
    expect(
      comparePluginPackageDeclaration(
        declaring([{ ...email, why: "Something milder." }]),
        withEmail([email])
      )
    ).toEqual([
      expect.objectContaining({ kind: "access", direction: "other" }),
    ]);
  });
});

describe("the capabilities each side says the plugin provides", () => {
  it("agree when both name the same capabilities", () => {
    expect(
      comparePluginPackageDeclaration(
        declaration({ provides: ["page-metadata"] }),
        definition({ provides: ["page-metadata"] })
      )
    ).toEqual([]);
  });

  it("differ when only the definition provides one, the declaration saying nothing", () => {
    // A plugin's own declaration test holds the two to each other, so a
    // declaration that leaves `provides` out disagrees with a definition that
    // provides something.
    expect(
      comparePluginPackageDeclaration(
        declaration(),
        definition({ provides: ["page-metadata"] })
      )
    ).toEqual([
      {
        kind: "provides",
        direction: "more",
        message:
          'The plugin\'s definition has the capability it provides "page-metadata", which the declaration does not list.',
      },
    ]);
  });

  it("differ when only the declaration lists one", () => {
    expect(
      comparePluginPackageDeclaration(
        declaration({ provides: ["ai"] }),
        definition()
      )
    ).toEqual([
      {
        kind: "provides",
        direction: "less",
        message:
          'The declaration lists the capability it provides "ai", which the plugin\'s definition does not have.',
      },
    ]);
  });
});
