/**
 * What `nextly plugins update` reads of a project's files without loading
 * any of them: each module a file loads, by its imports and re-exports and
 * the plain names it loads when it runs, followed through the files of the
 * project's own it loads, in turn. The site's config read this way says
 * which plugins it registers; a `next.config` file, whether the Next.js
 * build still needs a Labs package a graduation takes out.
 *
 * @module cli/commands/plugins-update/import-walk
 */
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";

import { compiledIntoBundle } from "../../utils/config-bundler";
import { readProgram } from "../generate-widget/config-edit";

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

/**
 * The TypeScript files a JavaScript path may name, in the order esbuild,
 * which builds the config, tries them: TypeScript's ESM imports name the
 * `.js` file a `.ts` one compiles to.
 */
const TYPESCRIPT_FOR: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".ts", ".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

/**
 * The file a relative import names, as the config build finds it: the path
 * itself, then the TypeScript file behind a JavaScript path, then the path
 * with each extension, then its folder's index; nothing where none is there.
 */
async function localFile(
  from: string,
  source: string
): Promise<string | undefined> {
  const base = resolve(dirname(from), source);
  const extension = extname(base);
  const stem = base.slice(0, base.length - extension.length);
  const candidates = [
    base,
    ...(TYPESCRIPT_FOR[extension] ?? []).map(each => `${stem}${each}`),
    ...EXTENSIONS.map(each => `${base}${each}`),
    ...EXTENSIONS.map(each => join(base, `index${each}`)),
  ];
  for (const candidate of candidates) {
    const found = await stat(candidate).catch(() => undefined);
    if (found?.isFile() === true) return candidate;
  }
  return undefined;
}

/** Whether every binding of an import or re-export is a type: `{ type A, type B }`. */
function onlyTypes(specifiers: readonly { type: string }[]): boolean {
  return (
    specifiers.length > 0 &&
    specifiers.every(each => {
      const kinds = each as { importKind?: unknown; exportKind?: unknown };
      return kinds.importKind === "type" || kinds.exportKind === "type";
    })
  );
}

/**
 * The sources a program imports or re-exports a value from. An import or
 * re-export of types alone loads nothing when the code runs; a side-effect
 * import, and one that mixes values and types, does.
 */
function sourcesIn(
  program: Exclude<ReturnType<typeof readProgram>, { unread: string }>
): string[] {
  return program.body.flatMap(node => {
    if (node.type === "ImportDeclaration") {
      return node.importKind === "type" || onlyTypes(node.specifiers)
        ? []
        : [node.source.value];
    }
    if (
      (node.type === "ExportNamedDeclaration" ||
        node.type === "ExportAllDeclaration") &&
      node.source !== null &&
      node.source !== undefined &&
      node.exportKind !== "type" &&
      !(node.type === "ExportNamedDeclaration" && onlyTypes(node.specifiers))
    ) {
      return [node.source.value];
    }
    return [];
  });
}

/** What reading a file and the files of the project's own it loads found. */
export interface ImportWalk {
  /** Each package any of them loads, by its name. */
  packages: ReadonlySet<string>;
  /** Each file of the project's own one of them loads that could not be found, read or parsed. */
  unread: readonly string[];
  /** Whether one of them loads a module by a name only known when it runs. */
  atRunTime: boolean;
}

/**
 * Reads `file` and, in turn, each file of the project's own it loads (by
 * an import, a re-export, or a `require`, `import()` or `import x =
 * require()` of a plain string), once each and within a bound, without
 * loading any of them. Nothing where `file` itself can't be read or parsed.
 */
export async function walkImports(
  file: string
): Promise<ImportWalk | undefined> {
  const { parse } = await import("@babel/parser");
  const first = await loadsOf(file, parse);
  if (first === undefined) return undefined;
  const walk: Walk = {
    packages: new Set(),
    seen: new Set([file]),
    queue: [{ file, sources: first.sources }],
    unread: [],
    atRunTime: first.atRunTime,
    parse,
  };
  for (
    let next = walk.queue.shift();
    next !== undefined;
    next = walk.queue.shift()
  ) {
    for (const source of next.sources) await follow(walk, next.file, source);
  }
  return {
    packages: walk.packages,
    unread: walk.unread,
    atRunTime: walk.atRunTime,
  };
}

