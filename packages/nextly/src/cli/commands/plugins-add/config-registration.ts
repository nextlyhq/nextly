/**
 * Registering an installed plugin in a site's config: the import of its
 * export, and an entry in the `plugins` list of the one `defineConfig({ ... })`
 * call the file makes.
 *
 * Read with the parser and the rules `generate:widget` lists a widget with,
 * so the file's own structure has to prove the place: one `defineConfig`
 * call, given an object literal that writes `plugins` once as a list literal
 * with no spread. A config without `plugins` gets one. Anything else, a name
 * the import would collide with, or a file that does not parse, leaves the
 * file byte for byte as it was, and the lines to add are returned for the
 * person to place.
 *
 * A plugin is listed once: a config with an entry that is the plugin's export
 * imported from the package, under its own name or an alias, as a value
 * (`seo`) or a call (`seo({ ... })`), is left as it is, whatever options it
 * gives.
 *
 * @module cli/commands/plugins-add/config-registration
 */
import { isNode, declaredNames, nameOf } from "../generate-widget/bindings";
import {
  type ConfigParser,
  type ImportDeclaration,
  type Insertion,
  type MemberValue,
  type ObjectExpression,
  type Program,
  importInsertion,
  indentAt,
  inserted,
  member,
  readProgram,
  rootObject,
} from "../generate-widget/config-edit";

export interface PluginRegistrationInput {
  /** The config file, for messages. */
  file: string;
  text: string;
  /** What the file is read with. */
  parser: ConfigParser;
  /** The package the plugin is imported from. */
  packageName: string;
  /** The export the plugin is, `default` for a default export. */
  exportName: string;
  /** The name a new import binds it to; a named export's is its own name. */
  localName: string;
  /** The entry for `plugins`, given the name the plugin is bound to. */
  entry: (local: string) => string;
}

export type PluginRegistrationEdit =
  /** The file with the plugin registered. */
  | { kind: "edit"; after: string }
  /** The file already lists the plugin, bound as `local`. */
  | { kind: "listed"; local: string }
  /** Why the file was left as it was, and the lines to add by hand. */
  | { kind: "manual"; reason: string; lines: string[] };

type ArrayValue = Extract<MemberValue, { type: "ArrayExpression" }>;

/** The file's value imports from `packageName`, each binding by its local name. */
function packageImports(
  program: Program,
  packageName: string
): ImportDeclaration[] {
  return program.body.filter(
    (node): node is ImportDeclaration =>
      node.type === "ImportDeclaration" &&
      node.source.value === packageName &&
      node.importKind !== "type"
  );
}

/**
 * Every local name the file binds `exportName` to as a value, aliases
 * included. Another export of the same package is another plugin, or not one.
 */
function bindingsOf(
  imports: readonly ImportDeclaration[],
  exportName: string
): string[] {
  const names: string[] = [];
  for (const declaration of imports) {
    for (const binding of declaration.specifiers) {
      const bindsIt =
        exportName === "default"
          ? binding.type === "ImportDefaultSpecifier"
          : binding.type === "ImportSpecifier" &&
            binding.importKind !== "type" &&
            nameOf(binding.imported) === exportName;
      if (bindsIt) names.push(binding.local.name);
    }
  }
  return names;
}

/**
 * Whether the file binds `name` in any way: a declaration or any import.
 * Shared with the `next.config` wrap, which binds a name by the same rule.
 */
export function bindsName(program: Program, name: string): boolean {
  return program.body.some(node => {
    if (node.type === "ImportDeclaration") {
      return node.specifiers.some(binding => binding.local.name === name);
    }
    return declaredNames(node).includes(name);
  });
}

/** The binding an entry of the list is: `seo` for `seo` and for `seo(...)`. */
function entryBinding(element: ArrayValue["elements"][number]): string | null {
  if (element?.type === "Identifier") return element.name;
  if (
    element?.type === "CallExpression" &&
    isNode(element.callee) &&
    element.callee.type === "Identifier"
  ) {
    return element.callee.name;
  }
  return null;
}

