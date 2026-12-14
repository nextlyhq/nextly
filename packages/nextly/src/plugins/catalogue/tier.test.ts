/**
 * A plugin's tier comes from its package name alone, and shows as one of
 * three labels.
 */
import { describe, expect, it } from "vitest";

import { readPluginPackageDeclaration } from "../declaration/read";

import {
  PLUGIN_TIER_LABELS,
  PLUGIN_TIER_SENTENCES,
  pluginTierOf,
} from "./tier";

describe("a plugin's tier", () => {
  it.each([
    ["@nextlyhq/plugin-seo", "official"],
    ["@nextlyhq/plugin-form-builder", "official"],
    ["@nextly-labs/charts", "labs"],
    ["@nextly-labs/plugin-charts", "labs"],
    ["nextly-plugin-sitemap", "community"],
    ["@acme/nextly-seo", "community"],
    // Nextly's scope, but not one of its plugins: the prefix is part of the rule.
    ["@nextlyhq/ui", "community"],
    // A prefix with nothing after it names no package.
    ["@nextlyhq/plugin-", "community"],
    ["@nextly-labs/", "community"],
    // Scopes that are near Nextly's own are not Nextly's.
    ["@nextlylabs/charts", "community"],
    ["@nextly-lab/charts", "community"],
    ["@nextly/plugin-seo", "community"],
  ] as const)("reads %s as %s", (name, tier) => {
    expect(pluginTierOf(name)).toBe(tier);
  });

  it("cannot be claimed by a community package's declaration or description", () => {
    const manifest = {
      name: "nextly-seo-official",
      description: "The official Nextly SEO plugin, reviewed by Nextly.",
      keywords: ["nextly-plugin", "official"],
      nextly: {
        format: 1,
        core: "*",
        databases: ["sqlite"],
        tier: "official",
      },
    };

    expect(pluginTierOf(manifest.name)).toBe("community");
    // The declaration has no tier to claim. A site reads past a key it does
    // not know, so the claimed tier is dropped and the rest still reads...
    const reading = readPluginPackageDeclaration(manifest);
    expect(reading.kind).toBe("declared");
    expect(
      reading.kind === "declared" && Object.keys(reading.declaration)
    ).not.toContain("tier");
    // ...and the author's strict check refuses that key and nothing else.
    const strict = readPluginPackageDeclaration(manifest, {
      unknownKeys: "refuse",
    });
    expect(strict).toMatchObject({ kind: "invalid", of: "declaration" });
    expect(strict.kind === "invalid" && strict.problems).toEqual([
      expect.stringMatching(/^nextly: .*"tier"/),
    ]);
  });

  it("shows as one of three labels", () => {
    expect(PLUGIN_TIER_LABELS).toEqual({
      official: "Official",
      labs: "Labs · Experimental",
      community: "Community · not reviewed by Nextly",
    });
  });

  it("is described in its approved sentence", () => {
    expect(PLUGIN_TIER_SENTENCES).toEqual({
      official:
        "Built and supported by the Nextly team, tested with every release, and updated with Nextly.",
      labs: "Built by the Nextly team. Updates may change how it works, and it may be removed. Reviewed every six months.",
      community: "Not reviewed by Nextly.",
    });
  });

  it("marks only Labs as Experimental", () => {
    for (const tier of ["official", "community"] as const) {
      expect(PLUGIN_TIER_LABELS[tier]).not.toMatch(/experimental/i);
      expect(PLUGIN_TIER_SENTENCES[tier]).not.toMatch(/experimental/i);
    }
  });
});
