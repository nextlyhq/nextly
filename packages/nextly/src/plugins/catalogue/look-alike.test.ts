/**
 * A community package named like one of Nextly's own plugins, or published
 * under a scope near Nextly's, is called out with what it resembles.
 */
import { describe, expect, it } from "vitest";

import { pluginLookAlike } from "./look-alike";

describe("a community package named like a Nextly plugin", () => {
  it.each([
    ["nextly-plugin-seo", "@nextlyhq/plugin-seo"],
    ["nextly-forms", "@nextlyhq/plugin-form-builder"],
    ["nextly-page-builder", "@nextlyhq/plugin-page-builder"],
    ["@acme/nextly-mcp", "@nextlyhq/plugin-mcp"],
    ["nextly-plugin-formbuilder", "@nextlyhq/plugin-form-builder"],
  ])("calls out %s as named like %s", (name, official) => {
    expect(pluginLookAlike(name)).toEqual({
      kind: "package",
      resembles: official,
    });
  });

  it.each([
    ["@nextlylabs/charts", "@nextly-labs"],
    ["@nextly-lab/charts", "@nextly-labs"],
    ["@nextly/analytics", "@nextlyhq"],
    ["@nextly-hq/analytics", "@nextlyhq"],
  ])("calls out %s as published under a scope near %s", (name, scope) => {
    expect(pluginLookAlike(name)).toEqual({ kind: "scope", resembles: scope });
  });

  it("names the plugin rather than the scope when a near scope also copies a plugin's name", () => {
    expect(pluginLookAlike("@nextly-hq/plugin-seo")).toEqual({
      kind: "package",
      resembles: "@nextlyhq/plugin-seo",
    });
  });

  it.each([
    // The community naming convention, for a plugin Nextly does not make.
    "nextly-plugin-sitemap",
    // Names that do not mention Nextly at all.
    "seo-toolkit",
    "@acme/forms",
  ])("leaves %s alone", name => {
    expect(pluginLookAlike(name)).toBeUndefined();
  });

  it.each(["@nextlyhq/plugin-seo", "@nextly-labs/charts", "@nextlyhq/ui"])(
    "never calls out a package in Nextly's own scopes (%s)",
    name => {
      expect(pluginLookAlike(name)).toBeUndefined();
    }
  );
});
