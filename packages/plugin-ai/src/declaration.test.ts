/**
 * The package's declaration, the `nextly` key of its package.json, against
 * the plugin's own definition and the entry `nextly plugins add` places it
 * from, so the two cannot be published disagreeing.
 */
import { readFileSync } from "node:fs";

import { checkPluginPackageDeclaration } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import * as entry from "./index";
import { ai } from "./index";
import { usualKeyVariables } from "./providers/catalog";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { nextly?: Record<string, unknown> };

const plugin = () => ai({ providers: [{ kind: "openai" }] });

describe("the package's declaration", () => {
  it("agrees with the plugin's definition and the entry it is placed from", () => {
    expect(
      checkPluginPackageDeclaration(manifest, plugin(), {
        databases: ["postgresql", "mysql", "sqlite"],
        exports: entry,
      })
    ).toEqual([]);
  });

  it("is held to the definition: a table it leaves out is named", () => {
    // The control: the same check over a declaration missing one of the
    // package's tables reports it, so the pass above is the check's verdict.
    const tables = (manifest.nextly?.tables ?? []) as string[];
    const short = {
      ...manifest,
      nextly: { ...manifest.nextly, tables: tables.filter(t => t !== "cache") },
    };
    expect(checkPluginPackageDeclaration(short, plugin())).toEqual([
      expect.stringContaining('"cache"'),
    ]);
  });

  it("lists each provider's usual key variable, none required and every one secret", () => {
    const env = (manifest.nextly?.env ?? []) as {
      name: string;
      required: boolean;
      secret: boolean;
    }[];
    expect(env.map(variable => variable.name).sort()).toEqual(
      usualKeyVariables().sort()
    );
    expect(env.every(variable => !variable.required && variable.secret)).toBe(
      true
    );
  });
});
