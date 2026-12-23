/**
 * A plugin's operations join the one list through `contributes.operations`,
 * and the list refuses to start, naming the plugin, on what a plugin may not
 * claim: a command of one word, a noun core keeps, a noun another plugin
 * uses, a verb Nextly makes for the plugin's own collection, a permission the
 * plugin does not declare, and an operation with no permission and no reason.
 *
 * What separates a correct seam from a plausible broken one: a seam that never
 * hands the plugins' operations to the list starts with every refusal below
 * missing, and one that judges nouns by the plugin's own name alone lets a
 * plugin take `migrations`. So each refusal is shown through the seam, beside
 * the control that starts: the plugin adding `export` and `import` beside the
 * generated verbs of its own `pages` collection.
 */
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { loads, SRC } from "../../__tests__/source-import-walk";

import { defineWorkflow } from "../../domains/workflows/define-workflow";
import { NextlyError } from "../../errors/nextly-error";
import { CORE_OPERATIONS } from "../../operations/core";
import { assembleOperationList } from "../../operations/list";
import { definePlugin } from "../define-plugin";
import type { PluginDefinition } from "../plugin-context";
import {
  pluginOperationSources,
  type PluginOperationDefinition,
} from "../plugin-operations";

import {
  PAGES_PLUGIN,
  pagesOperations,
  pagesPlugin,
} from "./fixtures/pages-operations-plugin";

/** The list the plugins' declarations make beside core's. */
function listOf(plugins: readonly PluginDefinition[]) {
  return assembleOperationList({
    core: CORE_OPERATIONS,
    plugins: pluginOperationSources(plugins),
  });
}

/** The problems the list is refused with; fails when it starts. */
async function refusal(plugins: readonly PluginDefinition[]) {
  const error = await listOf(plugins).then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!NextlyError.is(error)) throw new Error("the list started");
  return (error.logContext?.problems as unknown[]).map(String);
}

/** The fixture's read, changed in one way. */
function exportWith(
  changes: Partial<PluginOperationDefinition>
): PluginOperationDefinition {
  return { ...pagesOperations().exportPages, ...changes };
}

const OWN = `from plugin "${PAGES_PLUGIN}"`;

/**
 * A second plugin, which defines no collection and lists `operations`, each
 * reading only its own data, so a test meets no refusal of its permission.
 */
function otherPlugin(
  name: string,
  operations: PluginOperationDefinition[]
): PluginDefinition {
  return definePlugin({
    name,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      operations: operations.map(op => ({
        ...op,
        permission: { kind: "own-data", reason: "Reads only its own rows." },
      })),
    },
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a plugin's operations", () => {
  it("join the list after core's, said to come from the plugin, beside the generated verbs of its own collection (control)", async () => {
    const list = await listOf([pagesPlugin()]);
    const added = list.operations.filter(op => op.source.kind === "plugin");
    expect(added.map(op => [op.id, op.command.join(" ")])).toEqual([
      ["pages.export", "pages export"],
      ["pages.import", "pages import"],
    ]);
    for (const op of added) {
      expect(op.source).toEqual({ kind: "plugin", name: PAGES_PLUGIN });
    }
    // After core's own, in the order the plugin lists them.
    expect(list.operations.slice(0, CORE_OPERATIONS.length)).toEqual(
      list.operations.filter(op => op.source.kind === "core")
    );
  });

  it("are refused when the plugin names another as their source", async () => {
    const problems = await refusal([
      pagesPlugin([
        {
          ...exportWith({}),
          source: { kind: "plugin", name: "@nextly-test/other" },
        } as PluginOperationDefinition,
      ]),
    ]);
    expect(problems).toEqual([
      `Operation "pages.export" ${OWN}: it says it comes from plugin "@nextly-test/other", but plugin "${PAGES_PLUGIN}" registered it`,
    ]);
  });
});

