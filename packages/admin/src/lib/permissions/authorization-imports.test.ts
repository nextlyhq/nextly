/**
 * The permission checks reach no page module, the route table included. They run in the rail,
 * which every screen draws, and a page module they imported would join every screen's first frame
 * with whatever it imports in turn. The route table does reach the first frame by the router's own
 * path, so this holds the part that can hold: permissions code stays off the pages.
 *
 * Read by walking the imports a build would follow from `authorization.ts`: each value import and
 * dynamic `import()`, in this package's own source, by its relative path or the `@admin/` alias.
 * Type-only imports leave nothing in the bundle, so they are not followed.
 *
 * @module lib/permissions/authorization-imports.test
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseSync } from "oxc-parser";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/** The file a specifier names in this package's source, or null for one outside it. */
function resolveIn(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@admin/")
    ? path.join(SRC, specifier.slice("@admin/".length))
    : specifier.startsWith(".")
      ? path.resolve(path.dirname(from), specifier)
      : null;
  if (base === null) return null;
  for (const extension of EXTENSIONS) {
    const file = base + extension;
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
}

/** The specifiers of a file's value imports, re-exports and dynamic imports. */
function valueImportsOf(file: string): string[] {
  const code = readFileSync(file, "utf8");
  const { module, program } = parseSync(file, code);
  const found: string[] = [];
  for (const declaration of module.staticImports) {
    // A bare import, or one naming any value, is followed; one of types alone is not.
    if (
      declaration.entries.length === 0 ||
      declaration.entries.some(entry => !entry.isType)
    ) {
      found.push(declaration.moduleRequest.value);
    }
  }
  for (const declaration of module.staticExports) {
    for (const entry of declaration.entries) {
      if (entry.moduleRequest !== null && !entry.isType) {
        found.push(entry.moduleRequest.value);
      }
    }
  }
  // A dynamic import's address as the parser decoded it, so one written with escapes resolves as
  // the build would read it. Only a written-out address is followed; a computed one names no file.
  if (module.dynamicImports.length > 0)
    found.push(...dynamicAddressesIn(program));
  return found;
}

/** A node of the parsed tree, as far as its type and children are read here. */
type Node = { type?: unknown; [key: string]: unknown };

/** The written-out addresses of every `import()` in a parsed tree, decoded. */
function dynamicAddressesIn(root: unknown): string[] {
  const found: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    const node = value as Node;
    if (node.type === "ImportExpression") {
      const source = node.source as Node | undefined;
      if (source?.type === "Literal" && typeof source.value === "string") {
        found.push(source.value);
      } else if (
        source?.type === "TemplateLiteral" &&
        Array.isArray(source.expressions) &&
        source.expressions.length === 0 &&
        Array.isArray(source.quasis)
      ) {
        const cooked = (source.quasis[0] as { value?: { cooked?: unknown } })
          ?.value?.cooked;
        if (typeof cooked === "string") found.push(cooked);
      }
    }
    for (const key of Object.keys(node)) {
      if (key !== "type") visit(node[key]);
    }
  };
  visit(root);
  return found;
}

/** Every file of this package's source reachable from `entry` by value imports. */
function reachableFrom(entry: string): Set<string> {
  const seen = new Set<string>([entry]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    for (const specifier of valueImportsOf(file)) {
      const next = resolveIn(file, specifier);
      if (next !== null && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

describe("the permission checks' imports", () => {
  it("reach no page module", () => {
    const reached = [
      ...reachableFrom(path.join(SRC, "lib/permissions/authorization.ts")),
    ]
      // In the same spelling on every system: `path.relative` separates by `\` on Windows.
      .map(file => path.relative(SRC, file).split(path.sep).join("/"));
    // The control: the walk reads past the file itself.
    expect(reached).toContain("constants/routes.ts");
    expect(reached.filter(file => file.startsWith("pages/"))).toEqual([]);
  });
});
