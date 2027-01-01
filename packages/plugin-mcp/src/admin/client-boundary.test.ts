/**
 * The admin pages' entry (`@nextlyhq/plugin-mcp/admin`) brings nothing into
 * the admin's bundle but React and the plugin SDK's admin parts: never a
 * server module of the package's, its protocol library, zod or a Node module.
 * Read from the source, from the entry on; an import of types alone is erased
 * and brings nothing.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** What `source` imports or re-exports while it runs, types left out. */
function importedBy(source: string): string[] {
  const statement =
    /^(?:import|export)\s(?!type\s)(?:[^;"']*?\sfrom\s)?["']([^"']+)["']/gm;
  const loaded = /\bimport\(\s*["']([^"']+)["']\s*\)/g;
  return [...source.matchAll(statement), ...source.matchAll(loaded)].map(
    ([, specifier = ""]) => specifier
  );
}

/** Every module of the package, and every other package, the entry reaches. */
function reached(): { modules: string[]; packages: string[] } {
  const modules = new Set([path.join(HERE, "index.ts")]);
  const packages = new Set<string>();
  for (const file of modules) {
    for (const specifier of importedBy(readFileSync(file, "utf8"))) {
      if (!specifier.startsWith(".")) {
        packages.add(specifier);
        continue;
      }
      const base = path.resolve(path.dirname(file), specifier);
      const found = [`${base}.ts`, `${base}.tsx`].find(existsSync);
      if (found === undefined) throw new Error(`${specifier} from ${file}`);
      modules.add(found);
    }
  }
  return {
    modules: [...modules].map(file => path.relative(HERE, file)),
    packages: [...packages].sort(),
  };
}

describe("the admin pages' entry", () => {
  it("brings in only React, the SDK's admin parts and its own modules", () => {
    const { modules, packages } = reached();
    expect(packages).toEqual(["@nextlyhq/plugin-sdk/admin", "react"]);
    // The walk went all the way, and never out of this folder.
    expect(modules).toContain(path.join("consent", "own-headers.ts"));
    expect(modules).toContain(path.join("connect", "app-steps.ts"));
    expect(modules).toContain(path.join("by-hand", "refusals.ts"));
    expect(modules.filter(file => file.startsWith(".."))).toEqual([]);
  });

  it("is read by its imports as they run", () => {
    expect(
      importedBy(
        'import type { A } from "a";\nimport { b } from "b";\nexport { c } from "./c";\nimport "d";\nconst e = () => import("e");\n'
      )
    ).toEqual(["b", "./c", "d", "e"]);
  });
});
