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
import { pageBuilder } from "./index";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { nextly?: Record<string, unknown> };

describe("the package's declaration", () => {
  it("agrees with the plugin's definition and the entry it is placed from", () => {
    // Every migration carries PostgreSQL, MySQL and SQLite, so the
    // declaration names all three.
    expect(
      checkPluginPackageDeclaration(manifest, pageBuilder(), {
        databases: ["postgresql", "mysql", "sqlite"],
        exports: entry,
      })
    ).toEqual([]);
  });

  it("is held to the definition: a Single it leaves out is named", () => {
    // The control: the same check over a declaration missing one of the
    // plugin's Singles reports it, so the pass above is the check's verdict.
    const singles = (manifest.nextly?.singles ?? []) as string[];
    const short = {
      ...manifest,
      nextly: {
        ...manifest.nextly,
        singles: singles.filter(single => single !== "site-style"),
      },
    };
    expect(checkPluginPackageDeclaration(short, pageBuilder())).toEqual([
      expect.stringContaining('"site-style"'),
    ]);
  });
});
