/**
 * Source-level auth contract for the standalone `nextly/api/*` handlers.
 *
 * Every `./api/*` subpath in package.json is a route surface consumer apps
 * wire onto their public REST API, so each exported HTTP handler must gate
 * through a verified-authentication path (the `route-auth` helpers or the
 * middleware's `requireAuthentication`) or be explicitly allowlisted as
 * public. A presence-only Authorization-header check is not authentication;
 * this suite exists so that pattern can never quietly return.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import type { Node } from "oxc-parser";
import { describe, expect, it } from "vitest";

const PKG_ROOT = join(__dirname, "..", "..", "..");
const SRC_DIR = join(PKG_ROOT, "src");

/**
 * Handlers that are deliberately public, with the reason on record.
 * Anything not listed here must authenticate.
 */
const PUBLIC_ALLOWLIST = new Set<string>([
  // Health probe for monitoring; returns no privileged detail by design.
  "api/health.ts:GET",
  "api/health.ts:HEAD",
  // Single *content* reads serve public frontends (e.g. site settings);
  // the PATCH and schema handlers on the same file authenticate.
  "api/singles-detail.ts:GET",
]);

/**
 * Files whose auth model lives outside the per-handler pattern this test
 * scans for, each verified by its own mechanism.
 */
const SELF_AUTHENTICATING = new Set<string>([
  // Factory API: createMediaHandlers gates every parsed route through
  // requirePermission / its public-reads-only mount model.
  "api/media-handlers.ts",
  // Verifies the access-token JWT directly and 401s anything short of a
  // valid session; exists to report auth/account state.
  "api/auth-state.ts",
]);

function apiSubpathFiles(): string[] {
  const pkg = JSON.parse(
    readFileSync(join(PKG_ROOT, "package.json"), "utf8")
  ) as { exports: Record<string, unknown> };
  return Object.keys(pkg.exports)
    .filter(k => k.startsWith("./api/"))
    .map(k => `api/${k.slice("./api/".length)}.ts`);
}

const VERBS = new Set(["GET", "POST", "PATCH", "PUT", "DELETE", "HEAD"]);

/** The calls that verify who is asking: the `route-auth` helpers and the middleware's own. */
const AUTH_CALL = /^(requireRoute\w*|requireAuthentication)$/;

/** What a module's top level names: each function or initial value, and which are exported. */
function topLevelOf(
  text: string,
  file: string
): { declared: Map<string, Node>; exported: string[] } {
  const declared = new Map<string, Node>();
  const exported: string[] = [];
  for (const statement of parseSource(text, file).program.body) {
    const isExport = statement.type === "ExportNamedDeclaration";
    const named = namesOf(isExport ? statement.declaration : statement);
    for (const [name, node] of named) {
      declared.set(name, node);
      if (isExport) exported.push(name);
    }
  }
  return { declared, exported };
}

/** The names a declaration gives, each with its function or its initial value. */
function namesOf(declaration: Node | null): [string, Node][] {
  if (declaration?.type === "FunctionDeclaration" && declaration.id) {
    return [[declaration.id.name, declaration]];
  }
  if (declaration?.type !== "VariableDeclaration") return [];
  return declaration.declarations.flatMap(({ id, init }): [string, Node][] =>
    id.type === "Identifier" && init ? [[id.name, init]] : []
  );
}

const FUNCTION_TYPES = new Set<string>([
  "ArrowFunctionExpression",
  "FunctionDeclaration",
  "FunctionExpression",
]);

/**
 * Whether a function's own code awaits an auth call. A function written inside it is not its own
 * code: declaring one does not run it.
 */
function awaitsAuth(code: Node): boolean {
  let found = false;
  walk(code, node => {
    if (node !== code && FUNCTION_TYPES.has(node.type)) return false;
    found ||=
      node.type === "AwaitExpression" &&
      node.argument.type === "CallExpression" &&
      node.argument.callee.type === "Identifier" &&
      AUTH_CALL.test(node.argument.callee.name);
  });
  return found;
}

/**
 * Whether a handler authenticates, followed to the function that answers: through the wrappers
 * it is passed to (`claimedWrite(handlePost)`, `withErrorHandler(async …)`) and the module's own
 * `const` or function a name stands for. A name the module does not declare is not trusted.
 */
