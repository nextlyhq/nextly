/**
 * Whether each heavy dependency stays where a package's published build is meant to keep it.
 *
 * A boundary names a package, a dependency and the declaration directories that must never name
 * it. Three things hold for each one, read from the built `dist`:
 *
 * - No chunk a published browser entry loads before it renders carries the dependency. "Before
 *   it renders" is the static import closure of every entry the package's `exports` map names; a
 *   chunk reached only through a dynamic `import()` is loaded by the view that needs it.
 * - Some chunk the package ships does carry it, or loads it lazily. Without this the first check passes on a build
 *   that dropped the dependency, or on a marker that no longer matches it, and says nothing.
 * - No declaration file in the named directories imports or names it, so no published type
 *   reaches the dependency's types.
 *
 * A chunk carries a dependency when it imports the dependency's specifier (the dependency left
 * external) or holds its marker, a string literal the dependency's own code always contains (the
 * dependency bundled in, where minifying has removed every module name). A dynamic `import()` of
 * the specifier is a lazy load, not a carry: it ships the dependency without loading it early.
 *
 * A dependency that is never shipped names the packages whose builds must not carry it at all:
 * no chunk, eager or lazy, imports it or holds its marker, and no declaration file names it. Its
 * marker must still be found in the dependency's own build, so a marker that no longer matches it
 * fails rather than passing on everything.
 *
 * Run after the packages are built:
 *
 *   node scripts/check-bundle-boundaries.mjs [--root <dir>]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  literalText,
  parseSource,
  walk,
} from "@nextlyhq/module-specifiers/parse-source";

import { exportTargets } from "../packages/admin/scripts/check-published-build.mjs";

import { isAILibrary } from "./check-core-ai-libraries.mjs";
import { isCliEntry } from "./cli-entry.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The boundaries the repository keeps.
 *
 * The chart engine draws the admin's charts. It is loaded by a chart's view alone, and its types
 * stay out of what the admin and the plugin SDK publish, so a plugin never depends on them.
 * `recharts-wrapper` is the class of the element every Recharts chart renders around itself.
 *
 * The icon set is the Lucide data behind the admin's icon field, reached through a dynamic import
 * of `@nextlyhq/blocks-react/icons/lucide`. It is loaded when an icon field is drawn, never by an
 * admin entry before it renders, and no published type names it. `activity-square` is the first
 * of the set's renamed icon names, a key its alias table always holds.
 *
 * The Markdown parser is bundled into nextly and loaded when a text is read: by no entry a site
 * imports, and not by the command line's own file, before that. Its packages are nextly's
 * devDependencies, so a published type that named one would name a package no site has.
 * `characterReferenceMarkerHexadecimal` is a token name of the parser's own grammar.
 *
 * @type {readonly { name: string, packageDir: string, specifier: string, marker: string, declarationDirs: readonly string[] }[]}
 */
export const BOUNDARIES = [
  {
    name: "chart engine",
    packageDir: "packages/admin",
    specifier: "recharts",
    marker: "recharts-wrapper",
    declarationDirs: ["packages/admin/dist", "packages/plugin-sdk/dist"],
  },
  {
    name: "icon set",
    packageDir: "packages/admin",
    specifier: "@nextlyhq/blocks-react",
    marker: "activity-square",
    declarationDirs: ["packages/admin/dist", "packages/plugin-sdk/dist"],
  },
  {
    name: "Markdown parser",
    packageDir: "packages/nextly",
    specifier: "mdast-util-from-markdown",
    marker: "characterReferenceMarkerHexadecimal",
    declarationDirs: ["packages/nextly/dist"],
  },
];

/**
 * What no browser bundle may ship at all.
 *
 * The usage-data sender sends a site's usage data from the server alone: never from a browser,
 * the admin's own code or a site's front end. The admin, the UI kit and the plugin SDK are what
 * reach a browser, so none of their chunks, eager or lazy, may import `@nextlyhq/telemetry` or
 * carry its ingest address, and none of their types may name it. `telemetry.nextlyhq.com` is the
 * host of the address the sender posts to, a string its own build always holds.
 *
 * The Markdown parser reads text on the server. Its home is nextly's own build, which holds it.
 *
 * @type {readonly { name: string, packageDirs: readonly string[], specifier: string, marker: string, markerHome: string }[]}
 */
