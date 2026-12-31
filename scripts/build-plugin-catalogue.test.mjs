import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PACKAGE_NAME as NEXTLY_PACKAGE_NAME } from "../packages/nextly/src/plugins/declaration/format.ts";

import {
  buildPluginCatalogue,
  CATALOGUE_PATH,
  PACKAGE_NAME,
  checkCommand,
  pluginCatalogueDifferences,
  writePluginCatalogue,
} from "./build-plugin-catalogue.mjs";

let base;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "plugin-catalogue-"));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const SEO_DECLARATION = { format: 1, core: "^1.0.0", databases: ["postgresql", "sqlite"], collections: ["redirects"] };

/** A repository with the catalogue's source list and the packages it names. */
function repository({ sources, packages }) {
  mkdirSync(join(base, "packages/nextly/src/plugins/catalogue"), { recursive: true });
  writeFileSync(join(base, "packages/nextly/src/plugins/catalogue/sources.json"), JSON.stringify({ plugins: sources }));
  writeFileSync(join(base, "packages/nextly/package.json"), JSON.stringify({ name: "nextly", version: "1.0.0" }));
  for (const [dir, pkg] of Object.entries(packages)) {
    mkdirSync(join(base, "packages", dir), { recursive: true });
    writeFileSync(join(base, "packages", dir, "package.json"), JSON.stringify(pkg));
  }
}

/** Two plugins, one with a declaration and one without. */
function twoPlugins() {
  repository({
    sources: [
      { package: "@nextlyhq/plugin-seo", shortName: "seo" },
      { package: "@nextlyhq/plugin-form-builder", shortName: "forms" },
    ],
    packages: {
      "plugin-seo": { name: "@nextlyhq/plugin-seo", description: "SEO for Nextly", nextly: SEO_DECLARATION },
      "plugin-form-builder": { name: "@nextlyhq/plugin-form-builder", description: "Forms for Nextly" },
    },
  });
}

const readCatalogue = () => JSON.parse(readFileSync(join(base, CATALOGUE_PATH), "utf8"));
const writeCatalogue = value => writeFileSync(join(base, CATALOGUE_PATH), JSON.stringify(value));

/** Edits one package's package.json in place. */
function editPackage(dir, edit) {
  const path = join(base, "packages", dir, "package.json");
  writeFileSync(path, JSON.stringify(edit(JSON.parse(readFileSync(path, "utf8")))));
}

describe("building the plugin catalogue", () => {
  it("makes each entry from the source list and the package's own package.json", () => {
    twoPlugins();
    expect(buildPluginCatalogue(base)).toEqual({
      catalogue: {
        format: 1,
        plugins: [
          { package: "@nextlyhq/plugin-seo", shortName: "seo", description: "SEO for Nextly", nextly: SEO_DECLARATION },
          // No declaration yet: the entry holds what the package.json says, and no `nextly`.
          { package: "@nextlyhq/plugin-form-builder", shortName: "forms", description: "Forms for Nextly" },
        ],
      },
      problems: [],
    });
  });

  it.each([
    ["a package no workspace folder holds", { name: "@nextlyhq/plugin-other", description: "x" }, "no package under packages/ has this name"],
    ["a private package", { name: "@nextlyhq/plugin-seo", private: true, description: "x" }, "is private"],
    ["a package with no description", { name: "@nextlyhq/plugin-seo" }, "has no description"],
    [
      "an Official plugin described as experimental",
      { name: "@nextlyhq/plugin-seo", description: "Experimental: SEO for Nextly" },
      "is an Official plugin, and its description calls it experimental",
    ],
    [
      "an Official plugin whose display name calls it experimental",
      {
        name: "@nextlyhq/plugin-seo",
        description: "SEO for Nextly",
        nextly: { format: 1, core: "^0.0.2", databases: ["sqlite"], displayName: "SEO (Experimental)" },
      },
      "is an Official plugin, and its display name calls it experimental",
    ],
  ])("refuses %s", (_, pkg, problem) => {
    repository({ sources: [{ package: "@nextlyhq/plugin-seo", shortName: "seo" }], packages: { "plugin-seo": pkg } });
    const { problems } = buildPluginCatalogue(base);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(problem);
  });
});

