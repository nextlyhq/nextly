/**
 * Whether each heavy dependency stays where a package's published build is meant to keep it.
 *
 * A boundary names a package, a dependency and the declaration directories that must never name
 * it. Three things hold for each one, read from the built `dist`:
 *
 * - No chunk a published browser entry loads before it renders carries the dependency. "Before
 *   it renders" is the static import closure of every entry the package's `exports` map names; a
 *   chunk reached only through a dynamic `import()` is loaded by the view that needs it.
 * - Some chunk the package ships does carry it. Without this the first check passes on a build
 *   that dropped the dependency, or on a marker that no longer matches it, and says nothing.
 * - No declaration file in the named directories imports or names it, so no published type
 *   reaches the dependency's types.
 *
 * A chunk carries a dependency when it imports the dependency's specifier (the dependency left
 * external) or holds its marker, a string literal the dependency's own code always contains (the
 * dependency bundled in, where minifying has removed every module name).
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
 * The AI libraries stay in the one package that brings them.
 *
 * The AI SDK (`ai`) and its providers (`@ai-sdk/...`) are `@nextlyhq/ai`'s alone: a site gets AI by
 * adding that package, so a site without it builds no AI library into its server output. That
 * holds when:
 *
 * - no published package but `owner` declares one, as a dependency of any kind;
 * - the packages every site is built from, `siteRoots` and the workspace packages they depend on
 *   as their manifests say, do not include `owner`;
 * - no chunk or declaration file those packages build carries one or `owner`: imports it (by
 *   `import`, `export`, `import()` or `require`), or holds the SDK bundled in, found by `marker`.
 *
 * `marker` is the tag every error of the SDK carries. It is checked against `sdk` as installed for
 * `owner`, and `owner`'s manifest must declare the SDK, so a rename upstream fails this rule rather
 * than leaving it matching nothing. The admin's source closure is held to the same names by
 * `packages/admin/src/client-bundle-boundary.test.ts`.
 */
export const AI_LIBRARIES = {
  owner: "packages/ai",
  sdk: "ai",
  marker: "vercel.ai.error",
  siteRoots: ["packages/nextly", "packages/admin"],
};

/** Whether a module specifier names an AI library: `ai` or an `@ai-sdk/` package, any subpath. */
export function isAILibrary(specifier) {
  return names(specifier, "ai") || /^@ai-sdk\/[^/]+/.test(specifier);
}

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

