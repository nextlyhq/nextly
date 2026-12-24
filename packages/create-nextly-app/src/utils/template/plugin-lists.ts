/**
 * The plugins a project's config lists, read from its source, and the
 * install steps they need.
 */

import path from "path";

import { parse } from "@babel/parser";
import type { Node, ObjectProperty, Program } from "@babel/types";
import fs from "fs-extra";

/**
 * The plugins a Nextly config registers, by package name: each binding it
 * imports from a `@nextlyhq/plugin-*` package (the SDK aside) that a
 * `plugins: [...]` list in it names, however deep in an element. Read with
 * the parser the Next config step uses, so nested brackets, either quote and
 * default or aliased imports are read as the compiler reads them. First-party
 * plugins register under their package name, which is what
 * `nextly plugins install` takes. Throws for a config that does not parse,
 * since every template's must.
 *
 * Exported for the test that holds every template's config to its build.
 */
export function configuredPlugins(
  configText: string,
  file = "nextly.config.ts"
): string[] {
  return readPluginLists(configText, file).packages;
}

/** Parses a config, naming the file when it does not parse. */
function parseConfigProgram(configText: string, file: string): Program {
  try {
    return parse(configText, {
      sourceType: "module",
      plugins: ["typescript", "jsx"],
    }).program;
  } catch (error) {
    throw new Error(
      `${file} cannot be parsed (${(error as Error).message}), so the plugins its build must install cannot be read.`
    );
  }
}

/** Each binding imported from a module `matches` accepts, to that module's name. */
function bindingsImportedFrom(
  program: Program,
  matches: (source: string) => boolean
): Map<string, string> {
  const bindings = new Map<string, string>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    if (!matches(statement.source.value)) continue;
    for (const specifier of statement.specifiers) {
      bindings.set(specifier.local.name, statement.source.value);
    }
  }
  return bindings;
}

const isPluginPackage = (source: string): boolean =>
  source.startsWith("@nextlyhq/plugin-") && source !== "@nextlyhq/plugin-sdk";

/** What a config's `plugins` lists hold: the packages, and whether a binding from its own source is among them. */
function readPluginLists(
  configText: string,
  file: string
): { packages: string[]; ownPlugin: boolean } {
  const program = parseConfigProgram(configText, file);
  const fromPackage = bindingsImportedFrom(program, isPluginPackage);
  const packages = new Set<string>();
  for (const name of identifiersInPluginLists(program, file)) {
    const pkg = fromPackage.get(name);
    if (pkg !== undefined) packages.add(pkg);
  }
  // A plugin the site wrote itself is a binding imported from a path of its
  // own. Only an entry counts: an identifier inside a package's options isn't one.
  const local = bindingsImportedFrom(program, source => source.startsWith("."));
  const ownPlugin = namesInPluginEntries(program, file).some(
    name => local.has(name) && !fromPackage.has(name)
  );
  return { packages: [...packages], ownPlugin };
}

/**
 * The `nextly plugins install` steps a project's build runs, read from its
 * config. A plugin package is installed by name, and the build says which. A
 * plugin the site wrote itself has no package name to give, and a production
 * boot refuses it like any other when nothing has installed it, so a config
 * that lists one installs with `--all`, which reads the names from the config.
 * Exported for the test that holds every template's config to its build.
 */
export function pluginInstallSteps(
  configText: string,
  file = "nextly.config.ts"
): string[] {
  const { packages, ownPlugin } = readPluginLists(configText, file);
  if (ownPlugin) return ["nextly plugins install --all"];
  return packages.map(pkg => `nextly plugins install ${pkg}`);
}

/** Every identifier inside the value of each `plugins: [...]` property, in source order. */
function identifiersInPluginLists(program: Node, file: string): string[] {
  const names: string[] = [];
  walkNodes(program, node => {
    if (!isPluginList(node, file)) return;
    walkNodes(node.value, inner => {
      if (inner.type === "Identifier") names.push(inner.name);
    });
  });
  return names;
}

/**
 * The binding each entry of a `plugins: [...]` list is, as written: `seo` for
 * `seo` or `seo({ ... })`. Narrower than {@link identifiersInPluginLists},
 * which also sees the identifiers inside an entry's options.
 */
function namesInPluginEntries(program: Node, file: string): string[] {
  const names: string[] = [];
  walkNodes(program, node => {
    if (!isPluginList(node, file) || node.value.type !== "ArrayExpression") {
      return;
    }
    for (const element of node.value.elements) {
      if (element?.type === "Identifier") names.push(element.name);
      else if (
        element?.type === "CallExpression" &&
        element.callee.type === "Identifier"
      ) {
        names.push(element.callee.name);
      }
    }
  });
  return names;
}

/**
 * A `plugins: [...]` property, by an identifier or a string key. A `plugins`
 * property written any other way, such as a variable holding the list, a call
 * or a spread inside it, is
 * refused rather than read as no plugins: the build would then install none
 * while the runtime registers them, and the production boot would refuse.
 * Every template writes its list in place, which the test of their builds
 * holds them to.
 */
function isPluginList(node: Node, file: string): node is ObjectProperty {
  if (node.type !== "ObjectProperty") return false;
  const key = node.key;
  const named =
    (key.type === "Identifier" && key.name === "plugins") ||
    (key.type === "StringLiteral" && key.value === "plugins");
  const inPlace =
    node.value.type === "ArrayExpression" &&
    node.value.elements.every(element => element?.type !== "SpreadElement");
  if (named && !inPlace) {
    throw new Error(
      `${file} sets \`plugins\` to something other than a list written in place (a variable, a call or a spread), so the plugins its build must install cannot be read.`
    );
  }
  return named;
}

/**
 * Calls `visit` on `root` and every syntax node below it, parents first. The
 * types step reads a config's `typescript.outputFile` with it too.
 */
export function walkNodes(root: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(root)) {
    for (const child of root) walkNodes(child, visit);
    return;
  }
  if (!isNode(root)) return;
  visit(root);
  for (const [key, child] of Object.entries(root)) {
    if (key !== "loc") walkNodes(child, visit);
  }
}

/** Whether a value is a syntax node: an object with a string `type`. */
function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

/**
 * The plugin install steps the scaffolded PROJECT's build needs, read from
 * the finished project as {@link projectHasSearchIndexScript} is: a template
 * offers more than one config, so only the file the copy wrote can say. None
 * when there is no config, or no project on disk to ask.
 */
export async function projectPluginInstalls(
  targetDir?: string
): Promise<string[]> {
  if (targetDir === undefined) return [];
  const config = path.join(targetDir, "nextly.config.ts");
  return (await fs.pathExists(config))
    ? pluginInstallSteps(await fs.readFile(config, "utf-8"), config)
    : [];
}
