/**
 * Searching Nextly's own plugin catalogue: which plugins the words match,
 * whether each fits the site, and which are left out until `--all` asks for
 * them. Read from the catalogue alone, so the same search gives the same
 * answer offline.
 */
import { describe, expect, it } from "vitest";

import type { PluginSiteFacts } from "../declaration/fits-site";

import { readPluginCatalogue } from "./catalogue";
import { searchPluginCatalogue } from "./search";

/** Three plugins: SEO and Forms for any Nextly from 0.0.1, a Labs one from 1.0.0. */
const CATALOGUE = readPluginCatalogue({
  format: 1,
  plugins: [
    {
      package: "@nextlyhq/plugin-seo",
      shortName: "seo",
      description: "Search engine titles and sitemaps",
      nextly: { format: 1, core: ">=0.0.1", databases: ["sqlite"] },
    },
    {
      package: "@nextlyhq/plugin-form-builder",
      shortName: "forms",
      description: "Visual form builder",
      nextly: { format: 1, core: ">=0.0.1", databases: ["sqlite"] },
    },
    {
      package: "@nextly-labs/maps",
      shortName: "maps",
      description: "Maps on a page, SEO friendly",
      nextly: { format: 1, core: ">=1.0.0", databases: ["sqlite"] },
    },
  ],
});

const SITE: PluginSiteFacts = {
  nextlyVersion: "0.0.5",
  database: "sqlite",
  plugins: {},
};

/** The short names a search lists. */
function listed(words: string[], all = false): string[] {
  return searchPluginCatalogue(CATALOGUE, { words, all }, SITE).plugins.map(
    entry => entry.shortName
  );
}

describe("searchPluginCatalogue", () => {
  it("lists every plugin that fits when no words are given", () => {
    expect(listed([])).toEqual(["seo", "forms"]);
  });

  it("matches a word in the short name, the package name or the one line, in any case", () => {
    expect(listed(["SEO"], true)).toEqual(["seo", "maps"]);
    expect(listed(["form-builder"])).toEqual(["forms"]);
    expect(listed(["sitemaps"])).toEqual(["seo"]);
  });

  it("lists only plugins every word matches", () => {
    expect(listed(["seo", "page"], true)).toEqual(["maps"]);
    expect(listed(["seo", "nothing"], true)).toEqual([]);
  });

  it("leaves out a plugin that doesn't fit, counting it, until all are asked for", () => {
    const fitting = searchPluginCatalogue(
      CATALOGUE,
      { words: ["seo"], all: false },
      SITE
    );
    expect(fitting.plugins.map(entry => entry.shortName)).toEqual(["seo"]);
    expect(fitting.leftOut).toBe(1);
    const every = searchPluginCatalogue(
      CATALOGUE,
      { words: ["seo"], all: true },
      SITE
    );
    expect(every.plugins.map(entry => entry.shortName)).toEqual([
      "seo",
      "maps",
    ]);
    expect(every.leftOut).toBe(0);
  });

  it("gives each plugin its tier, its fit and the command that adds it", () => {
    const { plugins } = searchPluginCatalogue(
      CATALOGUE,
      { words: [], all: true },
      SITE
    );
    expect(plugins[0]).toEqual({
      package: "@nextlyhq/plugin-seo",
      shortName: "seo",
      tier: "official",
      description: "Search engine titles and sitemaps",
      fits: true,
      add: "nextly plugins add seo",
    });
    expect(plugins[2]).toEqual({
      package: "@nextly-labs/maps",
      shortName: "maps",
      tier: "labs",
      description: "Maps on a page, SEO friendly",
      fits: false,
      whyNot: ["It needs Nextly >=1.0.0, and this site has 0.0.5."],
      add: "nextly plugins add maps",
    });
  });
});

describe("an archived Labs plugin in a search", () => {
  const catalogue = readPluginCatalogue({
    format: 1,
    plugins: [
      {
        package: "@nextly-labs/charts",
        shortName: "charts",
        description: "Charts on a page",
        archived: { reason: "Nextly's own charts do this now." },
        nextly: { format: 1, core: ">=0.0.1", databases: ["sqlite"] },
      },
      {
        package: "@nextly-labs/maps",
        shortName: "maps",
        description: "Maps on a page",
        nextly: { format: 1, core: ">=0.0.1", databases: ["sqlite"] },
      },
    ],
  });

  it("is still listed, marked archived with the reason; one that isn't carries no mark", () => {
    const { plugins } = searchPluginCatalogue(
      catalogue,
      { words: ["page"], all: false },
      SITE
    );
    expect(plugins.map(entry => entry.shortName)).toEqual(["charts", "maps"]);
    expect(plugins[0].archived).toEqual({
      reason: "Nextly's own charts do this now.",
    });
    expect(plugins[1]).not.toHaveProperty("archived");
  });
});
