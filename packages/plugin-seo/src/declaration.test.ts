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
import { seoPlugin } from "./index";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { nextly?: Record<string, unknown> };

describe("the package's declaration", () => {
  it("agrees with the plugin's definition and the entry it is placed from", () => {
    // Every migration carries PostgreSQL, MySQL and SQLite, so the
    // declaration names all three.
    expect(
      checkPluginPackageDeclaration(manifest, seoPlugin({}), {
        databases: ["postgresql", "mysql", "sqlite"],
        exports: entry,
      })
    ).toEqual([]);
  });

  it("places a plugin as `nextly plugins add` does: called with no options, since it declares none", () => {
    // The installer calls the export with options only when the registration
    // declares some, and the site's config then calls it the same way.
    expect(
      checkPluginPackageDeclaration(manifest, seoPlugin(), {
        exports: entry,
      })
    ).toEqual([]);
  });

  it("is held to the definition: a table it leaves out is named", () => {
    // The control: the same check over a declaration missing one of the
    // plugin's tables reports it, so the pass above is the check's verdict.
    const tables = (manifest.nextly?.tables ?? []) as string[];
    const short = {
      ...manifest,
      nextly: {
        ...manifest.nextly,
        tables: tables.filter(table => table !== "notes"),
      },
    };
    expect(checkPluginPackageDeclaration(short, seoPlugin({}))).toEqual([
      expect.stringContaining('"notes"'),
    ]);
  });
});