export const NEVER_SHIPPED = [
  {
    name: "usage-data sender",
    packageDirs: ["packages/admin", "packages/ui", "packages/plugin-sdk"],
    specifier: "@nextlyhq/telemetry",
    marker: "telemetry.nextlyhq.com",
    markerHome: "packages/telemetry/dist",
  },
  {
    name: "Markdown parser",
    packageDirs: ["packages/admin", "packages/ui", "packages/plugin-sdk"],
    specifier: "mdast-util-from-markdown",
    marker: "characterReferenceMarkerHexadecimal",
    markerHome: "packages/nextly/dist",
  },
];

/**
 * The entries a package publishes for tests alone. No other published entry may load one, eagerly
 * or lazily, and no source file outside the tests may import one: a bundler inlines an import of
 * a module into the importing chunk, where the built graph cannot see it.
 *
 * `aliases` maps a path alias the package's source imports through to the folder it names.
 *
 * @type {readonly { packageDir: string, entries: readonly string[], sources: readonly string[], aliases?: Readonly<Record<string, string>> }[]}
 */
export const TEST_ENTRIES = [
  {
    packageDir: "packages/admin",
    entries: ["testing.mjs"],
    sources: ["src/testing.tsx"],
    aliases: { "@admin/": "src/" },
  },
  {
    packageDir: "packages/plugin-sdk",
    entries: ["testing.mjs", "testing/admin.mjs"],
    sources: ["src/testing.ts", "src/testing/admin.ts"],
  },
];

/**
 * The AI and MCP libraries stay out of what a site without `@nextlyhq/plugin-ai` builds.
 *
 * `check-core-ai-libraries.mjs` keeps every library on its list out of core's resolved dependency
 * tree. This reads the other side, the built output: no chunk or declaration file of the packages
 * every site is built from (`siteRoots` and the workspace packages they install, as their manifests
 * say) imports one of those libraries or `owner` (by `import`, `export`, `import()` or `require`),
 * or holds the AI SDK bundled in, found by `marker`. Code bundled in is what a dependency tree
 * cannot show.
 *
 * `marker` is the tag every error of the SDK carries. It is checked against `sdk` as installed for
 * `owner`, which must declare it, so a rename upstream fails this rule rather than leaving it
 * matching nothing.
 */
export const AI_OUTPUT = {
  owner: "packages/plugin-ai",
  sdk: "ai",
  marker: "vercel.ai.error",
  siteRoots: ["packages/nextly", "packages/admin"],
};

/** Dependency fields a published manifest can install a package through. */
const INSTALLING_FIELDS = [
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
];

