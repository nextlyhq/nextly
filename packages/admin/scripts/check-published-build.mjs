#!/usr/bin/env node

/**
 * What `@nextlyhq/admin` publishes, read as a production application gets it.
 *
 * The package is published prebuilt, and its build settles what a user sees:
 * built in development mode, it shows production users an error's message and
 * stack trace and the query developer tools, and dials a route that exists
 * only on a development server. The unit suites import the source and the
 * playground loads the source, so a build that came out wrong passes them all.
 * This reads the built files instead.
 *
 * It answers for the PACKED package, since that is what an application
 * installs: every file the export map names must be in it, and only code the
 * export map's entries reach is judged. Reach matters. A correct build still
 * holds the developer tools' code, in a chunk nothing imports, so a search of
 * every file would report a build that shows them to nobody.
 *
 * Each module is folded for production before its imports are followed:
 * `process.env.NODE_ENV` becomes "production" and the code that leaves dead is
 * dropped, which is what an application's own production build does to it. A
 * package that leaves the mode to the application is therefore judged by what
 * a production application keeps of it.
 *
 * The schema builder: EVERY PAGE OF THE BUILDER IS IN THE PACKAGE, and one that
 * is missing is refused. One package serves a development site and a production
 * one, so what keeps the builder out of production is never this build: who may
 * open a page of it is decided while the admin runs, by the server's
 * `showBuilder`, off in production whatever the configuration says, and the
 * guard each of those routes is wrapped in. A package without the pages would
 * take the builder from every development site.
 *
 * A page that is missing from the route table is seen however the table is
 * written. A deletion as the package loads is seen where its code names the
 * table: a table wrapped in a call, as in `Object.freeze({ … })`, hides a
 * deletion by name, and so does one made by a function handed on without a
 * name.
 *
 * ⚠️ The limit, stated rather than covered badly. The error boxes and the
 * developer tools are recognised by text they contain, listed below. A new
 * development-only box with other text is not recognised. What keeps the list
 * honest is the `--must-fail-with` run in CI: the admin is built in development
 * mode and this check must report both kinds on it, so a text that was renamed
 * away fails there instead of passing quietly here.
 *
 * Usage:
 *   node scripts/check-published-build.mjs
 *       packs this package and checks the packed files
 *   node scripts/check-published-build.mjs --packed <dir>
 *       checks a directory holding a package as it would be packed
 *   node scripts/check-published-build.mjs --packed <dir> --must-fail-with <kind,...>
 *       succeeds only if the check reports every named kind
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { minify } from "terser";
import {
  literalText,
  parseSource,
  walk,
} from "@nextlyhq/module-specifiers/parse-source";

import { moduleReader } from "./module-texts.mjs";
import { builderAddresses } from "./route-addresses.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The expression a build or an application replaces with its mode. */
const MODE = "process.env.NODE_ENV";

const SCRIPT = /\.[cm]?js$/;

/**
 * Text only the development-only error boxes hold: the page-level box that
 * shows an error's message and stack, and the section and boundary boxes that
 * show its message.
 */
export const ERROR_DETAIL_TEXTS = ["View technical details", "Error details"];

/** The class prefix every element of the query developer tools carries. */
export const DEVELOPER_TOOLS_MARKER = "tsqd-";

// ---------------------------------------------------------------------------
// The export map
// ---------------------------------------------------------------------------

/**
 * Every file an export map names, with the entry that names it.
 *
 * A key that starts with a dot is an entry (`.`, `./lib/x`); any other key is a
 * condition under one (`types`, `import`, `default`), nested to any depth.
 */
export function exportTargets(exportsField, entry = ".") {
  if (typeof exportsField === "string") {
    return [{ entry, target: posix.normalize(exportsField) }];
  }
  return Object.entries(exportsField ?? {}).flatMap(([key, value]) =>
    exportTargets(value, key.startsWith(".") ? key : entry)
  );
}

function isFile(path) {
  return existsSync(path) && statSync(path).isFile();
}

/** The export map's targets the package does not hold. */
export function missingTargets(packageDir, targets) {
  return targets.filter(({ target }) => !isFile(join(packageDir, target)));
}

/** The scripts the export map names and the package holds, each once. */
export function scriptEntries(packageDir, targets) {
  const scripts = targets
    .map(({ target }) => target)
    .filter(target => SCRIPT.test(target) && isFile(join(packageDir, target)));
  return [...new Set(scripts)];
}

// ---------------------------------------------------------------------------
// What the entries reach
// ---------------------------------------------------------------------------