describe("the list refuses to start, naming the plugin", () => {
  it("on a command of one word, which only core's top-level verbs are", async () => {
    const problems = await refusal([
      pagesPlugin([exportWith({ id: "pages-export", command: ["pages"] })]),
    ]);
    expect(problems).toContain(
      `Operation "pages-export" ${OWN}: its command "nextly pages" is one word, which only core's top-level verbs are; put it under the plugin's own noun`
    );
  });

  it("on a top-level verb used as its noun", async () => {
    const problems = await refusal([
      pagesPlugin([
        exportWith({ id: "pages.migrate", command: ["migrate", "pages"] }),
      ]),
    ]);
    expect(problems).toEqual([
      `Operation "pages.migrate" ${OWN}: its command "nextly migrate pages" leads with "migrate", one of core's nouns; a plugin's commands go under a noun of its own`,
    ]);
  });

  it.each([
    ["a core group on the list", ["telemetry", "export"]],
    ["a core group not on the list yet", ["migrations", "export"]],
    ["a core group's singular", ["migration", "export"]],
    ["the content group", ["content", "export"]],
    ["a core command's noun joined by a colon", ["generate", "audit"]],
    [
      "a top-level alias of a command core registers by hand",
      ["sync", "audit"],
    ],
    ["a command core registers by hand", ["codemods", "audit"]],
    ["a lasting form of a core command", ["types", "audit"]],
    // `version` prints the CLI's version, and `versions` is a core group with
    // no singular: neither may lead a plugin's command.
    ["the version command", ["version", "audit"]],
    ["a core group with no singular", ["versions", "audit"]],
  ])("on a core noun: %s", async (_case, command) => {
    const problems = await refusal([
      pagesPlugin([exportWith({ id: "pages.leak", command })]),
    ]);
    expect(problems).toEqual([
      `Operation "pages.leak" ${OWN}: its command "nextly ${command.join(" ")}" leads with "${command[0]}", one of core's nouns; a plugin's commands go under a noun of its own`,
    ]);
  });

  it("on another plugin's noun, from its operations or a collection it defines", async () => {
    const reports = otherPlugin("@nextly-test/plugin-reports", [
      exportWith({ id: "reports.export", command: ["reports", "export"] }),
    ]);
    const problems = await refusal([
      reports,
      pagesPlugin([
        exportWith({ id: "pages.reports", command: ["reports", "audit"] }),
      ]),
    ]);
    expect(problems).toEqual([
      `Operation "pages.reports" ${OWN}: its command "nextly reports audit" leads with "reports", which plugin "@nextly-test/plugin-reports" already uses; a plugin's commands go under a noun of its own`,
    ]);

    // A collection the pages plugin defines is its noun, though it adds no
    // operation under it.
    const shared = await refusal([
      pagesPlugin([]),
      otherPlugin("@nextly-test/plugin-other", [
        exportWith({ id: "other.audit", command: ["pages", "audit"] }),
      ]),
    ]);
    expect(shared).toEqual([
      `Operation "other.audit" from plugin "@nextly-test/plugin-other": its command "nextly pages audit" leads with "pages", which plugin "${PAGES_PLUGIN}" already uses; a plugin's commands go under a noun of its own`,
    ]);

    // The same when the pages plugin lists no operations at all: leaving
    // the key out keeps the noun its own, as an empty list does.
    const { operations: _unlisted, ...noOperations } =
      pagesPlugin([]).contributes ?? {};
    const silent = await refusal([
      { ...pagesPlugin([]), contributes: noOperations },
      otherPlugin("@nextly-test/plugin-other", [
        exportWith({ id: "other.audit", command: ["pages", "audit"] }),
      ]),
    ]);
    expect(silent).toEqual(shared);
  });

  it.each(["list", "get", "describe", "create", "update", "delete", "publish"])(
    "on a verb Nextly makes for its own collection: %s",
    async verb => {
      const problems = await refusal([
        pagesPlugin([
          exportWith({ id: "pages.mine", command: ["pages", verb] }),
        ]),
      ]);
      expect(problems).toEqual([
        `Operation "pages.mine" ${OWN}: its command "nextly pages ${verb}" is one Nextly makes for the plugin's own "pages"; add a verb of its own beside the generated list, get, describe, create, update, delete, publish, unpublish`,
      ]);
    }
  );

  it("on a permission the plugin does not declare", async () => {
    const problems = await refusal([
      pagesPlugin([
        exportWith({ permission: { kind: "permission", name: "read-users" } }),
      ]),
    ]);
    expect(problems).toEqual([
      `Operation "pages.export" ${OWN}: its permission "read-users" is not one the plugin declares (it declares create-pages, read-pages, update-pages, delete-pages, publish-pages, unpublish-pages, restore-pages, empty-pages); declare it in the plugin's permissions, or name one of its own collections'`,
    ]);
  });

  it("starts with a permission the plugin declares itself (control)", async () => {
    const plugin = pagesPlugin([
      exportWith({ permission: { kind: "permission", name: "export-pages" } }),
    ]);
    plugin.contributes = {
      ...plugin.contributes,
      permissions: [{ action: "export", resource: "pages" }],
    };
    const list = await listOf([plugin]);
    expect(list.byId("pages.export")?.permission).toEqual({
      kind: "permission",
      name: "export-pages",
    });
  });

  it("starts with a permission the workflow on its own collection adds (control)", async () => {
    // A workflow's named step and its publish-without-review are seeded for
    // the plugin's collection like its built-in permissions, so an operation
    // may name them.
    const reviewed = defineWorkflow({
      slug: "reviewed",
      label: "Reviewed",
      stages: [
        { name: "draft", label: "Draft" },
        { name: "approved", label: "Approved", allowsPublish: true },
      ],
      steps: [
        {
          name: "approve",
          label: "Approve",
          kind: "approve",
          from: "draft",
          to: "approved",
          permission: "sign-off",
        },
      ],
    });
    for (const name of ["sign-off-pages", "publish-without-review-pages"]) {
      const plugin = pagesPlugin([
        exportWith({ permission: { kind: "permission", name } }),
      ]);
      const [pages] = plugin.contributes?.collections ?? [];
      plugin.contributes = {
        ...plugin.contributes,
        collections: [{ ...pages!, workflow: reviewed }],
      };
      const list = await listOf([plugin]);
      expect(list.byId("pages.export")?.permission).toEqual({
        kind: "permission",
        name,
      });
    }
  });

  it("on an operation with no permission and no reason", async () => {
    const problems = await refusal([
      pagesPlugin([
        exportWith({ permission: { kind: "own-data", reason: "" } }),
      ]),
    ]);
    expect(problems).toEqual([
      `Operation "pages.export" ${OWN}: it needs no permission (own-data) but gives no reason`,
    ]);
  });

  it("on an operation with no permission that writes, whatever its reason", async () => {
    const { importPages } = pagesOperations();
    const problems = await refusal([
      pagesPlugin([
        {
          ...importPages,
          permission: { kind: "own-data", reason: "Writes its own pages." },
        },
      ]),
    ]);
    expect(problems).toEqual([
      `Operation "pages.import" ${OWN}: an operation without a permission for its own data may only read`,
    ]);
  });

  it("starts with a read of the plugin's own data that says why it needs no permission (control)", async () => {
    const list = await listOf([
      pagesPlugin([
        exportWith({
          permission: {
            kind: "own-data",
            reason: "Reads only the titles of the plugin's own pages.",
          },
        }),
      ]),
    ]);
    expect(list.byId("pages.export")?.permission.kind).toBe("own-data");
  });
});

