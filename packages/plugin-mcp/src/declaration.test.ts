/**
 * The package's declaration, the `nextly` key of its package.json, against
 * the plugin's own definition and the entry `nextly plugins add` places it
 * from, so the two cannot be published disagreeing. The catalogue and
 * `nextly plugins search` read the declaration to say whether the plugin
 * fits a site, before any of its code runs.
 */
import { readFileSync } from "node:fs";

import { checkPluginPackageDeclaration } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import * as entry from "./index";
import { mcpPlugin } from "./index";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { nextly?: Record<string, unknown> };

describe("the package's declaration", () => {
  it("agrees with the plugin's definition and the entry it is placed from", () => {
    // The plugin's table is created on each of the three, and its suites run
    // on each configured database, so the declaration names all three.
    expect(
      checkPluginPackageDeclaration(manifest, mcpPlugin(), {
        databases: ["postgresql", "mysql", "sqlite"],
        exports: entry,
      })
    ).toEqual([]);
  });

  it("is held to the definition: a different Nextly range is named", () => {
    // The control: the same check over a declaration with another range
    // reports it, so the pass above is the check's verdict.
    const moved = {
      ...manifest,
      nextly: { ...manifest.nextly, core: ">=0.0.1" },
    };
    expect(checkPluginPackageDeclaration(moved, mcpPlugin())).toEqual([
      expect.stringContaining('">=0.0.1"'),
    ]);
  });
});
