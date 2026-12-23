/**
 * The declaration's format: what each field holds, and what is refused.
 *
 * Each field is tried on the smallest declaration that holds it, so a field
 * the schema stopped reading (or started refusing) fails its own case rather
 * than one shared fixture.
 */
import { describe, expect, it } from "vitest";

import { pluginPackageDeclarationJsonSchema } from "./format";
import { readPluginPackageDeclaration } from "./read";

/** The three fields every declaration has. */
const BASE = {
  format: 1,
  core: "^0.0.2-alpha.81",
  databases: ["postgresql", "mysql", "sqlite"],
};

const read = (fields: Record<string, unknown>) =>
  readPluginPackageDeclaration({
    name: "@acme/seo",
    nextly: { ...BASE, ...fields },
  });

/** The author's reading: strict, refusing a key the format does not name. */
const readStrictly = (fields: Record<string, unknown>) =>
  readPluginPackageDeclaration(
    { name: "@acme/seo", nextly: { ...BASE, ...fields } },
    { unknownKeys: "refuse" }
  );

describe("a declaration in format 1", () => {
  it("holds its format, the Nextly versions and the databases", () => {
    expect(read({})).toEqual({ kind: "declared", declaration: BASE });
  });

  // Each field, on its own, read back as written.
  it.each<[string, Record<string, unknown>]>([
    [
      "the registration",
      {
        plugin: {
          export: "seoPlugin",
          call: true,
          options: { siteUrl: { description: "The address", format: "url" } },
        },
      },
    ],
    ["companion packages", { companions: { "@acme/seo-ui": "^1.0.0" } }],
    [
      "plugins it requires, works with or conflicts with",
      {
        plugins: {
          requires: { "@acme/forms": "^2.0.0" },
          worksWith: { "@nextlyhq/plugin-seo": ">=0.0.1" },
          conflicts: ["@acme/old-seo"],
        },
      },
    ],
    [
      "env vars",
      {
        env: [
          {
            name: "SEO_API_KEY",
            description: "The key for the ranking service",
            required: true,
            secret: true,
          },
        ],
      },
    ],
    ["tables", { tables: ["seo_redirects"] }],
    ["collections", { collections: ["redirects"] }],
    ["Singles", { singles: ["seo-settings"] }],
    [
      "the content types it extends",
      { extends: ["posts", { every: ["collection"], except: ["users"] }] },
    ],
    [
      "project files, added and wrapped",
      {
        files: [
          { from: "templates/proxy.ts", to: "src/proxy.ts" },
          {
            edit: "wrap",
            to: "next.config.ts",
            wrapper: { import: "@acme/seo/next", export: "withSeo" },
          },
        ],
      },
    ],
    [
      "project files of the person's own that conflict",
      {
        conflictingFiles: [
          { path: "app/sitemap.ts", reason: "The plugin serves /sitemap.xml" },
        ],
      },
    ],
    ["commands", { commands: ["seo.audit"] }],
    ["agent tools", { agentTools: ["seo.suggest-title"] }],
    [
      "install and uninstall steps",
      { steps: { install: true, uninstall: false } },
    ],
    [
      "what it may access",
      {
        access: {
          content: {
            reads: [{ every: ["collection", "single"] }],
            writes: ["redirects"],
          },
          publicAddresses: ["/sitemap.xml", "/robots.txt"],
          outbound: ["api.example.com", "*.example.org"],
          secrets: ["apiKey"],
          rawSql: false,
          login: false,
        },
      },
    ],
    ["steps before removing it", { beforeRemove: ["Export your redirects."] }],
    ["the name it is shown by", { displayName: "SEO" }],
    [
      "a longer outbound time limit",
      { access: { outbound: ["api.example.com"], timeoutSeconds: 120 } },
    ],
    [
      "the admin pages it adds, each with its place or none",
      {
        admin: {
          pages: [
            { path: "overview", place: "standalone" },
            { path: "reports/monthly", place: "settings" },
            { path: "hidden", place: "none" },
            { path: "unplaced" },
          ],
        },
      },
    ],
    [
      "its main page, one of its pages",
      { admin: { pages: [{ path: "overview" }], main: "overview" } },
    ],
    [
      "its main page, one of its collections",
      { admin: { main: { collection: "forms" } } },
    ],
    [
      "its settings page",
      { admin: { pages: [{ path: "settings" }], settings: "settings" } },
    ],
    ["its icon", { admin: { icon: "Search" } }],
    ...[
      "blue",
      "teal",
      "green",
      "amber",
      "rust",
      "rose",
      "violet",
      "slate",
    ].map((tint): [string, Record<string, unknown>] => [
      `the tint ${tint}`,
      { admin: { tint } },
    ]),
    [
      "the page that holds its setup",
      { admin: { pages: [{ path: "overview" }], setup: "overview" } },
    ],
  ])("holds %s", (_, fields) => {
    expect(read(fields)).toEqual({
      kind: "declared",
      declaration: { ...BASE, ...fields },
    });
  });

  // Each malformed field is refused, naming where it is.
  it.each<[string, Record<string, unknown>, string]>([
    ["a format that is not a number", { format: "1" }, "nextly.format"],
    ["a format below 1", { format: 0 }, "nextly.format"],
    ["no Nextly versions", { core: undefined }, "nextly.core"],
    ["Nextly versions that are not a range", { core: "soon" }, "nextly.core"],
    ["no databases", { databases: [] }, "nextly.databases"],
    [
      "a database it does not know",
      { databases: ["oracle"] },
      "nextly.databases.0",
    ],
    [
      "a database twice",
      { databases: ["sqlite", "sqlite"] },
      "nextly.databases",
    ],
    [
      "a registration without its export",
      { plugin: { call: true } },
      "nextly.plugin.export",
    ],
    [
      "options without a call",
      { plugin: { export: "a", options: { x: { description: "X" } } } },
      "nextly.plugin",
    ],
    [
      "a companion that is not a package name",
      { companions: { "Not A Name": "^1" } },
      "nextly.companions",
    ],
    [
      "a companion without a range",
      { companions: { "@acme/x": "latest-ish" } },
      "nextly.companions.@acme/x",
    ],
    [
      "a required plugin without a range",
      { plugins: { requires: { "@acme/forms": "" } } },
      "nextly.plugins.requires.@acme/forms",
    ],
    [
      "a key under plugins it does not know",
      { plugins: { needs: {} } },
      "nextly.plugins",
    ],
    [
      "an env var with a lower-case name",
      {
        env: [
          { name: "api_key", description: "Key", required: true, secret: true },
        ],
      },
      "nextly.env.0.name",
    ],
    [
      "an env var that does not say whether it is secret",
      { env: [{ name: "API_KEY", description: "Key", required: true }] },
      "nextly.env.0.secret",
    ],
    [
      "an env var named twice",
      {
        env: [
          { name: "API_KEY", description: "Key", required: true, secret: true },
          {
            name: "API_KEY",
            description: "Key",
            required: false,
            secret: true,
          },
        ],
      },
      "nextly.env",
    ],
    [
      "a table name with a space",
      { tables: ["seo redirects"] },
      "nextly.tables.0",
    ],
    [
      "a collection listed twice",
      { collections: ["a", "a"] },
      "nextly.collections",
    ],
    ["a Single that is not a name", { singles: [""] }, "nextly.singles.0"],
    [
      "an extended scope of no kinds",
      { extends: [{ every: [] }] },
      "nextly.extends.0",
    ],
    [
      "a file climbing out of the project",
      { files: [{ from: "a.ts", to: "../x.ts" }] },
      "nextly.files.0",
    ],
    [
      "a file at an absolute path",
      { files: [{ from: "a.ts", to: "/etc/x.ts" }] },
      "nextly.files.0",
    ],
    [
      "a file at a drive path",
      { files: [{ from: "a.ts", to: "C:/x.ts" }] },
      "nextly.files.0",
    ],
    [
      "a wrap with no wrapper",
      { files: [{ edit: "wrap", to: "next.config.ts" }] },
      "nextly.files.0",
    ],
    [
      "a conflicting file with no reason",
      { conflictingFiles: [{ path: "app/sitemap.ts" }] },
      "nextly.conflictingFiles.0.reason",
    ],
    [
      "a command that is not a name",
      { commands: ["Seo Audit"] },
      "nextly.commands.0",
    ],
    [
      "an agent tool listed twice",
      { agentTools: ["a", "a"] },
      "nextly.agentTools",
    ],
    [
      "steps without uninstall",
      { steps: { install: true } },
      "nextly.steps.uninstall",
    ],
    [
      "a public address without its slash",
      { access: { publicAddresses: ["sitemap.xml"] } },
      "nextly.access.publicAddresses.0",
    ],
    [
      "an access it does not know",
      { access: { filesystem: true } },
      "nextly.access",
    ],
    [
      "raw SQL that is not yes or no",
      { access: { rawSql: 1 } },
      "nextly.access.rawSql",
    ],
    [
      "an outbound time limit past 300 seconds",
      { access: { outbound: ["api.example.com"], timeoutSeconds: 301 } },
      "nextly.access.timeoutSeconds",
    ],
    [
      "an outbound time limit that is not a whole number",
      { access: { outbound: ["api.example.com"], timeoutSeconds: 1.5 } },
      "nextly.access.timeoutSeconds",
    ],
    [
      "an empty step before removing",
      { beforeRemove: [" "] },
      "nextly.beforeRemove.0",
    ],
    [
      "an empty name to be shown by",
      { displayName: " " },
      "nextly.displayName",
    ],
    [
      "an admin page with a leading slash",
      { admin: { pages: [{ path: "/overview" }] } },
      "nextly.admin.pages.0.path",
    ],
    [
      "an admin page in the retired Plugins place",
      { admin: { pages: [{ path: "overview", place: "plugins" }] } },
      "nextly.admin.pages.0.place",
    ],
    [
      "an admin page listed twice",
      { admin: { pages: [{ path: "a" }, { path: "a" }] } },
      "nextly.admin.pages",
    ],
    [
      "a main page it does not list",
      { admin: { pages: [{ path: "overview" }], main: "reports" } },
      "nextly.admin.main",
    ],
    [
      "a main collection that is not a slug",
      { admin: { main: { collection: "my forms" } } },
      "nextly.admin.main",
    ],
    [
      "a settings page it does not list",
      { admin: { settings: "settings" } },
      "nextly.admin.settings",
    ],
    ["an empty icon", { admin: { icon: " " } }, "nextly.admin.icon"],
    [
      "a tint outside the eight",
      { admin: { tint: "purple" } },
      "nextly.admin.tint",
    ],
    [
      "a colour value as the tint",
      { admin: { tint: "#3366ff" } },
      "nextly.admin.tint",
    ],
    [
      "a setup page it does not list",
      { admin: { pages: [{ path: "overview" }], setup: "setup" } },
      "nextly.admin.setup",
    ],
    [
      "a key under admin it does not know",
      { admin: { colour: "blue" } },
      "nextly.admin",
    ],
    ["a field it does not know", { tier: "official" }, "nextly"],
  ])("the author's reading refuses %s", (_, fields, path) => {
    const reading = readStrictly(fields);
    expect(reading.kind).toBe("invalid");
    const problems = reading.kind === "invalid" ? reading.problems : [];
    // At the field, or under it: a union or a record names the member or key
    // that failed below the field.
    expect(problems).toContainEqual(
      expect.stringMatching(
        new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}[.:]`)
      )
    );
  });

  // Options are written into nextly.config.ts, which is committed, so a
  // secret given as one would be committed with it. Both readers refuse it:
  // the site's reader as well as the author's check, which an unknown key
  // alone would not do, since the site's reader reads past unknown keys.
  it.each<[string, "ignore" | "refuse"]>([
    ["the site's reader", "ignore"],
    ["the author's check", "refuse"],
  ])("%s refuses an option declared secret", (_, unknownKeys) => {
    const reading = readPluginPackageDeclaration(
      {
        nextly: {
          ...BASE,
          plugin: {
            export: "seoPlugin",
            call: true,
            options: { apiKey: { description: "The key", secret: true } },
          },
        },
      },
      { unknownKeys }
    );
    expect(reading.kind).toBe("invalid");
    const problems = reading.kind === "invalid" ? reading.problems : [];
    expect(problems).toEqual([
      expect.stringMatching(
        /^nextly\.plugin\.options\.apiKey\.secret: .*committed.*`env`/
      ),
    ]);
  });

  it("refuses an option declared secret in today's registration block too", () => {
    const reading = readPluginPackageDeclaration({
      nextly: {
        plugin: {
          export: "seoPlugin",
          call: true,
          options: { apiKey: { description: "The key", secret: true } },
        },
      },
    });
    expect(reading).toMatchObject({ kind: "invalid", of: "registration" });
  });

  // `required: false` is kept by both readers, so the install sees it: the
  // site's reader would otherwise read past it as an unknown key and treat
  // the option as required, and the author's check would refuse it.
  it.each<[string, "ignore" | "refuse"]>([
    ["the site's reader", "ignore"],
    ["the author's check", "refuse"],
  ])("%s reads an option the plugin can do without", (_, unknownKeys) => {
    const plugin = {
      export: "ai",
      call: true,
      options: {
        providers: { description: "The provider" },
        model: { description: "The model", required: false },
      },
    };
    expect(
      readPluginPackageDeclaration(
        { nextly: { ...BASE, plugin } },
        { unknownKeys }
      )
    ).toEqual({ kind: "declared", declaration: { ...BASE, plugin } });
  });

  it("reads an option the plugin can do without in today's registration block too", () => {
    const plugin = {
      export: "ai",
      call: true,
      options: { model: { description: "The model", required: false } },
    };
    expect(readPluginPackageDeclaration({ nextly: { plugin } })).toEqual({
      kind: "registration",
      registration: plugin,
    });
  });

  it("refuses an option whose required is not true or false", () => {
    const reading = readStrictly({
      plugin: {
        export: "ai",
        call: true,
        options: { model: { description: "The model", required: "no" } },
      },
    });
    expect(reading.kind).toBe("invalid");
    expect(reading.kind === "invalid" ? reading.problems : []).toEqual([
      expect.stringMatching(/^nextly\.plugin\.options\.model\.required: /),
    ]);
  });

  it("reads an option that says it is not secret", () => {
    const fields = {
      plugin: {
        export: "seoPlugin",
        call: true,
        options: { siteUrl: { description: "The address", secret: false } },
      },
    };
    expect(read(fields)).toEqual({
      kind: "declared",
      declaration: { ...BASE, ...fields },
    });
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      "a conflicting file climbing out of the project",
      { conflictingFiles: [{ path: "../x", reason: "r" }] },
      "nextly.conflictingFiles.0.path",
    ],
    [
      "a conflicting file at an absolute path",
      { conflictingFiles: [{ path: "/x", reason: "r" }] },
      "nextly.conflictingFiles.0.path",
    ],
    [
      "a wrapped file climbing out of the project",
      {
        files: [
          {
            edit: "wrap",
            to: "../next.config.ts",
            wrapper: { import: "@acme/x", export: "withX" },
          },
        ],
      },
      "nextly.files.0",
    ],
    [
      "a file copied from outside its package",
      { files: [{ from: "../../secret.ts", to: "x.ts" }] },
      "nextly.files.0",
    ],
  ])("the site's reader refuses %s", (_, fields, path) => {
    const reading = read(fields);
    expect(reading.kind).toBe("invalid");
    const problems = reading.kind === "invalid" ? reading.problems : [];
    expect(problems).toContainEqual(expect.stringContaining(path));
  });

  it("is a declaration only once it names its format", () => {
    // Without `format`, only today's registration block is read, and the
    // rest is left alone as it always was.
    expect(
      readPluginPackageDeclaration({
        nextly: { plugin: { export: "seoPlugin" }, core: "soon" },
      })
    ).toEqual({
      kind: "registration",
      registration: { export: "seoPlugin" },
    });
  });
});

describe("that the plugin sends email", () => {
  /**
   * An optional key added after format 1 keeps the format: the declaration
   * stays format 1, and a Nextly that does not know the key reads the rest.
   */
  it("is read in format 1, with why, and a declaration without it is read as before", () => {
    const sendsEmail = { reason: "your forms need it" };
    expect(read({ sendsEmail })).toEqual({
      kind: "declared",
      declaration: { ...BASE, sendsEmail },
    });
    expect(read({})).toEqual({ kind: "declared", declaration: BASE });
  });

  it.each<[string, unknown]>([
    ["no reason", {}],
    ["an empty reason", { reason: " " }],
    ["a yes on its own", true],
  ])("refuses the email key with %s", (_name, sendsEmail) => {
    expect(read({ sendsEmail }).kind).toBe("invalid");
  });

  it("reads past a key the email key does not hold, which the author's reading refuses", () => {
    const sendsEmail = { reason: "x", to: "admins" };
    expect(read({ sendsEmail })).toEqual({
      kind: "declared",
      declaration: { ...BASE, sendsEmail: { reason: "x" } },
    });
    expect(
      readPluginPackageDeclaration(
        { nextly: { ...BASE, sendsEmail } },
        { unknownKeys: "refuse" }
      ).kind
    ).toBe("invalid");
  });

  it("reads a format after 1 as newer", () => {
    expect(read({ format: 2 })).toEqual({
      kind: "newer-format",
      format: 2,
      core: BASE.core,
    });
  });
});

describe("the emails the plugin may send the site's owners", () => {
  const email = {
    event: "providers-changed",
    label: "AI providers changed",
    why: "Content may go to a new provider.",
  };

  it("is read in format 1 under access, and a declaration without it is read as before", () => {
    expect(read({ access: { superAdminEmails: [email] } })).toEqual({
      kind: "declared",
      declaration: { ...BASE, access: { superAdminEmails: [email] } },
    });
  });

  it.each<[string, unknown]>([
    ["an event with capitals", [{ ...email, event: "Changed" }]],
    ["no reason", [{ event: "e", label: "L" }]],
    ["an empty label", [{ ...email, label: " " }]],
    ["an event twice", [email, email]],
    [
      "six of them",
      Array.from({ length: 6 }, (_, at) => ({ ...email, event: `e-${at}` })),
    ],
  ])("refuses %s", (_name, superAdminEmails) => {
    expect(read({ access: { superAdminEmails } }).kind).toBe("invalid");
  });
});

describe("where the plugin shows in the admin", () => {
  /**
   * Added after format 1 as an optional key, so it keeps the format: a
   * declaration without it is read as before, and a key under it that this
   * Nextly does not know is read past by a site and refused by the author's
   * check, as any other key is.
   */
  it("is read in format 1, past a key it does not hold, which the author's reading refuses", () => {
    const admin = { tint: "blue", shape: "round" };
    expect(read({ admin })).toEqual({
      kind: "declared",
      declaration: { ...BASE, admin: { tint: "blue" } },
    });
    expect(readStrictly({ admin }).kind).toBe("invalid");
    expect(read({})).toEqual({ kind: "declared", declaration: BASE });
  });

  it("no longer holds the live switch, which a site reads past and the author's reading refuses", () => {
    expect(read({ liveSwitch: true })).toEqual({
      kind: "declared",
      declaration: BASE,
    });
    expect(readStrictly({ liveSwitch: true }).kind).toBe("invalid");
  });
});

describe("the declaration's JSON Schema", () => {
  it("describes every field the format holds, and refuses any other", () => {
    const schema = pluginPackageDeclarationJsonSchema() as {
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties: boolean;
    };
    expect(Object.keys(schema.properties).sort()).toEqual(
      [
        "access",
        "admin",
        "agentTools",
        "beforeRemove",
        "collections",
        "commands",
        "companions",
        "conflictingFiles",
        "core",
        "databases",
        "displayName",
        "env",
        "extends",
        "files",
        "format",
        "plugin",
        "plugins",
        "provides",
        "sendsEmail",
        "singles",
        "steps",
        "tables",
      ].sort()
    );
    expect(schema.required.sort()).toEqual(["core", "databases", "format"]);
    // The author's editor is held to the strict format, as the author's check is.
    expect(schema.additionalProperties).toBe(false);
  });
});
