import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import * as entry from "../index";

const engineDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = resolve(engineDir, "..");

/** Every TypeScript file under `dir`, skipping the engine's own folder. */
function filesOutsideEngine(dir: string): string[] {
  const files: string[] = [];
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      if (path !== engineDir) files.push(...filesOutsideEngine(path));
    } else if (/\.tsx?$/.test(item.name)) {
      files.push(path);
    }
  }
  return files;
}

/** The relative module paths a file imports or re-exports. */
function relativeImports(source: string): string[] {
  const found: string[] = [];
  const pattern = /(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']*)["']/g;
  for (const match of source.matchAll(pattern)) found.push(match[1]);
  return found;
}

describe("the engine's entry", () => {
  it("does not export the builder that takes any tool table", () => {
    expect(Object.keys(entry)).not.toContain("toolSetWithTable");
    expect(Object.keys(entry)).toContain("buildToolSet");
  });

  it("is the only part of the engine the rest of the plugin imports", () => {
    const reachingIn: string[] = [];
    for (const file of filesOutsideEngine(srcDir)) {
      for (const specifier of relativeImports(readFileSync(file, "utf8"))) {
        const target = resolve(dirname(file), specifier);
        const inside = relative(engineDir, target);
        const intoEngine = !inside.startsWith("..") && inside !== "";
        const viaEntry = inside === "index" || inside === `index.js`;
        if (intoEngine && !viaEntry) {
          reachingIn.push(
            `${relative(srcDir, file).split(sep).join("/")}: ${specifier}`
          );
        }
      }
    }
    expect(reachingIn).toEqual([]);
  });
});