describe("a plugin whose collection the site renames", () => {
  /** `plugin` with its `pages` collection served as `articles`, as a site renames it. */
  function asArticles(plugin: PluginDefinition): PluginDefinition {
    if (plugin.rename === undefined)
      throw new Error("the plugin has no rename");
    return plugin.rename({ pages: "articles" });
  }

  it("starts, each operation needing its collection's permission under the served slug", async () => {
    const list = await listOf([asArticles(pagesPlugin())]);
    expect(list.byId("pages.export")?.permission).toEqual({
      kind: "permission",
      name: "read-articles",
    });
    expect(list.byId("pages.import")?.permission).toEqual({
      kind: "permission",
      name: "create-articles",
    });
  });

  it("serves a workflow's permissions of several words under the served slug too", async () => {
    // An action like `publish-without-review` holds hyphens of its own, so
    // the permission is never read by splitting its slug.
    const reviewed = defineWorkflow({
      slug: "reviewed",
      label: "Reviewed",
      stages: [
        { name: "draft", label: "Draft" },
        { name: "approved", label: "Approved", allowsPublish: true },
      ],
      steps: [
        {
          name: "approve",
          label: "Approve",
          kind: "approve",
          from: "draft",
          to: "approved",
          permission: "sign-off",
        },
      ],
    });
    for (const [declared, served] of [
      ["sign-off-pages", "sign-off-articles"],
      ["publish-without-review-pages", "publish-without-review-articles"],
    ]) {
      const plugin = pagesPlugin([
        exportWith({ permission: { kind: "permission", name: declared } }),
      ]);
      const [pages] = plugin.contributes?.collections ?? [];
      plugin.contributes = {
        ...plugin.contributes,
        collections: [{ ...pages!, workflow: reviewed }],
      };
      const list = await listOf([asArticles(plugin)]);
      expect(list.byId("pages.export")?.permission).toEqual({
        kind: "permission",
        name: served,
      });
    }
  });

  it("keeps a permission the plugin declares itself as declared (control)", async () => {
    const plugin = pagesPlugin([
      exportWith({ permission: { kind: "permission", name: "export-pages" } }),
    ]);
    plugin.contributes = {
      ...plugin.contributes,
      permissions: [{ action: "export", resource: "pages" }],
    };
    const list = await listOf([asArticles(plugin)]);
    expect(list.byId("pages.export")?.permission).toEqual({
      kind: "permission",
      name: "export-pages",
    });
  });
});

