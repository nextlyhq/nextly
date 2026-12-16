/**
 * Wrapping the export of a project's `next.config` in the function a plugin
 * names, such as `withNextly`, as `nextly plugins add` registers a plugin in
 * `nextly.config.ts`: only where the file's own structure proves the place.
 *
 * The export is found as one of these shapes:
 *
 * - `export default nextConfig;`, a name;
 * - `export default { ... };`, an object literal, with or without
 *   `satisfies NextConfig` or `as NextConfig`;
 * - `export default withMDX(nextConfig);`, a call to another wrapper, which
 *   the new one wraps in turn;
 * - `module.exports = ...;`, any of the three in a CommonJS file.
 *
 * Anything else, such as a config exported as a function of the build phase,
 * `export { config as default }`, a second export, a name the import would
 * collide with, or a file that does not parse, leaves the file byte for byte
 * as it was, and the lines to add are returned for the person to place. A
 * file whose export is wrapped in the function already is left as it is.
 *
 * @module cli/commands/plugins-add/next-config-edit
 */
import { isNode, nameOf } from "../generate-widget/bindings";
import {
  type ConfigParser,
  type Insertion,
  type Program,
  importInsertion,
  inserted,
  readProgram,
} from "../generate-widget/config-edit";

import { bindsName } from "./config-registration";

export interface NextConfigWrapInput {
  /** The file, as a path from the project, for messages. */
  file: string;
  text: string;
  parser: ConfigParser;
  /** The package the wrapper is imported from. */
  from: string;
  /** The wrapper's export, which is also the name it is bound to. */
  wrapper: string;
}

export type NextConfigWrapEdit =
  /** The file with its export wrapped. */
  | { kind: "edit"; after: string }
  /** The export is wrapped in the function already. */
  | { kind: "wrapped" }
  /** Why the file was left as it was, and the lines to add by hand. */
  | { kind: "manual"; reason: string; lines: string[] };

/** A node of the syntax tree, read field by field. */
type SyntaxNode = { type: string; start?: number | null; end?: number | null };

/** A key's or member's name, written as a name or a string; nothing for a computed one. */
function keyName(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === "Identifier") return String(node.name);
  if (node.type === "StringLiteral") return String(node.value);
  return undefined;
}

/** The kinds of expression the edit wraps: a name, an object literal, a call. */
const WRAPPABLE = new Set(["Identifier", "ObjectExpression", "CallExpression"]);

/** The TypeScript forms that only state a type, read through to their expression. */
const TYPED = new Set([
  "TSSatisfiesExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
]);

/** The expression a typed one states the type of, as far as it goes. */
function untyped(node: unknown): unknown {
  let at = node;
  while (isNode(at) && TYPED.has(at.type)) at = at.expression;
  return at;
}

/** Whether `node` is a `module.exports = ...` statement. */
function isModuleExports(node: unknown): boolean {
  if (!isNode(node) || node.type !== "ExpressionStatement") return false;
  const assignment = node.expression;
  if (!isNode(assignment) || assignment.type !== "AssignmentExpression") {
    return false;
  }
  const left = assignment.left;
  return (
    isNode(left) &&
    left.type === "MemberExpression" &&
    isNode(left.object) &&
    left.object.type === "Identifier" &&
    left.object.name === "module" &&
    left.computed !== true &&
    keyName(left.property) === "exports"
  );
}

/** Whether the file exports anything as its default some other way than one `export default`. */
function otherDefaultExport(program: Program): boolean {
  return program.body.some(
    node =>
      node.type === "ExportNamedDeclaration" &&
      node.specifiers.some(each => nameOf(each.exported) === "default")
  );
}

/** What the file exports: the expression and whether the file is CommonJS, or why it can't be read. */
function exportedValue(
  program: Program
): { value: SyntaxNode; commonJs: boolean } | { reason: string } {
  if (otherDefaultExport(program)) {
    return { reason: "exports its config by name as `default`" };
  }
  const defaults = program.body.filter(
    node => node.type === "ExportDefaultDeclaration"
  );
  const assigned = program.body.filter(isModuleExports);
  if (defaults.length + assigned.length !== 1) {
    return {
      reason:
        defaults.length + assigned.length === 0
          ? "has no `export default` or `module.exports =` to wrap"
          : "exports its config more than once",
    };
  }
  const [declaration] = defaults;
  const value: unknown =
    declaration === undefined
      ? (assigned[0] as { expression: { right: unknown } }).expression.right
      : declaration.declaration;
  const inner = untyped(value);
  if (!isNode(value) || !isNode(inner) || !WRAPPABLE.has(inner.type)) {
    return {
      reason:
        "exports something other than a name, an object or a call, such as a function of the build phase",
    };
  }
  return { value, commonJs: declaration === undefined };
}