function authenticates(
  node: Node | undefined,
  declared: ReadonlyMap<string, Node>,
  seen: readonly string[] = []
): boolean {
  switch (node?.type) {
    case "Identifier":
      return (
        !seen.includes(node.name) &&
        authenticates(declared.get(node.name), declared, [...seen, node.name])
      );
    case "CallExpression":
      return node.arguments.some(each => authenticates(each, declared, seen));
    case "ArrowFunctionExpression":
    case "FunctionExpression":
    case "FunctionDeclaration":
      return awaitsAuth(node);
    default:
      return false;
  }
}

/**
 * The HTTP handlers a module exports by name (`export const POST = …`, `export function GET`),
 * and those of them with no awaited auth call in their own code. Only the handler's own function
 * counts, so a check in a neighbouring handler does not cover it. Read from the syntax tree, so a
 * mention in a comment or a string is not a call.
 */
function handlersOf(
  text: string,
  file: string
): { handlers: string[]; unchecked: string[] } {
  const { declared, exported } = topLevelOf(text, file);
  const handlers = exported.filter(name => VERBS.has(name));
  return {
    handlers,
    unchecked: handlers.filter(
      name => !authenticates(declared.get(name), declared)
    ),
  };
}

describe("api route auth contract", () => {
  it("exposes only files that exist as api subpaths", () => {
    for (const file of apiSubpathFiles()) {
      expect(
        () => readFileSync(join(SRC_DIR, file), "utf8"),
        `${file} is exported but missing`
      ).not.toThrow();
    }
  });

  it("no exported api module references a presence-only header gate", () => {
    for (const file of apiSubpathFiles()) {
      const src = readFileSync(join(SRC_DIR, file), "utf8");
      expect(src, `${file} references requireAuthHeader`).not.toContain(
        "requireAuthHeader"
      );
    }
  });

  it("follows a wrapped handler to its own code, and reports one with no check", () => {
    const checked = "await requireRoutePermission(request, slug);";
    const module = (patch: string): string =>
      [
        `const handlePatch = withErrorHandler(async request => { ${patch} });`,
        "export const PATCH = claimedWrite(handlePatch);",
        `const handleDelete = withErrorHandler(async request => { ${checked} });`,
        "export const DELETE = claimedWrite(handleDelete);",
      ].join("\n");
    const unchecked = (patch: string): string[] =>
      handlersOf(module(patch), "fixture.ts").unchecked;

    expect(handlersOf(module(checked), "fixture.ts")).toEqual({
      handlers: ["PATCH", "DELETE"],
      unchecked: [],
    });
    // No check of its own: the one DELETE makes, just below, does not cover it.
    expect(unchecked("return save(request);")).toEqual(["PATCH"]);
    // Named in a comment or a string, or called and not awaited.
    expect(unchecked(`/* ${checked} */ return save(request);`)).toEqual([
      "PATCH",
    ]);
    expect(unchecked(`log("${checked}"); return save(request);`)).toEqual([
      "PATCH",
    ]);
    expect(
      unchecked("void requireRoutePermission(request, slug); return save();")
    ).toEqual(["PATCH"]);
    // Made only by a function written inside the handler, in each form one can take.
    for (const inner of [
      `const check = async () => { ${checked} };`,
      `const check = async function () { ${checked} };`,
      `async function check() { ${checked} }`,
      `const check = { async run() { ${checked} } };`,
    ]) {
      expect(unchecked(`${inner} return save(request);`), inner).toEqual([
        "PATCH",
      ]);
      expect(unchecked(`${inner} ${checked} return save(request);`)).toEqual(
        []
      );
    }
    // A wrapper of something the module does not declare is not taken on trust.
    expect(
      handlersOf("export const POST = claimedWrite(imported);", "fixture.ts")
        .unchecked
    ).toEqual(["POST"]);
  });

  it("every exported HTTP handler authenticates or is allowlisted public", () => {
    const offenders: string[] = [];
    for (const file of apiSubpathFiles()) {
      if (SELF_AUTHENTICATING.has(file)) continue;
      const { unchecked } = handlersOf(
        readFileSync(join(SRC_DIR, file), "utf8"),
        file
      );
      offenders.push(
        ...unchecked
          .map(verb => `${file}:${verb}`)
          .filter(key => !PUBLIC_ALLOWLIST.has(key))
      );
    }

    expect(
      offenders,
      `handlers without a verified auth gate: ${offenders.join(", ")}`
    ).toEqual([]);
  });
});
