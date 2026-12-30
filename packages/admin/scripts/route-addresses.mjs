/**
 * The admin's addresses, read from the one module that writes them.
 *
 * Read with the repository's own parser rather than imported: the module is
 * TypeScript, which a check must not need built or transpiled. A check that
 * knows the addresses from here still knows them when a build leaves neither
 * their names nor their module behind.
 *
 * @module scripts/route-addresses
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  literalText,
  parseSource,
  walk,
} from "@nextlyhq/module-specifiers/parse-source";

const CONSTANTS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../src/constants"
);

/** The admin's addresses, the one place its paths are written, each an export of its own. */
export const ROUTE_PATHS = join(CONSTANTS, "route-paths.ts");

/** An expression without the `as const` (or other assertion) wrapped round it. */
function unwrapped(node) {
  return node?.type === "TSAsExpression" ||
    node?.type === "TSSatisfiesExpression"
    ? unwrapped(node.expression)
    : node;
}

/** What the variable `name` is declared as in `program`, its assertions unwrapped. */
export function declared(program, name) {
  let init;
  walk(program, node => {
    if (node.type === "VariableDeclarator" && node.id?.name === name) {
      init = unwrapped(node.init);
    }
  });
  return init;
}

/**
 * The path the address `key` holds in the source of the admin's addresses.
 *
 * Anything other than one literal path under that name is refused, so a
 * renamed address or a computed path fails the run instead of being guessed.
 */
export function routeFromPaths(text, fileName, key) {
  const value = literalText(declared(parseSource(text, fileName).program, key));
  if (value === null) {
    throw new Error(`${fileName} declares no literal path ${key}.`);
  }
  return value;
}

/** The names one statement exports as variables: `export const A = …, B = …`. */
function exportedVariables(statement) {
  return statement.type === "ExportNamedDeclaration" &&
    statement.declaration?.type === "VariableDeclaration"
    ? statement.declaration.declarations.map(({ id }) => id.name)
    : [];
}

/**
 * Every address in the source whose name matches `named`, by its name. One
 * that is no literal path is refused, and so is a source that has none.
 */
export function addressesNamed(text, fileName, named) {
  const names = parseSource(text, fileName)
    .program.body.flatMap(exportedVariables)
    .filter(name => named.test(name));
  if (names.length === 0) {
    throw new Error(`${fileName} exports no address named ${String(named)}.`);
  }
  return new Map(
    names.map(name => [name, routeFromPaths(text, fileName, name)])
  );
}

/** The schema builder's addresses, by their names in the source. */
export function builderAddresses() {
  return addressesNamed(
    readFileSync(ROUTE_PATHS, "utf8"),
    ROUTE_PATHS,
    /^BUILDER_/
  );
}