/** The names the file's imports from `from` bind its export `wrapper` to. */
function importBindings(
  program: Program,
  from: string,
  wrapper: string
): string[] {
  return program.body.flatMap(node =>
    node.type === "ImportDeclaration" && node.source.value === from
      ? node.specifiers
          .filter(
            binding =>
              binding.type === "ImportSpecifier" &&
              binding.importKind !== "type" &&
              nameOf(binding.imported) === wrapper
          )
          .map(binding => binding.local.name)
      : []
  );
}

/** Whether `init` is `require(from)`. */
function isRequireOf(init: unknown, from: string): boolean {
  if (!isNode(init) || init.type !== "CallExpression") return false;
  const [argument] = Array.isArray(init.arguments) ? init.arguments : [];
  return (
    keyName(init.callee) === "require" &&
    isNode(argument) &&
    argument.type === "StringLiteral" &&
    argument.value === from
  );
}

/** The names `const { wrapper } = require(from)` binds, taken apart from the module. */
function requireBindings(
  program: Program,
  from: string,
  wrapper: string
): string[] {
  return program.body.flatMap(node =>
    node.type === "VariableDeclaration"
      ? node.declarations.flatMap(declarator =>
          isRequireOf(declarator.init, from) &&
          declarator.id.type === "ObjectPattern"
            ? declarator.id.properties.flatMap(property =>
                property.type === "ObjectProperty" &&
                !property.computed &&
                keyName(property.key) === wrapper &&
                property.value.type === "Identifier"
                  ? [property.value.name]
                  : []
              )
            : []
        )
      : []
  );
}

/** The names the file binds `wrapper` from `from` to: an import, or a `require` taken apart. */
function wrapperBindings(
  program: Program,
  from: string,
  wrapper: string
): string[] {
  return [
    ...importBindings(program, from, wrapper),
    ...requireBindings(program, from, wrapper),
  ];
}

/** Whether the exported value, or a call it wraps, is a call to one of `names`. */
function wrappedIn(value: unknown, names: readonly string[]): boolean {
  let at = untyped(value);
  while (isNode(at) && at.type === "CallExpression") {
    const callee = at.callee;
    if (isNode(callee) && callee.type === "Identifier") {
      if (names.includes(String(callee.name))) return true;
    }
    at = untyped(Array.isArray(at.arguments) ? at.arguments[0] : undefined);
  }
  return false;
}

/** The line that binds the wrapper: an import, or a `require` in a CommonJS file. */
function bindingLine(from: string, wrapper: string, commonJs: boolean): string {
  return commonJs
    ? `const { ${wrapper} } = require("${from}");`
    : `import { ${wrapper} } from "${from}";`;
}

/** The two lines that wrap the export, for a person to add by hand. */
export function manualWrapLines(
  from: string,
  wrapper: string,
  commonJs = false
): string[] {
  return [
    bindingLine(from, wrapper, commonJs),
    commonJs
      ? `module.exports = ${wrapper}(/* your config */);`
      : `export default ${wrapper}(/* your config */);`,
  ];
}

/** Where the binding line goes: after the last import, or at the top below any directive. */
function bindingInsertion(program: Program, line: string): Insertion {
  const lastImport = program.body
    .filter(node => node.type === "ImportDeclaration")
    .at(-1);
  if (lastImport?.end != null) return importInsertion(lastImport.end, line);
  const directive = program.directives.at(-1);
  return directive?.end != null
    ? { at: directive.end, text: `\n${line}` }
    : { at: 0, text: `${line}\n` };
}

/** The edit that wraps the file's export, or why it was not made and what to add. */
export function nextConfigWrapEdit(
  input: NextConfigWrapInput
): NextConfigWrapEdit {
  const manual = (reason: string, commonJs = false): NextConfigWrapEdit => ({
    kind: "manual",
    reason: `${input.file} ${reason}`,
    lines: manualWrapLines(input.from, input.wrapper, commonJs),
  });
  const program = readProgram(input.text, input.parser);
  if ("unread" in program) {
    return manual(`could not be read (${program.unread})`);
  }
  const exported = exportedValue(program);
  if ("reason" in exported) return manual(exported.reason);
  const { value, commonJs } = exported;
  const bound = wrapperBindings(program, input.from, input.wrapper);
  if (wrappedIn(value, bound)) return { kind: "wrapped" };
  const existing = bound[0];
  if (existing === undefined && bindsName(program, input.wrapper)) {
    return manual(
      `already uses the name ${input.wrapper} for something else`,
      commonJs
    );
  }
  if (typeof value.start !== "number" || typeof value.end !== "number") {
    return manual("has no position to place the wrap at", commonJs);
  }
  const local = existing ?? input.wrapper;
  const after = inserted(input.text, [
    { at: value.start, text: `${local}(` },
    { at: value.end, text: ")" },
    ...(existing === undefined
      ? [
          bindingInsertion(
            program,
            bindingLine(input.from, input.wrapper, commonJs)
          ),
        ]
      : []),
  ]);
  return { kind: "edit", after };
}