describe("a plugin's old names", () => {
  const renamed = (removableFrom: string, command = ["pages", "dump"]) =>
    pagesPlugin([
      exportWith({
        aliases: [{ command, addedIn: "1.2.0", removableFrom }],
      }),
    ]);

  it("keep working, by the plugin's own releases, as core's do (control)", async () => {
    const list = await listOf([renamed("1.2.3")]);
    expect(list.byCommand(["pages", "dump"])?.id).toBe("pages.export");
  });

  it("are refused when removable before three releases have passed", async () => {
    const problems = await refusal([renamed("1.2.1")]);
    expect(problems).toEqual([
      `Operation "pages.export" ${OWN}: its old name "nextly pages dump" may be removed from 1.2.1, before 1.2.3: an old name is kept until the first beta and for at least three releases after the one that renamed it (1.2.0)`,
    ]);
  });

  it("are held to the plugin's nouns as its commands are", async () => {
    const problems = await refusal([renamed("1.2.3", ["migrate:pages"])]);
    expect(problems).toEqual([
      `Operation "pages.export" ${OWN}: its old name "nextly migrate:pages" leads with "migrate", one of core's nouns; a plugin's commands go under a noun of its own`,
    ]);
  });
});

describe("listing a plugin's operations", () => {
  it("reads the declarations alone, with the database unreachable", async () => {
    // A database nobody answers at: reading the list must never reach for it.
    vi.stubEnv("DATABASE_URL", "postgres://nobody@127.0.0.1:9/unreachable");
    const { exportPages, importPages } = pagesOperations();
    const list = await listOf([pagesPlugin([exportPages, importPages])]);
    expect(
      list.operations
        .filter(op => op.source.kind === "plugin")
        .map(op => ({
          id: op.id,
          command: op.command,
          level: op.level,
          doors: op.doors,
          permission: op.permission,
        }))
    ).toEqual([
      {
        id: "pages.export",
        command: ["pages", "export"],
        level: "read",
        doors: ["local", "site"],
        permission: { kind: "permission", name: "read-pages" },
      },
      {
        id: "pages.import",
        command: ["pages", "import"],
        level: "draft",
        doors: ["local", "site"],
        permission: { kind: "permission", name: "create-pages" },
      },
    ]);
    // Listed, not run: the plugin's own code was never called.
    expect(exportPages.run).not.toHaveBeenCalled();
    expect(importPages.plan).not.toHaveBeenCalled();
    expect(importPages.run).not.toHaveBeenCalled();
  });

  it("drops them once the plugin is turned off or removed", async () => {
    const pluginIds = async (plugins: readonly PluginDefinition[]) =>
      (await listOf(plugins)).operations
        .filter(op => op.source.kind === "plugin")
        .map(op => op.id);
    expect(await pluginIds([pagesPlugin()])).toEqual([
      "pages.export",
      "pages.import",
    ]);
    expect(await pluginIds([{ ...pagesPlugin(), enabled: false }])).toEqual([]);
    expect(await pluginIds([])).toEqual([]);
    // Core's own stay whichever way.
    expect((await listOf([])).operations.map(op => op.id)).toEqual(
      CORE_OPERATIONS.map(op => op.id)
    );
  });
});

describe("core", () => {
  it("imports nothing from the plugin whose operations it runs", () => {
    const fixture = join(
      SRC,
      "plugins/__tests__/fixtures/pages-operations-plugin.ts"
    );
    // The package's entry, the CLI's, the list and the seam, each with what
    // its `import()`s load when they run.
    for (const entry of [
      "index.ts",
      "cli/nextly.ts",
      "operations/list.ts",
      "plugins/plugin-operations.ts",
    ]) {
      const walk = loads(join(SRC, entry), true);
      expect(walk.from.size, entry).toBeGreaterThan(1);
      expect(walk.from.has(fixture), entry).toBe(false);
    }
    // The control: the walk does reach the fixture from a file that imports it.
    expect(
      loads(join(SRC, "plugins/__tests__/plugin-operations.test.ts")).from.has(
        fixture
      )
    ).toBe(true);
  });
});
