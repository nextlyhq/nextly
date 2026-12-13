/**
 * The catalogue this release ships: Nextly's own plugins, each with a short
 * name that resolves to it, a tier that is Official or Labs, and a
 * declaration that reads.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";

import { PLUGIN_CATALOGUE, readPluginCatalogue } from "./catalogue";
import { readPluginName, resolvePluginName } from "./resolve";

/** The `nextly` package's folder, three above this file's (`src/plugins/catalogue`). */
const PACKAGE_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".."
);

describe("reading the catalogue file", () => {
  const record = {
    package: "@nextlyhq/plugin-seo",
    shortName: "seo",
    description: "SEO for Nextly",
  };

  it("reads a file in the format this Nextly reads", () => {
    expect(
      readPluginCatalogue({ format: 1, plugins: [record] }).map(
        entry => entry.package
      )
    ).toEqual(["@nextlyhq/plugin-seo"]);
  });

  it("refuses a file in another format rather than reading it as this one", () => {
    let thrown: unknown;
    try {
      readPluginCatalogue({ format: 2, plugins: [record] });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(NextlyError);
    expect((thrown as NextlyError).logContext).toMatchObject({
      format: 2,
      reads: 1,
    });
  });

  it("names a plugin by the display name its declaration gives", () => {
    const declared = {
      ...record,
      nextly: {
        format: 1,
        core: "^0.0.2",
        databases: ["postgresql"],
        displayName: "SEO",
      },
    };
    const [entry] = readPluginCatalogue({ format: 1, plugins: [declared] });
    expect(entry.displayName).toBe("SEO");
  });

  it("names a plugin by its package name when its declaration gives no display name", () => {
    // Neither a declaration without the key nor no declaration at all invents
    // a name: the package name is what the plugin is known by on npm.
    const undeclared = readPluginCatalogue({ format: 1, plugins: [record] });
    const unnamed = readPluginCatalogue({
      format: 1,
      plugins: [
        {
          ...record,
          nextly: { format: 1, core: "^0.0.2", databases: ["postgresql"] },
        },
      ],
    });
    expect(undeclared[0].displayName).toBe("@nextlyhq/plugin-seo");
    expect(unnamed[0].displayName).toBe("@nextlyhq/plugin-seo");
  });
});

describe("the plugin catalogue", () => {
  it("holds Nextly's four plugins, each by its short name", () => {
    expect(
      PLUGIN_CATALOGUE.map(entry => [entry.shortName, entry.package])
    ).toEqual([
      ["seo", "@nextlyhq/plugin-seo"],
      ["forms", "@nextlyhq/plugin-form-builder"],
      ["page-builder", "@nextlyhq/plugin-page-builder"],
      ["mcp", "@nextlyhq/plugin-mcp"],
    ]);
  });

  it("holds only Official and Labs plugins, their tier read from the name", () => {
    for (const entry of PLUGIN_CATALOGUE) {
      expect(["official", "labs"]).toContain(entry.tier);
    }
  });

  it("gives each plugin a short name that is read as one and resolves to it alone", () => {
    for (const entry of PLUGIN_CATALOGUE) {
      // A short name in the community convention, or one shaped like a
      // package, would never be looked up in the catalogue.
      expect(readPluginName(entry.shortName)).toEqual({
        kind: "short-name",
        name: entry.shortName,
      });
      expect(resolvePluginName(entry.shortName)).toEqual({
        kind: "catalogue",
        entry,
      });
    }
  });

  it("holds declarations this Nextly reads", () => {
    for (const entry of PLUGIN_CATALOGUE) {
      expect(["none", "registration", "declared"]).toContain(
        entry.declaration.kind
      );
    }
  });

  it("ships in the published package as `nextly/plugin-catalogue.json`", () => {
    // Only `dist` is published otherwise, and nothing built imports the
    // catalogue yet, so the data file is listed and exported by name.
    const manifest = JSON.parse(
      readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")
    ) as { files: string[]; exports: Record<string, unknown> };
    const shipped = "src/plugins/catalogue/catalogue.json";
    expect(manifest.files).toContain(shipped);
    expect(manifest.exports["./plugin-catalogue.json"]).toBe(`./${shipped}`);
    // The file it names is the one this module reads.
    expect(
      JSON.parse(readFileSync(join(PACKAGE_ROOT, shipped), "utf8")).plugins.map(
        (record: { package: string }) => record.package
      )
    ).toEqual(PLUGIN_CATALOGUE.map(entry => entry.package));
  });

  it("gives each plugin its one line", () => {
    for (const entry of PLUGIN_CATALOGUE) {
      expect(entry.description.trim()).not.toBe("");
    }
  });
});