/** One Labs plugin, `@nextly-labs/charts`, with what its source and package.json add. */
function labsPlugin({ source = {}, pkg = {} } = {}) {
  repository({
    sources: [{ package: "@nextly-labs/charts", shortName: "charts", ...source }],
    packages: { "labs-charts": { name: "@nextly-labs/charts", description: "Charts for Nextly", ...pkg } },
  });
}

/** One Official plugin, SEO, with what its source adds. */
function officialPlugin(source) {
  repository({
    sources: [{ package: "@nextlyhq/plugin-seo", shortName: "seo", ...source }],
    packages: { "plugin-seo": { name: "@nextlyhq/plugin-seo", description: "SEO for Nextly" } },
  });
}

const LABS_BLOCK = { owner: "Nextly Labs", nextReview: "2027-06-01" };

describe("a Labs plugin's owner and next review", () => {
  it("are read from the nextlyLabs block of its package.json", () => {
    labsPlugin({ pkg: { nextlyLabs: LABS_BLOCK } });
    expect(buildPluginCatalogue(base)).toEqual({
      catalogue: {
        format: 1,
        plugins: [
          {
            package: "@nextly-labs/charts",
            shortName: "charts",
            description: "Charts for Nextly",
            owner: "Nextly Labs",
            nextReview: "2027-06-01",
          },
        ],
      },
      problems: [],
    });
  });

  it("are left out for a Labs plugin without the block, which still gets its entry", () => {
    labsPlugin();
    expect(buildPluginCatalogue(base)).toEqual({
      catalogue: {
        format: 1,
        plugins: [{ package: "@nextly-labs/charts", shortName: "charts", description: "Charts for Nextly" }],
      },
      problems: [],
    });
  });

  it.each([
    ["an owner other than Nextly Labs, such as a person's name", { owner: "Jane Doe", nextReview: "2027-06-01" }, 'its nextlyLabs owner is "Jane Doe"'],
    ["no owner", { nextReview: "2027-06-01" }, "its nextlyLabs owner is nothing"],
    ["a review date that is not a date", { owner: "Nextly Labs", nextReview: "June 2027" }, 'its nextlyLabs nextReview is "June 2027"'],
    ["a review date no calendar has", { owner: "Nextly Labs", nextReview: "2027-02-30" }, 'its nextlyLabs nextReview is "2027-02-30"'],
    ["a block that is not an object", "Nextly Labs", 'its nextlyLabs block is "Nextly Labs"'],
  ])("refuse %s", (_, block, problem) => {
    labsPlugin({ pkg: { nextlyLabs: block } });
    const { problems } = buildPluginCatalogue(base);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`@nextly-labs/charts: ${problem}`);
  });

  it("are not read for an Official plugin, which has no Labs owner", () => {
    repository({
      sources: [{ package: "@nextlyhq/plugin-seo", shortName: "seo" }],
      packages: { "plugin-seo": { name: "@nextlyhq/plugin-seo", description: "SEO for Nextly", nextlyLabs: LABS_BLOCK } },
    });
    expect(buildPluginCatalogue(base).catalogue.plugins).toEqual([
      { package: "@nextlyhq/plugin-seo", shortName: "seo", description: "SEO for Nextly" },
    ]);
  });

  it("are checked: a review date moved in the package without a rebuild is named", async () => {
    labsPlugin({ pkg: { nextlyLabs: LABS_BLOCK } });
    await writePluginCatalogue(base);
    editPackage("labs-charts", pkg => ({ ...pkg, nextlyLabs: { ...pkg.nextlyLabs, nextReview: "2027-12-01" } }));
    expect(pluginCatalogueDifferences(base)).toEqual([
      '@nextly-labs/charts: nextReview is "2027-06-01" in the catalogue, but its sources say "2027-12-01"',
    ]);
  });
});