/** Every package under `base/packages`, by name: its directory from `base` and its manifest. */
function workspacePackages(base) {
  const found = new Map();
  for (const entry of readdirSync(join(base, "packages"), {
    withFileTypes: true,
  })) {
    const manifestPath = join(base, "packages", entry.name, "package.json");
    if (!entry.isDirectory() || !existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    found.set(manifest.name, { dir: `packages/${entry.name}`, manifest });
  }
  return found;
}

/** The directories of `roots` and every workspace package they install, sorted. */
export function siteBuiltFrom(workspace, roots) {
  const byDir = new Map([...workspace].map(([name, pkg]) => [pkg.dir, name]));
  const seen = new Set();
  const queue = roots.map(dir => byDir.get(dir) ?? dir);
  while (queue.length > 0) {
    const name = queue.shift();
    const pkg = workspace.get(name);
    if (pkg === undefined || seen.has(pkg.dir)) continue;
    seen.add(pkg.dir);
    for (const field of INSTALLING_FIELDS)
      queue.push(...Object.keys(pkg.manifest[field] ?? {}));
  }
  return [...seen].sort();
}

/**
 * The module specifiers a built file names: those `specifiersOf` reads, and every `require` of a
 * literal, which a CommonJS chunk loads its dependencies by.
 */
function builtSpecifiersOf(code, fileName) {
  const found = specifiersOf(code, fileName);
  walk(parseSource(code, fileName).program, node => {
    if (
      node.type === "CallExpression" &&
      node.callee?.type === "Identifier" &&
      node.callee.name === "require"
    ) {
      const source = literalText(node.arguments?.[0]);
      if (source) found.add(source);
    }
  });
  return found;
}

/** The package a bare specifier names: `@scope/name` or `name`, without its subpath. */
function packageOf(specifier) {
  const segments = specifier.split("/");
  return specifier.startsWith("@")
    ? segments.slice(0, 2).join("/")
    : segments[0];
}

/** What a built file of a site's package carries of the AI libraries, one line per problem. */
function aiCarriedBy(file, base, rule, ownerName) {
  const text = readFileSync(file, "utf8");
  const rel = relative(base, file).split("\\").join("/");
  const problems = [];
  if (text.includes(rule.marker))
    problems.push(`${rel} holds the AI SDK bundled in ("${rule.marker}")`);
  for (const source of builtSpecifiersOf(text, file)) {
    if (isAILibrary(packageOf(source)) || names(source, ownerName))
      problems.push(`${rel} imports ${source}`);
  }
  return problems;
}

/**
 * The control's problems: the owner must declare the SDK, and the SDK as installed for it must hold
 * the marker, or the scan below would match nothing and pass.
 */
function sdkMarkerProblems(base, rule, owner) {
  if (!INSTALLING_FIELDS.some(field => owner.manifest[field]?.[rule.sdk])) {
    return [
      `${rule.owner} does not declare ${rule.sdk}: is it still the AI SDK's name?`,
    ];
  }
  let sdkDir;
  try {
    sdkDir = dirname(
      createRequire(join(base, rule.owner, "package.json")).resolve(
        `${rule.sdk}/package.json`
      )
    );
  } catch {
    return [`${rule.sdk} is not installed for ${rule.owner}: run pnpm install`];
  }
  const holdsMarker = filesUnder(join(sdkDir, "dist"), name =>
    /\.[cm]?js$/.test(name)
  ).some(file => readFileSync(file, "utf8").includes(rule.marker));
  return holdsMarker
    ? []
    : [
        `${rule.sdk} as installed for ${rule.owner} does not hold "${rule.marker}": is it still the SDK's marker?`,
      ];
}

/** What the built output of one package a site is built from carries, or that it is not built. */
function packageOutputProblems(base, dir, rule, ownerName) {
  const files = filesUnder(join(base, dir, "dist"), name =>
    /\.(?:[cm]?js|d\.[cm]?ts)$/.test(name)
  );
  if (files.length === 0)
    return [`${dir} is not built: its dist holds no file to read`];
  return files.sort().flatMap(file => aiCarriedBy(file, base, rule, ownerName));
}

/**
 * What is wrong with the AI libraries' boundary in the built output of the checkout at `base`, one
 * line per problem; empty when it holds.
 */
export function aiOutputProblems(base = root, rule = AI_OUTPUT) {
  const workspace = workspacePackages(base);
  const ownerEntry = [...workspace].find(([, pkg]) => pkg.dir === rule.owner);
  if (ownerEntry === undefined) return [`${rule.owner} holds no package`];
  const [ownerName, owner] = ownerEntry;

  const packageDirs = new Set([...workspace.values()].map(pkg => pkg.dir));
  const site = siteBuiltFrom(workspace, rule.siteRoots);
  return [
    ...sdkMarkerProblems(base, rule, owner),
    ...rule.siteRoots
      .filter(dir => !packageDirs.has(dir))
      .map(
        dir =>
          `${dir} holds no package, so what a site is built from is not read`
      ),
    ...(site.includes(rule.owner)
      ? [
          `every site is built from ${rule.owner}: ${rule.siteRoots.join(" or ")} installs it`,
        ]
      : []),
    ...site
      .filter(dir => dir !== rule.owner)
      .flatMap(dir => packageOutputProblems(base, dir, rule, ownerName)),
  ];
}

/** Every file under `dir` whose name passes `keep`, as absolute paths. */
export function filesUnder(dir, keep) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && keep(entry.name))
    .map(entry => join(entry.parentPath, entry.name));
}

/** Whether `source` names `specifier` itself or a subpath of it. */
const names = (source, specifier) =>
  source === specifier || source?.startsWith(`${specifier}/`);

/**
 * The module specifiers a file's source names: imports, re-exports, dynamic imports of a literal,
 * and in a declaration file the `import("…")` type form.
 */
export function specifiersOf(code, fileName) {
  const found = new Set();
  walk(parseSource(code, fileName).program, node => {
    const source =
      node.type === "TSImportType"
        ? literalText(node.source ?? node.argument?.literal ?? node.argument)
        : literalText(node.source);
    if (
      source &&
      /^(Import|Export\w*)Declaration$|^ImportExpression$|^TSImportType$/.test(
        node.type
      )
    ) {
      found.add(source);
    }
  });
  return found;
}