/**
 * A module as an application's production build leaves it.
 *
 * Only the folding is switched on: the mode is replaced, the comparisons made
 * constant by that are evaluated, and the branches they leave dead are
 * dropped. Every other compression is off, on purpose: what is judged below is
 * the package's own code, not what a compressor would make of it.
 *
 * A module that never mentions the mode is returned as it is: there is nothing
 * to fold, and running megabytes of already-minified code through a compressor
 * to learn that would be most of this check's run time.
 */
export async function foldForProduction(code) {
  if (!code.includes(MODE)) return code;
  const folded = await minify(code, {
    module: true,
    mangle: false,
    compress: {
      defaults: false,
      global_defs: { [MODE]: "production" },
      evaluate: true,
      comparisons: true,
      booleans: true,
      conditionals: true,
      dead_code: true,
    },
    format: { comments: false },
  });
  return folded.code ?? "";
}

/**
 * A module's syntax tree, with the code its offsets point into.
 *
 * Where a node sits decides what it means below — whether a stream is opened
 * inside a function or as the module loads — so the readers walk it with the
 * chain of nodes above each one. The shared walk is iterative: minified code
 * chains thousands of expressions into one, and a tree that deep overflows the
 * call stack of anything that recurses into it.
 */
function parse(file, code) {
  return { code, program: parseSource(code, file).program };
}

function staticSpecifier(node) {
  const from =
    node.type === "ImportDeclaration" ||
    node.type === "ExportNamedDeclaration" ||
    node.type === "ExportAllDeclaration";
  return from ? literalText(node.source) : null;
}

function dynamicSpecifier(node) {
  return node.type === "ImportExpression" ? literalText(node.source) : null;
}

/** The files inside the package a module imports, statically or on demand. */
export function importsOf(tree) {
  const specifiers = [];
  walk(tree.program, node => {
    const specifier = staticSpecifier(node) ?? dynamicSpecifier(node);
    if (specifier?.startsWith(".")) specifiers.push(specifier);
  });
  return specifiers;
}

async function readModule(packageDir, file) {
  const path = join(packageDir, file);
  if (!isFile(path)) return null;
  const code = await foldForProduction(readFileSync(path, "utf8"));
  return { code, tree: parse(file, code) };
}

/**
 * The modules the entries reach, and the imports that lead to no file.
 *
 * Files are named relative to the package, with `/`, on every platform.
 */
export async function reachableModules(packageDir, entries) {
  const modules = new Map();
  const missing = [];
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop();
    if (modules.has(file) || missing.includes(file)) continue;
    const module = await readModule(packageDir, file);
    if (!module) {
      missing.push(file);
      continue;
    }
    modules.set(file, module);
    const from = posix.dirname(file);
    queue.push(...importsOf(module.tree).map(to => posix.join(from, to)));
  }
  return { modules, missing };
}

// ---------------------------------------------------------------------------
// What the reached code would do
// ---------------------------------------------------------------------------

function textFindings(file, code, kind, texts, what) {
  return texts
    .filter(text => code.includes(text))
    .map(text => ({ kind, message: `${file} ${what}: it holds "${text}"` }));
}

/** Functions in every spelling: methods, constructors and accessors are function expressions under their key. */
const FUNCTIONS = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

/**
 * Whether the function at `ancestors[at]` is called where it is written, as
 * `(() => { … })()` is: its parent, seen through one pair of parentheses, is a
 * call with it as the callee.
 */
function calledOnTheSpot(ancestors, at) {
  let callee = ancestors[at];
  let parent = ancestors[at - 1];
  if (parent?.type === "ParenthesizedExpression") {
    callee = parent;
    parent = ancestors[at - 2];
  }
  return parent?.type === "CallExpression" && parent.callee === callee;
}

/** The functions around a node that have to be called for it to run, each with the name it is kept under. */
function waitedFor(ancestors) {
  return ancestors.flatMap((node, at) => {
    if (!FUNCTIONS.has(node.type) || calledOnTheSpot(ancestors, at)) return [];
    const holder = ancestors[at - 1];
    const kept = holder?.type === "VariableDeclarator" ? holder.id.name : null;
    return [{ node, name: node.id?.name ?? kept }];
  });
}

/** Whether a node runs only when some function is called, not as its module loads. */
function runsOnlyWhenCalled(ancestors) {
  return waitedFor(ancestors).length > 0;
}

function opensStream(node) {
  return (
    node.type === "NewExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "EventSource"
  );
}

/**
 * Streams opened as a module loads.
 *
 * The reload stream is meant to open only once the running server has said it
 * is a development server, which the admin learns inside a function. One
 * opened at load is opened in every application, on every host.
 */