describe("a Labs plugin archived or graduated, marked in the source list", () => {
  it("carries the archived mark and its reason", () => {
    labsPlugin({ source: { archived: { reason: "Nextly's own charts now do what it did." } } });
    expect(buildPluginCatalogue(base).catalogue.plugins).toEqual([
      {
        package: "@nextly-labs/charts",
        shortName: "charts",
        description: "Charts for Nextly",
        archived: { reason: "Nextly's own charts now do what it did." },
      },
    ]);
  });

  it("carries the Official package a graduated plugin moved to", () => {
    labsPlugin({ source: { graduatedTo: "@nextlyhq/plugin-charts" } });
    expect(buildPluginCatalogue(base).catalogue.plugins).toEqual([
      {
        package: "@nextly-labs/charts",
        shortName: "charts",
        description: "Charts for Nextly",
        graduatedTo: "@nextlyhq/plugin-charts",
      },
    ]);
  });

  it.each([
    ["an archived mark with no reason", { archived: {} }, "its archived mark gives no reason"],
    ["an archived mark that is not an object", { archived: true }, "its archived mark gives no reason"],
    ["a graduation to a package that is not Official", { graduatedTo: "@nextly-labs/other" }, 'graduatedTo is "@nextly-labs/other", which is not an Official plugin'],
    // Each starts with the Official prefix but is no package name `nextly plugins add` reads.
    ["a graduation to a path below an Official package", { graduatedTo: "@nextlyhq/plugin-charts/subpath" }, 'graduatedTo is "@nextlyhq/plugin-charts/subpath", which is not an Official plugin'],
    ["a graduation to an Official package with a version", { graduatedTo: "@nextlyhq/plugin-charts@1.0.0" }, 'graduatedTo is "@nextlyhq/plugin-charts@1.0.0", which is not an Official plugin'],
    ["a graduation to an upper-case name", { graduatedTo: "@nextlyhq/plugin-Charts" }, 'graduatedTo is "@nextlyhq/plugin-Charts", which is not an Official plugin'],
    [
      "a plugin both archived and graduated",
      { archived: { reason: "Gone." }, graduatedTo: "@nextlyhq/plugin-charts" },
      "is marked both archived and graduated",
    ],
  ])("refuses %s", (_, source, problem) => {
    labsPlugin({ source });
    const { problems } = buildPluginCatalogue(base);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`@nextly-labs/charts: ${problem}`);
  });

  it.each([
    ["archived", { archived: { reason: "Gone." } }],
    ["graduated", { graduatedTo: "@nextlyhq/plugin-other" }],
  ])("refuses an Official plugin marked %s: only a Labs plugin is", (_, source) => {
    officialPlugin(source);
    const { problems } = buildPluginCatalogue(base);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@nextlyhq/plugin-seo: is an Official plugin, and only a Labs plugin is archived or graduated");
  });
});

describe("the package names the catalogue build reads", () => {
  it("are read as nextly reads them: the script, run with plain node, holds the same pattern", () => {
    // nextly's pattern lives in TypeScript beside imports plain node cannot load,
    // so the script keeps the same one, and this keeps the two the same.
    expect(PACKAGE_NAME.source).toBe(NEXTLY_PACKAGE_NAME.source);
    expect(PACKAGE_NAME.flags).toBe(NEXTLY_PACKAGE_NAME.flags);
  });
});

describe("which plugins may be called experimental", () => {
  it("lets a Labs plugin describe itself as experimental", () => {
    repository({
      sources: [{ package: "@nextly-labs/charts", shortName: "charts" }],
      packages: { "labs-charts": { name: "@nextly-labs/charts", description: "Experimental charts for Nextly" } },
    });
    expect(buildPluginCatalogue(base).problems).toEqual([]);
  });

  it("refuses a hand edit that calls an Official plugin experimental", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    const catalogue = readCatalogue();
    catalogue.plugins[0].description = "Experimental: SEO for Nextly";
    writeCatalogue(catalogue);
    expect(pluginCatalogueDifferences(base)).toEqual([
      '@nextlyhq/plugin-seo: description is "Experimental: SEO for Nextly" in the catalogue, but its sources say "SEO for Nextly"',
    ]);
  });
});

