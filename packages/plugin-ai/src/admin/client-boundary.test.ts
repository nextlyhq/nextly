/**
 * The AI settings pages' entry (`@nextlyhq/plugin-ai/admin`) brings nothing
 * into the admin's bundle but React, the plugin SDK's admin parts and core's
 * browser-safe config helpers: never the AI SDK, zod, a Node module, or a
 * server module of the package's. Read from the source's imports, walking
 * every module the entry reaches; an import only of types is erased and
 * brings nothing, so it is not followed.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, "client", "index.ts");

/** The bare specifiers the entry may bring in. */
const ALLOWED_PACKAGES = new Set([
  "react",
  "@nextlyhq/plugin-sdk/admin",
  "nextly/config",
]);

/** The package's own modules outside the client folder it may bring in. */
const ALLOWED_OWN = new Set([
  path.join(HERE, "contract.ts"),
  path.join(HERE, "..", "providers", "address-warnings.ts"),
  // The price list's one rule for which dated period is in effect, shared
  // with billing so the page shows the price a run is estimated with.
  path.join(HERE, "..", "budgets", "price-period.ts"),
  // The instructions' limits, their count and their rules over values in
  // hand, shared with the server so the page refuses and counts exactly as a
  // save would. Neither imports anything but each other.
  path.join(HERE, "..", "instructions", "limits.ts"),
  path.join(HERE, "..", "instructions", "rules.ts"),
]);

/** Each specifier a module brings in at run time: imports, re-exports and dynamic imports that aren't of types alone. */
function runtimeSpecifiers(source: string): string[] {
  const found: string[] = [];
  const pattern =
    /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    if (match[2] !== undefined) continue;
    found.push(match[3] ?? "");
  }
  // A dynamic `import("…")` brings the module in at run time too. One inside
  // a type alias (`type T = import("x").Y`) is a type, erased, so a line that
  // declares a type is passed over.
  for (const line of source.split("\n")) {
    if (/^\s*(?:export\s+)?type\s/.test(line)) continue;
    for (const match of line.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
      found.push(match[1] ?? "");
    }
  }
  return found;
}

/** A relative specifier's file. */
function resolveOwn(from: string, specifier: string): string {
  const base = path.resolve(path.dirname(from), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
  ]) {
    if (existsSync(candidate) && !candidate.endsWith(path.sep)) {
      if (candidate === base && !/\.tsx?$/.test(base)) continue;
      return candidate;
    }
  }
  throw new Error(`can't resolve ${specifier} from ${from}`);
}

/** Every module and package the entry reaches. */
function reach(): { modules: Set<string>; packages: Set<string> } {
  const modules = new Set<string>();
  const packages = new Set<string>();
  const queue = [ENTRY];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (modules.has(file)) continue;
    modules.add(file);
    for (const specifier of runtimeSpecifiers(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) queue.push(resolveOwn(file, specifier));
      else packages.add(specifier);
    }
  }
  return { modules, packages };
}

describe("the AI settings pages' entry", () => {
  const { modules, packages } = reach();

  it("reaches its own pages: the walk read the modules it imports", () => {
    expect(modules.size).toBeGreaterThan(5);
    expect([...modules].some(file => file.endsWith("UsagePage.tsx"))).toBe(
      true
    );
  });

  it("brings in only React, the plugin SDK's admin parts and core's config helpers", () => {
    expect([...packages].filter(each => !ALLOWED_PACKAGES.has(each))).toEqual(
      []
    );
  });

  it("brings in none of the package's server modules", () => {
    const client = path.join(HERE, "client") + path.sep;
    expect(
      [...modules].filter(
        file => !file.startsWith(client) && !ALLOWED_OWN.has(file)
      )
    ).toEqual([]);
  });

  it("finds a dynamic import too, a package's or one of the package's own modules", () => {
    expect(
      runtimeSpecifiers(
        'const load = () => import("ai");\nconst page = () => import( "./server/x" );\ntype T = import("zod").ZodType;'
      )
    ).toEqual(["ai", "./server/x"]);
  });

  it("finds a run-time import a type import would hide", () => {
    expect(
      runtimeSpecifiers(
        'import type { A } from "zod";\nimport { b } from "ai";\nexport { c } from "./c";\nexport type { D } from "./d";'
      )
    ).toEqual(["ai", "./c"]);
  });
});
