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
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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

/** The parsed module record of a file, as `oxc-parser` gives it. */
type ModuleRecord = ReturnType<typeof parseSync>["module"];

/** The addresses of a module's imports that name a value: a bare import too, not types alone. */
function staticValueImports(module: ModuleRecord): string[] {
  return module.staticImports
    .filter(
      declaration =>
        declaration.entries.length === 0 ||
        declaration.entries.some(entry => !entry.isType)
    )
    .map(declaration => declaration.moduleRequest.value);
}

/** The addresses of a module's re-exports of values. */
function valueReExports(module: ModuleRecord): string[] {
  return module.staticExports.flatMap(declaration =>
    declaration.entries.flatMap(entry =>
      entry.moduleRequest !== null && !entry.isType
        ? [entry.moduleRequest.value]
        : []
    )
  );
}

/** The specifiers of a file's value imports, re-exports and dynamic imports. */
function valueImportsOf(file: string): string[] {
  const { module, program } = parseSync(file, readFileSync(file, "utf8"));
  return [
    ...staticValueImports(module),
    ...valueReExports(module),
    // A dynamic import's address as the parser decoded it, so one written with escapes resolves
    // as the build would read it. Only a written-out address is followed; a computed one is not.
    ...(module.dynamicImports.length > 0 ? dynamicAddressesIn(program) : []),
  ];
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

  it("follows a dynamic import to a page, however its address is written", () => {
    // The guard's other half: a regression that stopped following `import()` would leave the
    // case above passing. The fixture is written outside the source, so nothing imports it and
    // no build or audit reads it; its `@admin/` addresses resolve into the source all the same.
    const folder = mkdtempSync(path.join(tmpdir(), "authorization-imports-"));
    try {
      const entry = path.join(folder, "dynamic-imports.ts");
      writeFileSync(
        entry,
        [
          'export const plain = () => import("@admin/pages/(auth)/login");',
          'export const escaped = () => import("@admin/\\u0070ages/(auth)/register");',
          "export const template = () => import(`@admin/pages/(auth)/setup`);",
        ].join("\n"),
        { flag: "wx" }
      );
      const reached = [...reachableFrom(entry)].map(file =>
        path.relative(SRC, file).split(path.sep).join("/")
      );
      expect(reached).toEqual(
        expect.arrayContaining([
          "pages/(auth)/login.tsx",
          "pages/(auth)/register.tsx",
          "pages/(auth)/setup.tsx",
        ])
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