export function eagerStreams(file, tree) {
  const found = [];
  walk(tree.program, (node, ancestors) => {
    if (opensStream(node) && !runsOnlyWhenCalled(ancestors)) {
      found.push({
        kind: "eager-reload-stream",
        message: `${file} opens a stream as it loads: ${tree.code.slice(node.start, node.end).slice(0, 80)}`,
      });
    }
  });
  return found;
}

/** A plain `key: value` property, as opposed to a shorthand, a method or an accessor. */
function isAssignment(node) {
  return (
    node.type === "Property" &&
    node.kind === "init" &&
    !node.method &&
    !node.shorthand
  );
}

function isNamed(property, name) {
  return (
    property.type === "Property" &&
    !property.computed &&
    property.key.type === "Identifier" &&
    property.key.name === name
  );
}

function hasComponent(value) {
  return (
    value.type === "ObjectExpression" &&
    value.properties.some(property => isNamed(property, "component"))
  );
}

/** The expression that gives a route its address, where `node` is an entry of the route table. */
function routeAddress(node) {
  if (!isAssignment(node) || !hasComponent(node.value)) return null;
  return node.computed || node.key.type === "Literal" ? node.key : null;
}

/** What `node` deletes by a computed name, `{ object, property }`, or null. */
function removalOf(node) {
  const removes =
    node.type === "UnaryExpression" &&
    node.operator === "delete" &&
    node.argument.type === "MemberExpression" &&
    node.argument.computed;
  return removes ? node.argument : null;
}

/**
 * Whether anything in the package calls each function a removal waits for: by
 * the function itself, whatever name another chunk gives it, or by its name in
 * its own file. A call from inside the function doesn't count. Any other does,
 * whether or not it runs as the package loads: a page reported wrongly is
 * looked at, and one missed is published.
 */
function isCalled(modules, reader, { file, waits }) {
  return waits.every(({ node: wanted, name }) => {
    for (const [from, { tree }] of modules) {
      let called = false;
      walk(tree.program, (node, ancestors) => {
        if (called || node === wanted) return false;
        called =
          node.type === "CallExpression" &&
          ((from === file && name && node.callee.name === name) ||
            reader.valueOf(from, node.callee, ancestors) === wanted);
        return true;
      });
      if (called) return true;
    }
    return false;
  });
}

/**
 * The addresses the route table serves, and those it deletes as the package
 * loads, each as the text the build spells it with.
 *
 * An address is served when the table has an entry with a component under it.
 * Its text alone proves nothing: links to a page outlive the page. The table is
 * the object such an entry stands in, so the same address deleted from any
 * other object takes no page away.
 */
export function routesServed(modules) {
  const reader = moduleReader(
    new Map([...modules].map(([file, { tree }]) => [file, tree.program]))
  );
  const tables = new Set();
  const removals = [];
  const served = new Set();
  for (const [file, { tree }] of modules) {
    walk(tree.program, (node, ancestors) => {
      const key = routeAddress(node);
      const address = key && reader.textOf(file, key, ancestors);
      if (address) {
        served.add(address);
        tables.add(ancestors.at(-1));
      }
      const removal = removalOf(node);
      if (removal) {
        removals.push({
          file,
          waits: waitedFor(ancestors),
          from: reader.valueOf(file, removal.object, ancestors),
          address: reader.textOf(file, removal.property, ancestors),
        });
      }
    });
  }
  // Known only once every module is read: one chunk can delete from another's table.
  const removed = removals.filter(
    removal => tables.has(removal.from) && isCalled(modules, reader, removal)
  );
  return { served, removed: new Set(removed.map(({ address }) => address)) };
}

/**
 * The builder's addresses that have no page. A build whose table can't be read
 * is refused as such: an address found nowhere is an answer only where others
 * are found.
 */
function builderFindings(addresses, { served, removed }) {
  const unread = message => [{ kind: "builder-pages-unread", message }];
  if (addresses.length === 0) {
    return unread(
      "no address of the builder was given, so its pages cannot be checked"
    );
  }
  if (served.size === 0) {
    return unread(
      "no route with an address was found, so the builder's pages cannot be checked"
    );
  }
  const kind = "missing-builder-page";
  return addresses.flatMap(address => [
    ...(served.has(address)
      ? []
      : [{ kind, message: `${address} has no page in the route table` }]),
    ...(removed.has(address)
      ? [
          {
            kind,
            message: `${address} is deleted from the route table at load`,
          },
        ]
      : []),
  ]);
}

