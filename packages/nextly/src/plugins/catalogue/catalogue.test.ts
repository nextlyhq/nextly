/**
 * The catalogue this release ships: Nextly's own plugins, each with a short
 * name that resolves to it, a tier that is Official or Labs, and a
 * declaration that reads.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";

import { PLUGIN_CATALOGUE, readPluginCatalogue } from "./catalogue";
import { readPluginName, resolvePluginName } from "./resolve";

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

  it("names a plugin by its package name when its declaration doesn't read, display name or not", () => {
    // A declaration missing a required field is no declaration: what it says
    // about the plugin's name is not taken either.
    const [entry] = readPluginCatalogue({
      format: 1,
      plugins: [
        {
          ...record,
          nextly: { format: 1, core: "^0.0.2", displayName: "Not SEO" },
        },
      ],
    });
    expect(entry.declaration.kind).toBe("invalid");
    expect(entry.displayName).toBe("@nextlyhq/plugin-seo");
  });
});

describe("a Labs plugin in the catalogue file", () => {
  const labs = {
    package: "@nextly-labs/charts",
    shortName: "charts",
    description: "Charts for Nextly",
  };

  it("carries its owner and next review, from its nextlyLabs block", () => {
    const [entry] = readPluginCatalogue({
      format: 1,
      plugins: [{ ...labs, owner: "Nextly Labs", nextReview: "2027-06-01" }],
    });
    expect(entry).toMatchObject({
      tier: "labs",
      owner: "Nextly Labs",
      nextReview: "2027-06-01",
    });
    expect(entry.archived).toBeUndefined();
    expect(entry.graduatedTo).toBeUndefined();
  });

  it("has no owner or next review when its package gives none", () => {
    const [entry] = readPluginCatalogue({ format: 1, plugins: [labs] });
    expect(entry.tier).toBe("labs");
    expect(entry).not.toHaveProperty("owner");
    expect(entry).not.toHaveProperty("nextReview");
  });

  it("carries the archived mark and its reason, and the Official package a graduated one moved to", () => {
    const [archived, graduated] = readPluginCatalogue({
      format: 1,
      plugins: [
        { ...labs, archived: { reason: "Nextly's own charts do this now." } },
        {
          ...labs,
          package: "@nextly-labs/maps",
          shortName: "maps",
          graduatedTo: "@nextlyhq/plugin-maps",
        },
      ],
    });
    expect(archived.archived).toEqual({
      reason: "Nextly's own charts do this now.",
    });
    expect(graduated.graduatedTo).toBe("@nextlyhq/plugin-maps");
  });

  it("gives an Official plugin none of the Labs fields, even where its record holds them", () => {
    const [entry] = readPluginCatalogue({
      format: 1,
      plugins: [
        {
          package: "@nextlyhq/plugin-seo",
          shortName: "seo",
          description: "SEO for Nextly",
          owner: "Nextly Labs",
          nextReview: "2027-06-01",
          archived: { reason: "Gone." },
          graduatedTo: "@nextlyhq/plugin-other",
        },
      ],
    });
    expect(entry.tier).toBe("official");
    for (const field of ["owner", "nextReview", "archived", "graduatedTo"]) {
      expect(entry).not.toHaveProperty(field);
    }
  });
});

describe("the plugin catalogue", () => {
  it("holds Nextly's five plugins, each by its short name", () => {
    expect(
      PLUGIN_CATALOGUE.map(entry => [entry.shortName, entry.package])
    ).toEqual([
      ["seo", "@nextlyhq/plugin-seo"],
      ["forms", "@nextlyhq/plugin-form-builder"],
      ["page-builder", "@nextlyhq/plugin-page-builder"],
      ["mcp", "@nextlyhq/plugin-mcp"],
      ["ai", "@nextlyhq/plugin-ai"],
    ]);
  });

  it("shows the AI plugin by the name its declaration gives", () => {
    const ai = PLUGIN_CATALOGUE.find(entry => entry.shortName === "ai");
    expect(ai?.displayName).toBe("AI");
    expect(ai?.tier).toBe("official");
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

  it("holds a declaration this Nextly reads for every plugin", () => {
    // Each of Nextly's own plugins declares itself, so whether one fits a
    // site is always checked against what it says, never guessed: a plugin
    // with no declaration, or one that doesn't read, fails here.
    expect(
      PLUGIN_CATALOGUE.filter(
        entry => entry.declaration.kind !== "declared"
      ).map(entry => [entry.package, entry.declaration.kind])
    ).toEqual([]);
  });

  it("gives Nextly's own plugins the tints of the approved palette, and slate to one with none", () => {
    // The tint each plugin's tile is drawn in. Accounts is listed under both
    // names it may ship by, so it is checked as soon as its declaration is
    // in the catalogue; a plugin not listed here names no tint, and its tile
    // is slate.
    const tints: Readonly<Record<string, string>> = {
      "@nextlyhq/plugin-seo": "blue",
      "@nextlyhq/plugin-form-builder": "green",
      "@nextlyhq/plugin-page-builder": "violet",
      "@nextlyhq/plugin-mcp": "teal",
      "@nextlyhq/plugin-accounts": "amber",
      "@nextly-labs/accounts": "amber",
    };
    const drawn = PLUGIN_CATALOGUE.map(entry => [
      entry.package,
      entry.declaration.kind === "declared"
        ? entry.declaration.declaration.admin?.tint
        : undefined,
    ]);
    expect(drawn).toEqual(
      PLUGIN_CATALOGUE.map(entry => [entry.package, tints[entry.package]])
    );
    // Not passed by a catalogue that lost its plugins: the four with a
    // declaration today are checked.
    expect(
      drawn.filter(([, tint]) => tint !== undefined).map(([name]) => name)
    ).toEqual([
      "@nextlyhq/plugin-seo",
      "@nextlyhq/plugin-form-builder",
      "@nextlyhq/plugin-page-builder",
      "@nextlyhq/plugin-mcp",
    ]);
  });

  it("gives each plugin its one line", () => {
    for (const entry of PLUGIN_CATALOGUE) {
      expect(entry.description.trim()).not.toBe("");
    }
  });
});