describe("checking the catalogue against its packages", () => {
  it("passes once the catalogue is written", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    expect(pluginCatalogueDifferences(base)).toEqual([]);
    const lines = [];
    expect(checkCommand(base, { log: line => lines.push(line), error: line => lines.push(line) })).toBe(0);
  });

  it("refuses a hand edit to one entry, naming the package and the field", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    const catalogue = readCatalogue();
    catalogue.plugins[1].description = "The best forms";
    writeCatalogue(catalogue);

    expect(pluginCatalogueDifferences(base)).toEqual([
      '@nextlyhq/plugin-form-builder: description is "The best forms" in the catalogue, but its sources say "Forms for Nextly"',
    ]);
  });

  it("refuses a declaration changed in its package without a rebuild", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    editPackage("plugin-seo", pkg => ({ ...pkg, nextly: { ...pkg.nextly, databases: ["sqlite"] } }));

    const differences = pluginCatalogueDifferences(base);
    expect(differences).toHaveLength(1);
    expect(differences[0]).toMatch(/^@nextlyhq\/plugin-seo: nextly is .*"postgresql".* in the catalogue, but its sources say .*\["sqlite"\]/);
  });

  it("refuses a declaration added to a package without a rebuild", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    editPackage("plugin-form-builder", pkg => ({ ...pkg, nextly: SEO_DECLARATION }));

    expect(pluginCatalogueDifferences(base)).toEqual([
      expect.stringMatching(/^@nextlyhq\/plugin-form-builder: nextly is nothing in the catalogue/),
    ]);
  });

  it("refuses a short name changed in the catalogue rather than in the source list", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    const catalogue = readCatalogue();
    catalogue.plugins[0].shortName = "search";
    writeCatalogue(catalogue);

    expect(pluginCatalogueDifferences(base)).toEqual([
      '@nextlyhq/plugin-seo: shortName is "search" in the catalogue, but its sources say "seo"',
    ]);
  });

  it("refuses an entry the source list does not name, and one it names that is missing", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    const catalogue = readCatalogue();
    catalogue.plugins[1] = { package: "nextly-plugin-forms", shortName: "forms", description: "Forms" };
    writeCatalogue(catalogue);

    expect(pluginCatalogueDifferences(base)).toEqual([
      "@nextlyhq/plugin-form-builder: missing from the catalogue",
      '"nextly-plugin-forms": in the catalogue, but not in packages/nextly/src/plugins/catalogue/sources.json',
    ]);
  });

  it("refuses entries in another order than the source list's", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    const catalogue = readCatalogue();
    catalogue.plugins.reverse();
    writeCatalogue(catalogue);

    expect(pluginCatalogueDifferences(base)).toEqual([expect.stringContaining("the order of its entries")]);
  });

  it("is not fooled by a formatter re-wrapping the file", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    writeFileSync(join(base, CATALOGUE_PATH), JSON.stringify(readCatalogue(), null, 4));
    expect(pluginCatalogueDifferences(base)).toEqual([]);
  });

  it("fails the run and says how to fix it", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    editPackage("plugin-seo", pkg => ({ ...pkg, description: "Search engine tools" }));

    const errors = [];
    expect(checkCommand(base, { log: () => {}, error: line => errors.push(line) })).toBe(1);
    expect(errors.at(-1)).toBe(
      "plugin-catalogue: run `pnpm plugins:catalogue write` and commit packages/nextly/src/plugins/catalogue/catalogue.json"
    );
  });

  it("says to fix the package first when the catalogue cannot be made from it", async () => {
    twoPlugins();
    await writePluginCatalogue(base);
    editPackage("plugin-seo", pkg => ({ ...pkg, description: "Experimental: SEO for Nextly" }));

    const errors = [];
    expect(checkCommand(base, { log: () => {}, error: line => errors.push(line) })).toBe(1);
    // `write` refuses the same package, so running it is not the fix.
    expect(errors.at(-1)).toBe(
      "plugin-catalogue: fix each package.json named above (or packages/nextly/src/plugins/catalogue/sources.json), then run `pnpm plugins:catalogue write` and commit packages/nextly/src/plugins/catalogue/catalogue.json"
    );
  });
});

describe("the catalogue this repository ships", () => {
  it("matches the first-party packages it is made from", () => {
    expect(pluginCatalogueDifferences()).toEqual([]);
  });
});