/** The chunks of a dist and the chunks each one imports statically and dynamically, by dist path. */
export function chunkGraph(distDir) {
  const graph = new Map();
  for (const file of filesUnder(distDir, name => /\.m?js$/.test(name))) {
    const rel = relative(distDir, file).split("\\").join("/");
    const code = readFileSync(file, "utf8");
    const { eager, lazy } = chunkSpecifiers(code, file);
    // The graph's edges are the chunk's relative specifiers, resolved to dist paths.
    const local = specifiers =>
      [...specifiers]
        .filter(source => source.startsWith("."))
        .map(source => posix.normalize(posix.join(posix.dirname(rel), source)));
    graph.set(rel, { code, file, static: local(eager), dynamic: local(lazy) });
  }
  return graph;
}

/**
 * The dist paths of the browser entries a manifest's `exports` names: every `.mjs` or `.js`
 * target under `dist/`, read through the admin's own walk of an export map.
 */
export function publishedEntries(exportsField) {
  const entries = exportTargets(exportsField)
    .map(({ target }) => /^(?:\.\/)?dist\/(.+\.m?js)$/.exec(target)?.[1])
    .filter(Boolean);
  return [...new Set(entries)].sort();
}

/** The dist paths of the files a manifest's `bin` runs, which load as an entry does. */
export function commandEntries(binField) {
  const targets =
    typeof binField === "string" ? [binField] : Object.values(binField ?? {});
  return targets
    .map(target => /^(?:\.\/)?dist\/(.+\.m?js)$/.exec(target)?.[1])
    .filter(Boolean);
}

/** Every chunk the `entries` load before they render: their static import closure. */
export function eagerChunks(graph, entries) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length > 0) {
    const current = queue.shift();
    if (seen.has(current)) continue;
    const node = graph.get(current);
    if (!node)
      throw new Error(
        `a static import names ${current}, which the dist does not hold`
      );
    seen.add(current);
    queue.push(...node.static);
  }
  return seen;
}

/**
 * The module specifiers a built chunk names, split by how it loads them: `eager` for imports and
 * re-exports, which run before the chunk does, and `lazy` for a dynamic `import()` of a literal,
 * which runs only when the code holding it is called.
 */
export function chunkSpecifiers(code, fileName) {
  const eager = new Set();
  const lazy = new Set();
  walk(parseSource(code, fileName).program, node => {
    const source = literalText(node.source);
    if (!source) return;
    if (node.type === "ImportExpression") lazy.add(source);
    else if (/^(Import|Export\w*)Declaration$/.test(node.type))
      eager.add(source);
  });
  return { eager, lazy };
}

/**
 * Whether a chunk carries the boundary's dependency, imported or bundled in. A dynamic `import()`
 * of the dependency does not carry it: the dependency is fetched when that code runs, which is
 * how a view loads it lazily, even when the bundler places the loader in a chunk an entry loads
 * before it renders.
 */
export function carries(chunk, boundary, fileName) {
  if (chunk.includes(boundary.marker)) return true;
  if (!chunk.includes(boundary.specifier)) return false;
  return [...chunkSpecifiers(chunk, fileName).eager].some(source =>
    names(source, boundary.specifier)
  );
}

/** Whether a chunk loads the boundary's dependency through a dynamic `import()` of it. */
export function loadsLazily(chunk, boundary, fileName) {
  if (!chunk.includes(boundary.specifier)) return false;
  return [...chunkSpecifiers(chunk, fileName).lazy].some(source =>
    names(source, boundary.specifier)
  );
}

/**
 * What is wrong with one boundary in the checkout at `base`, one line per problem; empty when it
 * holds.
 */
