/**
 * The catalogue this release ships: Nextly's own plugins, each with a short
 * name that resolves to it, a tier that is Official or Labs, and a
 * declaration that reads.
 */
import { describe, expect, it } from "vitest";

import { PLUGIN_CATALOGUE } from "./catalogue";
import { readPluginName, resolvePluginName } from "./resolve";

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

  it("gives each plugin its one line", () => {
    for (const entry of PLUGIN_CATALOGUE) {
      expect(entry.description.trim()).not.toBe("");
    }
  });
});