/** Where the entry goes in a list literal: after its last element, or inside it when empty. */
function listInsertion(
  text: string,
  list: ArrayValue,
  entry: string
): Insertion | undefined {
  const last = list.elements.at(-1);
  if (last === undefined || last === null) {
    return typeof list.start === "number"
      ? { at: list.start + 1, text: entry }
      : undefined;
  }
  if (typeof last.start !== "number" || typeof last.end !== "number") {
    return undefined;
  }
  // A list written one entry per line keeps that shape: the new entry goes on
  // a line of its own at the last entry's indentation. A trailing comma after
  // the last entry is left where it is, so it then follows the new one.
  const multiline = text
    .slice(list.start ?? last.start, last.start)
    .includes("\n");
  return multiline
    ? { at: last.end, text: `,\n${indentAt(text, last.start)}${entry}` }
    : { at: last.end, text: `, ${entry}` };
}

/** A `plugins` list added as the first property of the root object. */
function newListInsertion(
  text: string,
  root: ObjectExpression,
  entry: string
): Insertion | undefined {
  if (typeof root.start !== "number") return undefined;
  const indent = `${indentAt(text, root.start)}  `;
  return { at: root.start + 1, text: `\n${indent}plugins: [${entry}],` };
}

/** What the lines a person adds by hand are made from. */
type RegistrationLinesInput = Pick<
  PluginRegistrationInput,
  "packageName" | "exportName" | "localName" | "entry"
>;

/** The import line for the plugin, bound to `local`. */
function importLine(input: RegistrationLinesInput, local: string): string {
  const binding =
    input.exportName === "default"
      ? local
      : local === input.exportName
        ? `{ ${local} }`
        : `{ ${input.exportName} as ${local} }`;
  return `import ${binding} from "${input.packageName}";`;
}

/** The two lines that register the plugin, for a person to add by hand. */
export function manualRegistrationLines(
  input: RegistrationLinesInput
): string[] {
  return [
    importLine(input, input.localName),
    `plugins: [${input.entry(input.localName)}]`,
  ];
}

/** The edit that registers the plugin, or why it was not made and what to add. */
export function pluginRegistrationEdit(
  input: PluginRegistrationInput
): PluginRegistrationEdit {
  const manual = (reason: string): PluginRegistrationEdit => ({
    kind: "manual",
    reason,
    lines: manualRegistrationLines(input),
  });
  const program = readProgram(input.text, input.parser);
  if ("unread" in program) {
    return manual(`${input.file} could not be read (${program.unread})`);
  }
  const root = rootObject(program, "defineConfig");
  if (root === undefined) {
    return manual(
      `${input.file} does not make exactly one defineConfig({ ... }) call given an object`
    );
  }
  const list = member(root, "plugins");
  if (list === undefined) {
    return manual(
      `${input.file} could hold \`plugins\` where it cannot be read: in a spread, a computed key or more than once`
    );
  }
  if (
    list !== null &&
    (list.type !== "ArrayExpression" ||
      list.elements.some(element => element?.type === "SpreadElement"))
  ) {
    return manual(
      `${input.file} sets \`plugins\` to something other than a list written in place`
    );
  }

  const bound = bindingsOf(
    packageImports(program, input.packageName),
    input.exportName
  );
  const listed = (list?.elements ?? [])
    .map(entryBinding)
    .find((name): name is string => name !== null && bound.includes(name));
  if (listed !== undefined) return { kind: "listed", local: listed };

  const existing = bound[0];
  if (existing === undefined && bindsName(program, input.localName)) {
    return manual(
      `${input.file} already uses the name ${input.localName} for something else`
    );
  }
  const local = existing ?? input.localName;
  const entry = input.entry(local);
  const place =
    list === null
      ? newListInsertion(input.text, root, entry)
      : listInsertion(input.text, list, entry);
  if (place === undefined) {
    return manual(`${input.file} has no position to place the entry at`);
  }
  const lastImport = program.body
    .filter(node => node.type === "ImportDeclaration")
    .at(-1);
  const after = inserted(input.text, [
    place,
    ...(existing === undefined
      ? [importInsertion(lastImport?.end ?? 0, importLine(input, local))]
      : []),
  ]);
  return { kind: "edit", after };
}

/**
 * The options an entry gives as plain values, those it gives otherwise
 * (`all` for a call it can't read), and, of those, each read straight from
 * an environment variable (`process.env.NAME`), by the variable's name.
 */
type GivenOptions = {
  values: Record<string, string>;
  unread: string[] | "all";
  fromEnv: Record<string, string>;
};

/** An entry that gives no options. */
const NOTHING_READ: GivenOptions = { values: {}, unread: [], fromEnv: {} };