export function boundaryProblems(boundary, base = root) {
  const packageDir = join(base, boundary.packageDir);
  const distDir = join(packageDir, "dist");
  const manifest = JSON.parse(
    readFileSync(join(packageDir, "package.json"), "utf8")
  );
  const entries = [
    ...publishedEntries(manifest.exports ?? {}),
    ...commandEntries(manifest.bin),
  ];
  if (entries.length === 0)
    return [`${boundary.packageDir} publishes no browser entry under dist/`];
  const missing = entries.filter(entry => !existsSync(join(distDir, entry)));
  if (missing.length > 0)
    return [
      `${boundary.packageDir} is not built: dist/ has no ${missing.join(", ")}`,
    ];

  const graph = chunkGraph(distDir);
  const eager = eagerChunks(graph, entries);
  const carrying = [...graph]
    .filter(([, chunk]) => carries(chunk.code, boundary, chunk.file))
    .map(([rel]) => rel);
  const problems = carrying
    .filter(rel => eager.has(rel))
    .map(
      rel =>
        `dist/${rel} carries the ${boundary.name} (${boundary.specifier}) and an entry loads it before rendering`
    );
  // Shipping the dependency means carrying it in some chunk or loading it lazily from one; a build
  // with neither has dropped it, or its marker no longer matches.
  const shipped =
    carrying.length > 0 ||
    [...graph.values()].some(chunk =>
      loadsLazily(chunk.code, boundary, chunk.file)
    );
  if (!shipped) {
    problems.push(
      `no chunk of ${boundary.packageDir}/dist carries the ${boundary.name}: is "${boundary.marker}" still its marker?`
    );
  }
  for (const dir of boundary.declarationDirs) {
    const declarations = filesUnder(join(base, dir), name =>
      /\.d\.[cm]?ts$/.test(name)
    );
    if (declarations.length === 0)
      problems.push(`${dir} holds no declaration file: is it built?`);
    for (const file of declarations) {
      if (declarationNames(file, boundary.specifier)) {
        problems.push(
          `${relative(base, file)} names ${boundary.specifier}, so a published type reaches the ${boundary.name}`
        );
      }
    }
  }
  return problems;
}

/** Whether a declaration file's own imports name `specifier`. */
function declarationNames(file, specifier) {
  const text = readFileSync(file, "utf8");
  return (
    text.includes(specifier) &&
    [...specifiersOf(text, file)].some(source => names(source, specifier))
  );
}

/**
 * What is wrong with one never-shipped dependency in the checkout at `base`, one line per
 * problem; empty when no package named carries it anywhere in its build.
 */
export function neverShippedProblems(rule, base = root) {
  const problems = [];
  const homes = filesUnder(join(base, rule.markerHome), name =>
    /\.[cm]?js$/.test(name)
  );
  if (!homes.some(file => readFileSync(file, "utf8").includes(rule.marker))) {
    problems.push(
      `no file under ${rule.markerHome} holds "${rule.marker}": is it built, and is that still the ${rule.name}'s marker?`
    );
  }
  for (const packageDir of rule.packageDirs) {
    const distDir = join(base, packageDir, "dist");
    // Sorted, so the report reads the same on every filesystem.
    const chunks = filesUnder(distDir, name => /\.[cm]?js$/.test(name)).sort();
    if (chunks.length === 0) {
      problems.push(`${packageDir}/dist holds no chunk: is it built?`);
      continue;
    }
    for (const file of chunks) {
      // Unlike a boundary, a lazy chunk may not ship it either, so a dynamic import counts.
      const code = readFileSync(file, "utf8");
      if (carries(code, rule, file) || loadsLazily(code, rule, file)) {
        problems.push(
          `${relative(base, file).split("\\").join("/")} carries the ${rule.name} (${rule.specifier}), which no browser bundle may ship`
        );
      }
    }
    const declarations = filesUnder(distDir, name =>
      /\.d\.[cm]?ts$/.test(name)
    ).sort();
    for (const file of declarations) {
      if (declarationNames(file, rule.specifier)) {
        problems.push(
          `${relative(base, file).split("\\").join("/")} names ${rule.specifier}, so a published type reaches the ${rule.name}`
        );
      }
    }
  }
  return problems;
}

/** Every chunk `entries` can load at all: their static and dynamic import closure. */
function reachable(graph, entries) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length > 0) {
    const current = queue.shift();
    if (seen.has(current) || !graph.has(current)) continue;
    seen.add(current);
    queue.push(...graph.get(current).static, ...graph.get(current).dynamic);
  }
  return seen;
}

/** Whether a source file is a test, which may import a test entry. */
const isTestSource = name =>
  /\.test(-d)?\.[cm]?[jt]sx?$/.test(name) || /\/__tests__\//.test(name);

/** The test entries a package does not both publish and build: nothing about them can be checked. */
function unbuiltTestEntries(spec, published, distDir) {
  return spec.entries
    .filter(
      entry => !published.includes(entry) || !existsSync(join(distDir, entry))
    )
    .map(
      entry =>
        `${spec.packageDir} does not publish and build dist/${entry}, so nothing here is checked`
    );
}

/** The test entries a production entry of the package loads, statically or lazily. */
function reachedTestEntries(spec, published, distDir) {
  const production = published.filter(entry => !spec.entries.includes(entry));
  const reached = reachable(chunkGraph(distDir), production);
  return spec.entries
    .filter(entry => reached.has(entry))
    .map(
      entry =>
        `dist/${entry} is for tests, and a production entry of ${spec.packageDir} loads it`
    );
}

