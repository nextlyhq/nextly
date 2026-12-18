/**
 * What `nextly plugins update` reads of the site's config without loading
 * it: the packages it imports, and the options a plugin's entry gives.
 *
 * An update never edits the plugin's entry in the config. The newer version
 * is checked with the options the entry sets, a plain value as written; a
 * newer version that asks for an option the entry does not set at all is
 * refused before anything is installed, with what to add.
 *
 * @module cli/commands/plugins-update/listed-options
 */
import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { projectPath } from "../../dry-run";
import { pluginUpdateOptionNotSet } from "../../errors/areas/plugins-update";
import { compiledIntoBundle } from "../../utils/config-bundler";
import { readProgram } from "../generate-widget/config-edit";
import { listedOptions } from "../plugins-add/config-registration";
import type { PackageManifest } from "../plugins-add/installed-package";
import {
  readDeclaration,
  type InstallOption,
} from "../plugins-add/registration";

/** The plugin's entry in the config, and the options it gives as plain values. */
export type ListedOptions = ReturnType<typeof listedOptions>;

/**
 * The entry of `packageName`'s plugin in `file`, read without loading it;
 * nothing where the file is missing, can't be read or does not list it.
 */
export async function listedOptionsIn(input: {
  file: string | undefined;
  packageName: string;
  exportName: string | undefined;
}): Promise<ListedOptions> {
  if (input.file === undefined) return undefined;
  const text = await readFile(input.file, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const { parse } = await import("@babel/parser");
  return listedOptions({ ...input, text, parser: parse });
}

/**
 * The value an option set by an expression is checked with: a stand-in of
 * its format. The add's declaration check calls the plugin with its
 * options to read its definition; the config keeps the expression, which
 * the add's load and health checks then run the newer version with.
 */
function standIn(name: string, option: InstallOption): string {
  return option.format === "url" ? "https://example.com" : `<${name}>`;
}

/**
 * The value an entry sets an option to, where the update can know it: as
 * written, or the environment variable it reads, as this run's environment
 * has it, which is the one the add's apply runs with.
 */
function valueOf(listed: ListedOptions, option: string): string | undefined {
  const variable = listed?.fromEnv[option];
  return (
    listed?.values[option] ??
    (variable === undefined ? undefined : process.env[variable])
  );
}

/**
 * Each option `manifest` asks for, as `<name>=<value>`, for the add's checks
 * and its apply in a process of its own: a plain value as the entry writes
 * it, so it is checked as given; the value of an environment variable it
 * reads; and a stand-in of the option's format for one the entry sets in
 * any other way (another expression, a variable, an object built
 * elsewhere) or a variable that is not set. An
 * option the entry does not set at all refuses the update, naming each. An
 * entry the update can't find (one listed through a file of the project's
 * own) is taken to set every option, as the load and health checks then
 * show.
 */
export function optionsToCheckWith(input: {
  listed: ListedOptions;
  manifest: PackageManifest;
  cwd: string;
  file: string | undefined;
  name: string;
}): string[] {
  const declared = readDeclaration(input.manifest);
  if (declared.kind !== "declared") return [];
  const options = declared.registration.options;
  const { listed } = input;
  const sets = (option: string) =>
    listed === undefined ||
    listed.unread === "all" ||
    listed.values[option] !== undefined ||
    listed.unread.includes(option);
  const missing = Object.keys(options).filter(option => !sets(option));
  if (missing.length > 0) {
    throw pluginUpdateOptionNotSet({
      name: input.name,
      version:
        typeof input.manifest.version === "string"
          ? input.manifest.version
          : "",
      file:
        input.file === undefined
          ? "nextly.config.ts"
          : projectPath(input.cwd, input.file),
      local: listed?.local ?? declared.registration.localName,
      options: missing,
    });
  }
  return Object.entries(options).map(
    ([option, asked]) =>
      `${option}=${valueOf(listed, option) ?? standIn(option, asked)}`
  );
}

/** The packages a config imports, and whether every file of the project's own it imports was read. */
export interface ConfigImports {
  packages: ReadonlySet<string>;
  complete: boolean;
}

/** The most files of the project's own the update reads behind a config. */
const MOST_FILES = 200;

/** The extensions a file of the project's own may be imported without. */
const EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

/** The file a relative import names, as a bundler finds it; nothing where none is there. */
async function localFile(
  from: string,
  source: string
): Promise<string | undefined> {
  const base = resolve(dirname(from), source);
  const candidates = [
    base,
    ...EXTENSIONS.map(extension => `${base}${extension}`),
    ...EXTENSIONS.map(extension => join(base, `index${extension}`)),
  ];
  for (const candidate of candidates) {
    const found = await stat(candidate).catch(() => undefined);
    if (found?.isFile() === true) return candidate;
  }
  return undefined;
}

/** The sources a program imports or re-exports a value from. */
export function sourcesIn(
  program: Exclude<ReturnType<typeof readProgram>, { unread: string }>
): string[] {
  return program.body.flatMap(node => {
    if (node.type === "ImportDeclaration") {
      return node.importKind === "type" ? [] : [node.source.value];
    }
    if (
      (node.type === "ExportNamedDeclaration" ||
        node.type === "ExportAllDeclaration") &&
      node.source !== null &&
      node.source !== undefined &&
      node.exportKind !== "type"
    ) {
      return [node.source.value];
    }
    return [];
  });
}

/**
 * The packages `file` imports a value from, read without loading it, and
 * through each file of the project's own it imports (`./plugins`), in turn:
 * the plugins a site registers come from these. `complete` is false where a
 * file of its own could not be found or read, or one imports something only
 * when it runs. Nothing where the config
 * itself is missing or can't be read.
 */
export async function importedPackages(
  file: string | undefined
): Promise<ConfigImports | undefined> {
  if (file === undefined) return undefined;
  const { parse } = await import("@babel/parser");
  const first = await sourcesOf(file, parse);
  if (first === undefined) return undefined;
  const walk: Walk = {
    packages: new Set(),
    seen: new Set([file]),
    queue: [{ file, sources: first.sources }],
    complete: !first.atRunTime,
    parse,
  };
  for (
    let next = walk.queue.shift();
    next !== undefined;
    next = walk.queue.shift()
  ) {
    for (const source of next.sources) await follow(walk, next.file, source);
  }
  return { packages: walk.packages, complete: walk.complete };
}

/** The package an import names: `@acme/notes` for `@acme/notes/server`, `seo` for `seo/admin`. */
export function packageOf(source: string): string {
  const parts = source.split("/");
  return (source.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join(
    "/"
  );
}

/** What reading a config through its own files has found so far. */
interface Walk {
  packages: Set<string>;
  seen: Set<string>;
  queue: { file: string; sources: string[] }[];
  complete: boolean;
  parse: Parameters<typeof readProgram>[1];
}

/**
 * Takes one source `from` imports: a package is noted; a file of the
 * project's own is read next, once, within the bound; one that can't be
 * found or read leaves the walk incomplete.
 */
async function follow(walk: Walk, from: string, source: string): Promise<void> {
  // A file of the project's own as the config's loader tells one: a
  // relative or absolute path; anything else names a package.
  if (!compiledIntoBundle(source)) {
    walk.packages.add(packageOf(source));
    return;
  }
  const local =
    walk.seen.size < MOST_FILES ? await localFile(from, source) : undefined;
  if (local === undefined) {
    walk.complete = false;
    return;
  }
  if (walk.seen.has(local)) return;
  walk.seen.add(local);
  const read = await sourcesOf(local, walk.parse);
  if (read === undefined || read.atRunTime) walk.complete = false;
  if (read !== undefined)
    walk.queue.push({ file: local, sources: read.sources });
}

/**
 * Whether `node` imports a module only when the code runs: an `import(...)`
 * or `require(...)` call, or TypeScript's `import x = require(...)`.
 */
function importsAtRunTime(node: { type?: unknown }): boolean {
  if (node.type === "ImportExpression") return true;
  // TypeScript's `import x = require("...")`, a require under another name.
  if (node.type === "TSImportEqualsDeclaration") {
    const reference = (node as { moduleReference?: { type?: unknown } })
      .moduleReference;
    return reference?.type === "TSExternalModuleReference";
  }
  if (node.type !== "CallExpression") return false;
  const callee = (node as { callee?: { type?: unknown; name?: unknown } })
    .callee;
  return (
    callee?.type === "Import" ||
    (callee?.type === "Identifier" && callee.name === "require")
  );
}

/** Whether any node of the parsed code, comments aside, imports a module only when it runs. */
function hasRunTimeImport(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasRunTimeImport);
  if (typeof node !== "object" || node === null) return false;
  if (importsAtRunTime(node)) return true;
  return Object.entries(node).some(
    ([key, value]) =>
      key !== "leadingComments" &&
      key !== "trailingComments" &&
      key !== "innerComments" &&
      hasRunTimeImport(value)
  );
}

/**
 * The sources `file` imports or re-exports a value from, and whether it
 * also imports something only when it runs, which the walk can't follow;
 * nothing where it can't be read.
 */
async function sourcesOf(
  file: string,
  parser: Parameters<typeof readProgram>[1]
): Promise<{ sources: string[]; atRunTime: boolean } | undefined> {
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const program = readProgram(text, parser);
  if ("unread" in program) return undefined;
  return {
    sources: sourcesIn(program),
    atRunTime: hasRunTimeImport(program.body),
  };
}