/** A quoted string that could be an AI library's specifier, so a file without one is not parsed. */
const MAY_NAME_AI =
  /["'`](?:ai(?:\/[^"'`]*)?|@ai-sdk\/[^"'`]+|@nextlyhq\/ai(?:\/[^"'`]*)?)["'`]/;

/** What a built file of a site's package carries of the AI libraries, one line per problem. */
function aiCarriedBy(file, base, rule, ownerName) {
  const text = readFileSync(file, "utf8");
  const rel = relative(base, file).split("\\").join("/");
  const problems = [];
  if (text.includes(rule.marker))
    problems.push(`${rel} holds the AI SDK bundled in ("${rule.marker}")`);
  if (!MAY_NAME_AI.test(text)) return problems;
  for (const source of builtSpecifiersOf(text, file)) {
    if (isAILibrary(source) || names(source, ownerName))
      problems.push(`${rel} imports ${source}`);
  }
  return problems;
}

/**
 * What is wrong with the AI libraries' boundary in the checkout at `base`, one line per problem;
 * empty when it holds.
 */
export function aiLibraryProblems(base = root, rule = AI_LIBRARIES) {
  const workspace = workspacePackages(base);
  const ownerEntry = [...workspace].find(([, pkg]) => pkg.dir === rule.owner);
  if (ownerEntry === undefined) return [`${rule.owner} holds no package`];
  const [ownerName, owner] = ownerEntry;
  const problems = [];

  // The control: the owner declares the SDK, and the SDK as installed for it holds the marker.
  if (!INSTALLING_FIELDS.some(field => owner.manifest[field]?.[rule.sdk])) {
    problems.push(
      `${rule.owner} does not declare ${rule.sdk}: is it still the AI SDK's name?`
    );
  } else {
    let sdkDir;
    try {
      sdkDir = dirname(
        createRequire(join(base, rule.owner, "package.json")).resolve(
          `${rule.sdk}/package.json`
        )
      );
    } catch {
      problems.push(
        `${rule.sdk} is not installed for ${rule.owner}: run pnpm install`
      );
    }
    const holdsMarker =
      sdkDir !== undefined &&
      filesUnder(join(sdkDir, "dist"), name => /\.[cm]?js$/.test(name)).some(
        file => readFileSync(file, "utf8").includes(rule.marker)
      );
    if (sdkDir !== undefined && !holdsMarker)
      problems.push(
        `${rule.sdk} as installed for ${rule.owner} does not hold "${rule.marker}": is it still the SDK's marker?`
      );
  }

  for (const [name, pkg] of workspace) {
    if (pkg.dir === rule.owner || pkg.manifest.private === true) continue;
    for (const field of INSTALLING_FIELDS) {
      for (const dependency of Object.keys(pkg.manifest[field] ?? {})) {
        if (isAILibrary(dependency))
          problems.push(
            `${pkg.dir} (${name}) declares ${dependency} in ${field}`
          );
      }
    }
  }

  const packageDirs = new Set([...workspace.values()].map(pkg => pkg.dir));
  for (const dir of rule.siteRoots.filter(dir => !packageDirs.has(dir)))
    problems.push(
      `${dir} holds no package, so what a site is built from is not read`
    );
  const site = siteBuiltFrom(workspace, rule.siteRoots);
  if (site.includes(rule.owner))
    problems.push(
      `every site is built from ${rule.owner}: ${rule.siteRoots.join(" or ")} installs it`
    );
  for (const dir of site.filter(dir => dir !== rule.owner)) {
    const files = filesUnder(join(base, dir, "dist"), name =>
      /\.(?:[cm]?js|d\.[cm]?ts)$/.test(name)
    );
    if (files.length === 0) {
      problems.push(`${dir} is not built: its dist holds no file to read`);
      continue;
    }
    for (const file of files.sort())
      problems.push(...aiCarriedBy(file, base, rule, ownerName));
  }
  return problems;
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
    const imports = { static: [], dynamic: [] };
    walk(parseSource(code, file).program, node => {
      const source = literalText(node.source);
      if (!source?.startsWith(".")) return;
      const target = posix.normalize(posix.join(posix.dirname(rel), source));
      if (node.type === "ImportExpression") imports.dynamic.push(target);
      else if (/^(Import|Export\w*)Declaration$/.test(node.type))
        imports.static.push(target);
    });
    graph.set(rel, { code, file, ...imports });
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

/** Whether a chunk carries the boundary's dependency, imported or bundled in. */
export function carries(chunk, boundary, fileName) {
  if (chunk.includes(boundary.marker)) return true;
  if (!chunk.includes(boundary.specifier)) return false;
  return [...specifiersOf(chunk, fileName)].some(source =>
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
  const entries = publishedEntries(manifest.exports ?? {});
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
  if (carrying.length === 0) {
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
      const text = readFileSync(file, "utf8");
      if (!text.includes(boundary.specifier)) continue;
      if (
        [...specifiersOf(text, file)].some(source =>
          names(source, boundary.specifier)
        )
      ) {
        problems.push(
          `${relative(base, file)} names ${boundary.specifier}, so a published type reaches the ${boundary.name}`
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

/** Checks every boundary and returns the exit code: 0 when all hold, 1 when one does not. */
export function main(
  base = root,
  boundaries = BOUNDARIES,
  testEntries = TEST_ENTRIES,
  aiRule = AI_LIBRARIES
) {
  let failed = 0;
  const aiProblems = aiLibraryProblems(base, aiRule);
  if (aiProblems.length === 0) {
    console.log(
      "bundle-boundaries: OK — the AI libraries stay in @nextlyhq/ai, out of every site built without it"
    );
  } else {
    failed += 1;
    console.error(
      "bundle-boundaries: an AI library reaches a site that did not add @nextlyhq/ai:"
    );
    for (const problem of aiProblems) console.error(`  ${problem}`);
  }
  for (const spec of testEntries) {
    const problems = testEntryProblems(spec, base);
    if (problems.length === 0) {
      console.log(
        `bundle-boundaries: OK — ${spec.packageDir}'s test entries stay out of its production build`
      );
      continue;
    }
    failed += 1;
    console.error(
      `bundle-boundaries: ${spec.packageDir}'s test entries reach production:`
    );
    for (const problem of problems) console.error(`  ${problem}`);
  }
  for (const boundary of boundaries) {
    const problems = boundaryProblems(boundary, base);
    if (problems.length === 0) {
      console.log(
        `bundle-boundaries: OK — the ${boundary.name} loads only where a view asks for it`
      );
      continue;
    }
    failed += 1;
    console.error(`bundle-boundaries: the ${boundary.name} is out of bounds:`);
    for (const problem of problems) console.error(`  ${problem}`);
  }
  return failed === 0 ? 0 : 1;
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