/** Whether `node` is `process.env`, written as a plain member. */
function isProcessEnv(node: { type: string }): boolean {
  if (node.type !== "MemberExpression") return false;
  const member = node as Extract<
    Extract<
      ObjectExpression["properties"][number],
      { type: "ObjectProperty" }
    >["value"],
    { type: "MemberExpression" }
  >;
  return (
    !member.computed &&
    member.object.type === "Identifier" &&
    member.object.name === "process" &&
    member.property.type === "Identifier" &&
    member.property.name === "env"
  );
}

/** The variable a value reads as `process.env.NAME` or `process.env["NAME"]`; nothing for any other. */
function envVariable(
  property: ObjectExpression["properties"][number]
): string | undefined {
  if (property.type !== "ObjectProperty") return undefined;
  const { value } = property;
  if (value.type !== "MemberExpression" || !isProcessEnv(value.object)) {
    return undefined;
  }
  const key = value.property;
  if (!value.computed) return key.type === "Identifier" ? key.name : undefined;
  return key.type === "StringLiteral" ? key.value : undefined;
}

/** A property's name, written as a name or a string; nothing for a computed or spread one. */
function propertyName(
  property: ObjectExpression["properties"][number]
): string | undefined {
  if (property.type !== "ObjectProperty" || property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  return property.key.type === "StringLiteral" ? property.key.value : undefined;
}

/** A property's value where it is a plain string: a string literal, or a template with no parts. */
function plainString(
  property: ObjectExpression["properties"][number]
): string | undefined {
  if (property.type !== "ObjectProperty") return undefined;
  const { value } = property;
  if (value.type === "StringLiteral") return value.value;
  if (value.type === "TemplateLiteral" && value.expressions.length === 0) {
    return value.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/** What one object literal of options gives, property by property. */
function givenIn(options: ObjectExpression): GivenOptions {
  const values: Record<string, string> = {};
  const unread: string[] = [];
  const fromEnv: Record<string, string> = {};
  for (const property of options.properties) {
    const name = propertyName(property);
    if (name === undefined) return { ...NOTHING_READ, unread: "all" };
    const value = plainString(property);
    if (value !== undefined) {
      values[name] = value;
      continue;
    }
    unread.push(name);
    const variable = envVariable(property);
    if (variable !== undefined) fromEnv[name] = variable;
  }
  return { values, unread, fromEnv };
}

/** What an entry of the list gives: nothing for a value or an empty call, else its one object literal. */
function givenBy(entry: ArrayValue["elements"][number]): GivenOptions {
  if (entry?.type !== "CallExpression") return NOTHING_READ;
  const [first, ...rest] = entry.arguments;
  if (first === undefined) return NOTHING_READ;
  return first.type === "ObjectExpression" && rest.length === 0
    ? givenIn(first)
    : { ...NOTHING_READ, unread: "all" };
}

/** Every local name the file binds `exportName` to, or any value import from the package where it is undefined. */
function boundNames(
  program: Program,
  packageName: string,
  exportName: string | undefined
): string[] {
  const imports = packageImports(program, packageName);
  if (exportName !== undefined) return bindingsOf(imports, exportName);
  return imports.flatMap(declaration =>
    declaration.specifiers
      .filter(binding => binding.type !== "ImportNamespaceSpecifier")
      .map(binding => binding.local.name)
  );
}

/**
 * The options a listed plugin's entry gives, as written: `seo({ siteUrl:
 * "https://example.com" })` gives `siteUrl`. A value other than a plain
 * string (a variable, an expression, a template with parts) is named in
 * `unread`, and so is every option where the entry is a call given anything
 * but one object literal. Nothing where the file can't be read or does not
 * list the plugin. `exportName` undefined takes any value import from the
 * package.
 */
export function listedOptions(input: {
  text: string;
  parser: ConfigParser;
  packageName: string;
  exportName: string | undefined;
}): ({ local: string } & GivenOptions) | undefined {
  const program = readProgram(input.text, input.parser);
  if ("unread" in program) return undefined;
  const root = rootObject(program, "defineConfig");
  const list = root === undefined ? undefined : member(root, "plugins");
  if (list?.type !== "ArrayExpression") return undefined;
  const bound = boundNames(program, input.packageName, input.exportName);
  for (const entry of list.elements) {
    const local = entryBinding(entry);
    if (local !== null && bound.includes(local)) {
      return { local, ...givenBy(entry) };
    }
  }
  return undefined;
}