/**
 * The module an import in source file `rel` names, without its extension: through the package's
 * aliases or as a relative path; undefined for a package import, which is not a source file here.
 */
function importedModule(spec, rel, specifier) {
  const alias = Object.keys(spec.aliases ?? {}).find(prefix =>
    specifier.startsWith(prefix)
  );
  const path =
    alias !== undefined
      ? spec.aliases[alias] + specifier.slice(alias.length)
      : specifier.startsWith(".")
        ? posix.join(posix.dirname(rel), specifier)
        : undefined;
  return path === undefined
    ? undefined
    : posix.normalize(path).replace(/\.[cm]?[jt]sx?$/, "");
}

/** The production source files that import a test entry's source. */
function testSourceImports(spec, packageDir) {
  const testModules = spec.sources.map(source =>
    source.replace(/\.[cm]?[jt]sx?$/, "")
  );
  const problems = [];
  // Sorted, so the report reads the same on every filesystem.
  const sources = filesUnder(join(packageDir, "src"), name =>
    /\.[cm]?[jt]sx?$/.test(name)
  ).sort();
  for (const file of sources) {
    const rel = relative(packageDir, file).split("\\").join("/");
    if (spec.sources.includes(rel) || isTestSource(rel)) continue;
    for (const specifier of specifiersOf(readFileSync(file, "utf8"), file)) {
      if (testModules.includes(importedModule(spec, rel, specifier)))
        problems.push(
          `${spec.packageDir}/${rel} imports ${specifier}, which is for tests`
        );
    }
  }
  return problems;
}

/**
 * What is wrong with one package's test entries in the checkout at `base`, one line per problem;
 * empty when no production entry or production source reaches them.
 */
export function testEntryProblems(spec, base = root) {
  const packageDir = join(base, spec.packageDir);
  const distDir = join(packageDir, "dist");
  const manifest = JSON.parse(
    readFileSync(join(packageDir, "package.json"), "utf8")
  );
  const published = publishedEntries(manifest.exports ?? {});
  const unbuilt = unbuiltTestEntries(spec, published, distDir);
  if (unbuilt.length > 0) return unbuilt;
  return [
    ...reachedTestEntries(spec, published, distDir),
    ...testSourceImports(spec, packageDir),
  ];
}

/**
 * Prints one check's outcome: its OK line when it found no problem, else its
 * failure line and each problem under it. Answers whether it failed.
 */
function reportCheck(problems, ok, failure) {
  if (problems.length === 0) {
    console.log(`bundle-boundaries: OK — ${ok}`);
    return false;
  }
  console.error(`bundle-boundaries: ${failure}:`);
  for (const problem of problems) console.error(`  ${problem}`);
  return true;
}

/** Checks every boundary and returns the exit code: 0 when all hold, 1 when one does not. */
export function main(
  base = root,
  boundaries = BOUNDARIES,
  testEntries = TEST_ENTRIES,
  neverShipped = NEVER_SHIPPED,
  aiRule = AI_OUTPUT
) {
  const outcomes = [
    reportCheck(
      aiOutputProblems(base, aiRule),
      "the AI libraries stay in @nextlyhq/plugin-ai, out of every site built without it",
      "an AI library reaches a site that did not add @nextlyhq/plugin-ai"
    ),
    ...neverShipped.map(rule =>
      reportCheck(
        neverShippedProblems(rule, base),
        `no browser bundle ships the ${rule.name}`,
        `the ${rule.name} is shipped`
      )
    ),
    ...testEntries.map(spec =>
      reportCheck(
        testEntryProblems(spec, base),
        `${spec.packageDir}'s test entries stay out of its production build`,
        `${spec.packageDir}'s test entries reach production`
      )
    ),
    ...boundaries.map(boundary =>
      reportCheck(
        boundaryProblems(boundary, base),
        `the ${boundary.name} loads only where a view asks for it`,
        `the ${boundary.name} is out of bounds`
      )
    ),
  ];
  return outcomes.includes(true) ? 1 : 0;
}

if (isCliEntry(import.meta.url)) {
  const at = process.argv.indexOf("--root");
  if (at !== -1 && !process.argv[at + 1]) {
    console.error(
      "usage: node scripts/check-bundle-boundaries.mjs [--root <dir>]"
    );
    process.exit(64);
  }
  process.exit(main(at === -1 ? root : resolve(process.argv[at + 1])));
}