function moduleFindings(file, { code, tree }) {
  return [
    ...textFindings(
      file,
      code,
      "error-detail",
      ERROR_DETAIL_TEXTS,
      "would show a production user an error's detail"
    ),
    ...textFindings(
      file,
      code,
      "developer-tools",
      [DEVELOPER_TOOLS_MARKER],
      "would show a production user the query developer tools"
    ),
    ...eagerStreams(file, tree),
  ];
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

function readManifest(packageDir) {
  const path = join(packageDir, "package.json");
  return isFile(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

/**
 * Every problem in a packed package, each with the kind a caller can name.
 *
 * An empty answer means every check ran and found nothing. A package with no
 * script to read is itself a problem, never an empty answer.
 *
 * `addresses` are the builder's, as the admin's source writes them.
 */
export async function checkPublishedBuild(
  packageDir,
  addresses = [...builderAddresses().values()]
) {
  const targets = exportTargets(readManifest(packageDir).exports);
  const entries = scriptEntries(packageDir, targets);
  const problems = missingTargets(packageDir, targets).map(target => ({
    kind: "missing-export-target",
    message: `the export map's "${target.entry}" names ${target.target}, which the package does not hold`,
  }));
  if (entries.length === 0) {
    problems.push({
      kind: "no-build-output",
      message: "the export map names no script that the package holds",
    });
    return { problems, modules: 0 };
  }
  const { modules, missing } = await reachableModules(packageDir, entries);
  problems.push(
    ...missing.map(file => ({
      kind: "missing-module",
      message: `${file} is imported and the package does not hold it`,
    })),
    ...[...modules].flatMap(([file, module]) => moduleFindings(file, module)),
    ...builderFindings(addresses, routesServed(modules))
  );
  return { problems, modules: modules.size };
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

/**
 * This package, packed as a release packs it, in a directory of its own.
 *
 * `pnpm pack` applies the manifest's `files`, as `pnpm publish` does, so a
 * file the export map names and `files` leaves out is missing here too.
 */
export function packInto(directory, packageRoot = PACKAGE_ROOT) {
  execFileSync("pnpm", ["pack", "--pack-destination", directory], {
    cwd: packageRoot,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const tarball = readdirSync(directory).find(name => name.endsWith(".tgz"));
  if (!tarball) throw new Error("pnpm pack wrote no tarball");
  execFileSync("tar", ["-xzf", join(directory, tarball), "-C", directory]);
  return join(directory, "package");
}

/** The value given after a command-line option, or null. */
export function option(argv, name) {
  const at = argv.indexOf(name);
  return at === -1 ? null : (argv[at + 1] ?? null);
}

/** The kinds a `--must-fail-with` run names and the check did not report. */
export function unreported(expected, problems) {
  const reported = new Set(problems.map(problem => problem.kind));
  return expected.filter(kind => !reported.has(kind));
}

function report(problems) {
  for (const { kind, message } of problems)
    console.error(`  ${kind}: ${message}`);
}

async function runExpectingFailure(packageDir, expected) {
  const { problems } = await checkPublishedBuild(packageDir);
  const absent = unreported(expected, problems);
  if (absent.length > 0) {
    console.error(
      `check-published-build: expected this build to fail with ${expected.join(", ")}; not reported: ${absent.join(", ")}`
    );
    report(problems);
    return 1;
  }
  console.log(
    `check-published-build: ok, this build fails as it should (${expected.join(", ")}).`
  );
  return 0;
}

async function runCheck(packageDir) {
  const { problems, modules } = await checkPublishedBuild(packageDir);
  if (problems.length > 0) {
    console.error(
      `check-published-build: ${problems.length} problem(s) in what the admin would publish:`
    );
    report(problems);
    return 1;
  }
  console.log(
    `check-published-build: ok, ${modules} module(s) reached from the export map; no development-only behaviour, and every page of the schema builder is there.`
  );
  return 0;
}

async function main(argv) {
  const packed = option(argv, "--packed");
  const expected = option(argv, "--must-fail-with");
  const scratch = packed ? null : mkdtempSync(join(tmpdir(), "nx-admin-pack-"));
  try {
    const packageDir = packed ? resolve(packed) : packInto(scratch);
    return expected
      ? await runExpectingFailure(packageDir, expected.split(","))
      : await runCheck(packageDir);
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

const invokedDirectly =
  process.argv[1] && process.argv[1].endsWith("check-published-build.mjs");

if (invokedDirectly) {
  process.exitCode = await main(process.argv.slice(2));
}