/**
 * The packages `file` imports a value from, read through each file of the
 * project's own it loads (`./plugins`), in turn: the plugins a site
 * registers come from these. `complete` is false where a file of its own
 * could not be found or read, or one loads a module by a name only known
 * when it runs. Nothing where the config itself is missing or can't be
 * read.
 */
export async function importedPackages(
  file: string | undefined
): Promise<ConfigImports | undefined> {
  if (file === undefined) return undefined;
  const walk = await walkImports(file);
  if (walk === undefined) return undefined;
  return {
    packages: walk.packages,
    complete: walk.unread.length === 0 && !walk.atRunTime,
  };
}

/** The package an import names: `@acme/notes` for `@acme/notes/server`, `seo` for `seo/admin`. */
function packageOf(source: string): string {
  const parts = source.split("/");
  return (source.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join(
    "/"
  );
}

/** What reading a file through its own files has found so far. */
interface Walk {
  packages: Set<string>;
  seen: Set<string>;
  queue: { file: string; sources: string[] }[];
  unread: string[];
  atRunTime: boolean;
  parse: Parameters<typeof readProgram>[1];
}

/**
 * Takes one source `from` loads: a package is noted; a file of the
 * project's own is read next, once, within the bound; one that can't be
 * found, read or parsed is noted as unread.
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
    walk.unread.push(resolve(dirname(from), source));
    return;
  }
  if (walk.seen.has(local)) return;
  walk.seen.add(local);
  const read = await loadsOf(local, walk.parse);
  if (read === undefined) {
    walk.unread.push(local);
    return;
  }
  if (read.atRunTime) walk.atRunTime = true;
  walk.queue.push({ file: local, sources: read.sources });
}

/** What the code loads when it runs: each plain module name, and whether one is only known then. */
interface RunTimeLoads {
  names: string[];
  computed: boolean;
}

/**
 * The module a node loads when it runs, where it is one: an `import(...)`
 * or `require(...)` call, or TypeScript's `import x = require(...)`. Its
 * name where it is a plain string, else no name: one known only then.
 */
function runTimeLoad(node: {
  type?: unknown;
}): { name: string | undefined } | undefined {
  const each = node as {
    type?: unknown;
    callee?: { type?: unknown; name?: unknown };
    arguments?: { type?: unknown; value?: unknown }[];
    source?: { type?: unknown; value?: unknown };
    moduleReference?: {
      type?: unknown;
      expression?: { type?: unknown; value?: unknown };
    };
  };
  const named = (
    argument: { type?: unknown; value?: unknown } | undefined
  ) => ({
    name:
      argument?.type === "StringLiteral" && typeof argument.value === "string"
        ? argument.value
        : undefined,
  });
  if (each.type === "ImportExpression") return named(each.source);
  if (each.type === "TSImportEqualsDeclaration") {
    return each.moduleReference?.type === "TSExternalModuleReference"
      ? named(each.moduleReference.expression)
      : undefined;
  }
  const loads =
    each.type === "CallExpression" &&
    (each.callee?.type === "Import" ||
      (each.callee?.type === "Identifier" && each.callee.name === "require"));
  return loads ? named(each.arguments?.[0]) : undefined;
}

/** Every module the parsed code loads when it runs, comments aside. */
function runTimeLoads(node: unknown, found: RunTimeLoads): RunTimeLoads {
  if (Array.isArray(node)) {
    for (const each of node) runTimeLoads(each, found);
    return found;
  }
  if (typeof node !== "object" || node === null) return found;
  const load = runTimeLoad(node);
  if (load !== undefined) {
    if (load.name === undefined) found.computed = true;
    else found.names.push(load.name);
  }
  for (const [key, value] of Object.entries(node)) {
    if (!key.endsWith("Comments")) runTimeLoads(value, found);
  }
  return found;
}

/**
 * The modules `file` loads, by its imports and re-exports and by the plain
 * names it loads when it runs, and whether it loads one by a name only
 * known then; nothing where it can't be read or parsed.
 */
async function loadsOf(
  file: string,
  parser: Parameters<typeof readProgram>[1]
): Promise<{ sources: string[]; atRunTime: boolean } | undefined> {
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const program = readProgram(text, parser);
  if ("unread" in program) return undefined;
  const runTime = runTimeLoads(program.body, { names: [], computed: false });
  return {
    sources: [...sourcesIn(program), ...runTime.names],
    atRunTime: runTime.computed,
  };
}
