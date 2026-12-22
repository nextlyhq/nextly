/**
 * What the workspace's packages publish.
 *
 * Which package and subpath a specifier names and whether a package's exports
 * map answers it, the workspace manifests, and the published type and value
 * export sets read from the built declarations. Part of
 * `scripts/check-doc-samples.mjs`, which re-exports it.
 */

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exportedNames as declarationExports } from "@nextlyhq/module-specifiers/declaration-exports";

import { compile as compileWithTsc } from "../tsc-cli.mjs";

import { ROOT } from "./samples.mjs";

/** The package part of a specifier: @nextlyhq/plugin-sdk/testing -> @nextlyhq/plugin-sdk. */
export const packageOf = specifier => {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
};

/** The subpath part, as an exports-map key: ./testing, or "." for the root. */
export const subpathOf = specifier => {
  const pkg = packageOf(specifier);
  const rest = specifier.slice(pkg.length);
  return rest === "" ? "." : `.${rest}`;
};

/**
 * Does this exact specifier resolve for a reader?
 *
 * Two questions, not one. A docs sample importing @nextlyhq/plugin-sdk names
 * something real that this site has no reason to install, and reporting it as
 * broken would bury the genuine defects. A typo like @nextlyhq/plugin-skd names
 * nothing, and a reader hits that too. And installing a package does not make
 * an unexported subpath resolve, so @nextlyhq/plugin-sdk/typo is a defect even
 * though its package is real: the subpath is checked against the published
 * exports map, which is what Node consults.
 *
 * A registry that cannot be reached returns null, and null is counted as a
 * finding rather than read as "resolves". Silently excusing every unresolved
 * import the moment the network is down is the worse failure.
 */
/**
 * Does a pattern key answer this subpath?
 *
 * Node substitutes the `*`, and it applies the key only when the request
 * matches the text on BOTH sides of it: `./features/*` answers
 * `./features/anything` and nothing else. Reading any key that merely contains
 * a `*` as answering everything excused `pkg/not-a-feature`, which is exactly
 * the unresolvable import a reader would hit.
 */
export const patternAnswers = (key, subpath) => {
  const star = key.indexOf("*");
  if (star === -1) return false;
  const prefix = key.slice(0, star);
  const suffix = key.slice(star + 1);
  return (
    subpath.startsWith(prefix) &&
    subpath.endsWith(suffix) &&
    subpath.length >= prefix.length + suffix.length
  );
};

/**
 * What the published exports map says about one subpath: true, false, or null
 * for "this manifest cannot answer".
 *
 * A `null` TARGET is Node's way of blocking a path that a broader pattern would
 * otherwise expose, so a key matching with a null target is a refusal, not a
 * hit.
 */
/**
 * Does a target reach an ES import, or is it blocked?
 *
 * A target is a string, `null`, or a set of conditions, and the conditions can
 * nest. `{"import": null, "require": "./x.cjs"}` deliberately blocks the ESM
 * import while leaving `require` working, so a sample that writes
 * `import ... from "pkg/feature"` still fails after installing the package.
 * Reading only the outer object as non-null excused exactly that.
 *
 * These samples are ES modules, so `import` wins over `require`, and `default`
 * answers when neither is named.
 */
/**
 * The conditions an ES import in Node actually matches.
 *
 * `node-addons` is one of them under the default loader, which matters in both
 * directions: a target that blocks it first is blocked, and a package exposing
 * only that target resolves. Leaving it out excused the first and condemned the
 * second.
 *
 * `require` is deliberately absent: a target offering only `require` does not
 * answer an `import`. So is `module`, which is a bundler convention Node does
 * not resolve, and treating it as active would excuse a target Node refuses.
 */
const ACTIVE_CONDITIONS = new Set(["node-addons", "node", "import", "default"]);

export function targetReachesAnImport(target) {
  if (target === null || target === undefined) return false;
  if (typeof target === "string") return true;
  // A fallback array: the first entry that works answers.
  if (Array.isArray(target)) return target.some(targetReachesAnImport);
  if (typeof target !== "object") return false;
  // IN MANIFEST ORDER, which is the order Node applies. A fixed priority reads
  // `{ "import": "./esm.js", "node": null }` as blocked, when `import` comes
  // first and answers, so a working package would have been reported as a
  // defect. The first ACTIVE key decides, and an inactive one is skipped rather
  // than ending the search.
  for (const [condition, value] of Object.entries(target)) {
    if (ACTIVE_CONDITIONS.has(condition)) return targetReachesAnImport(value);
  }
  return false;
}

export function exportsMapAnswers(exports, subpath) {
  // `"exports": "./index.js"` is sugar for `{ ".": "./index.js" }`: the root
  // and nothing else.
  if (typeof exports === "string") return subpath === ".";
  // Without an exports map the old resolution rules apply, and those still
  // require the file to be there: `pkg/not-a-real-file` fails after installing
  // `pkg`. Deciding that needs the package's contents, which the manifest does
  // not carry, so this answers unknown rather than yes. Unknown is reported.
  if (!exports || typeof exports !== "object") return null;
  const keys = Object.keys(exports);
  // Conditions-only sugar (`{ "import": ..., "require": ... }`) describes the
  // root, so it answers the root and no subpath — and it answers the root only
  // if the conditions do. `{ "import": null, "require": "./index.cjs" }` blocks
  // an ES import of the package name itself.
  if (!keys.some(k => k.startsWith("."))) {
    return subpath === "." && targetReachesAnImport(exports);
  }
  // The root is a key like any other. A package exporting only subpaths —
  // `{ "./config": "./config.js" }` — throws ERR_PACKAGE_PATH_NOT_EXPORTED on
  // its own name, and answering the root unconditionally moved that import into
  // the excused bucket where nobody would see it.
  if (keys.includes(subpath)) return targetReachesAnImport(exports[subpath]);
  if (subpath === ".") return false;
  // Node's own precedence: the longest base before the `*` wins, and between
  // two keys with the same base the longer key wins. Sorting on the position of
  // the `*` alone leaves `"./foo/*"` and `"./foo/*.js"` in manifest order, so a
  // broad key listed first would answer a path the specific key blocks.
  const matching = keys
    .filter(k => patternAnswers(k, subpath))
    .sort((a, b) => b.indexOf("*") - a.indexOf("*") || b.length - a.length);
  if (matching.length === 0) return false;
  // A blocked pattern is a refusal, and that much the manifest can settle.
  if (!targetReachesAnImport(exports[matching[0]])) return false;
  // Matching a pattern is not proof that the file behind it exists. A key
  // substitutes text — `./*` turns `pkg/not-real` into `./dist/not-real.js` —
  // and Node still fails when nothing is there, so a typo under a wildcard
  // resolves here and throws for the reader. The manifest does not list the
  // tarball's contents, so this answers unknown, which is reported rather than
  // excused. An exact key is different: the package named that subpath itself.
  return null;
}

/**
 * The manifest of a package this workspace publishes, or null for anything else.
 *
 * Read from the checkout, because the point is to answer for the code in this
 * commit. The npm registry describes the last RELEASE, so it cannot see a
 * subpath a pull request has just removed — which is the breakage most worth
 * catching, and the reason nothing here asks it anything.
 */
const workspaceManifests = new Map();

export function workspaceManifest(pkg) {
  if (workspaceManifests.size === 0) {
    for (const dirent of readdirSync(join(ROOT, "packages"), {
      withFileTypes: true,
    })) {
      if (!dirent.isDirectory()) continue;
      try {
        const manifest = JSON.parse(
          readFileSync(
            join(ROOT, "packages", dirent.name, "package.json"),
            "utf-8"
          )
        );
        if (manifest.name && !manifest.private) {
          workspaceManifests.set(manifest.name, manifest);
        }
      } catch {
        // A package without a readable manifest is not one a sample can import.
      }
    }
  }
  return workspaceManifests.get(pkg) ?? null;
}

/**
 * Sort diagnostics into what a reader would hit and what this harness caused.
 *
 * Pure and injectable so each rule can be tested on its own. Every branch here
 * was once a pattern match asserting something nobody had checked, and each of
 * those hid real defects.
 */
/**
 * Every name the workspace publishes, read from its SOURCE entries.
 *
 * The question a missing PascalCase name raises is not what it looks like but
 * whether the reader could have imported it. `Posts`, `Users` and `Page` are
 * the reader's own: types `nextly generate:types` writes into their project,
 * and components they author. Nothing here can define them and a page that
 * mentions one is not broken. `Media` and `Skeleton` look exactly the same and
 * are the opposite case: both ARE exported, from `nextly` and `@nextlyhq/ui`,
 * so a sample using one without importing it is a defect a reader meets.
 *
 * Measured rather than assumed, which is the whole point of asking the exports:
 * a rule keyed on the shape alone would have silenced those two.
 *
 * From the published declarations, the files a consumer's import resolves, so
 * only names a reader can actually import count. Reading `src` instead took its
 * entries from every `src/…` string in a build config as well, and so counted
 * two names no package publishes: `loadEnv`, built for nextly's CLI, and
 * `useSyncExternalStore`, the target of an alias. This needs the packages
 * built, which every run of this gate already requires, and the names whose
 * answer is known are checked inside that run (`workspaceSetProblems`) rather
 * than in the script suite, which CI runs before the build.
 *
 * EVERY typed entry a package declares, not only `"."`. A symbol published from
 * a subpath is still published: `@nextlyhq/builder` exports `BuilderShell` from
 * `./shell` and keeps it out of the root barrel, and reading the barrel alone
 * called it the reader's.
 */
const exportedNames = new Set();

/**
 * The subset that can supply a VALUE.
 *
 * TypeScript keeps two namespaces and a name can be in either. `Media` is in
 * only one: `packages/nextly/src/types/media.ts` exports it as a type and
 * `packages/admin/src/types/media.ts` as an interface, and nothing in the
 * workspace exports a value by that name. So `collections: [Posts, Users,
 * Media]` needs a value no import here can supply, which makes that `Media` the
 * reader's own collection exactly as `Posts` is, while `const m: Media` is a
 * defect a reader meets because the type is importable. Flattening the two
 * namespaces into one set answered the first case wrongly.
 */
const exportedValues = new Set();

/** Every workspace package anyone can install, with its manifest. */
function publishedPackages() {
  return readdirSync(join(ROOT, "packages"), { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => join(ROOT, "packages", dirent.name))
    .map(packageDir => ({ packageDir, manifest: readManifest(packageDir) }))
    .filter(({ manifest }) => Boolean(manifest?.name) && !manifest.private);
}

/** A package's manifest, or null for a directory that holds none it can read. */
function readManifest(packageDir) {
  try {
    return JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8"));
  } catch {
    return null;
  }
}

/** The declaration file one exports-map target names, if it names one. */
function typesOf(target) {
  const conditions =
    target && typeof target === "object"
      ? [target, target.import, target.default]
      : [];
  return conditions.map(condition => condition?.types).find(Boolean);
}

/** Every declaration file a manifest publishes, its root `types` included. */
function declaredTypes(manifest) {
  const targets =
    manifest.exports && typeof manifest.exports === "object"
      ? Object.values(manifest.exports)
      : [];
  const declared = [
    ...targets.map(typesOf),
    manifest.types ?? manifest.typings,
  ];
  // A package that declares none publishes no declarations, CSS and plain
  // JavaScript packages among them.
  return [...new Set(declared.filter(types => typeof types === "string"))];
}

/**
 * Every declaration file the workspace publishes. One that is declared and not
 * built is refused: its names would otherwise read as the reader's.
 */
function publishedDeclarations() {
  const files = publishedPackages().flatMap(({ packageDir, manifest }) =>
    declaredTypes(manifest).map(types => join(packageDir, types))
  );
  const missing = files.filter(file => !existsSync(file));
  if (missing.length > 0) {
    throw new Error(
      `doc samples: published declarations are not built: ${missing.join(", ")}`
    );
  }
  return files;
}

/**
 * The names the published declarations export as VALUES, as the compiler
 * answers it.
 *
 * A namespace import's type holds exactly an entry's value exports: a type-only
 * export is not on it, whatever it points at (`export type { QueryClient }`
 * names TanStack's runtime class and supplies no value), and an alias resolves
 * to what it binds. So each entry is imported and `keyof typeof` it is asked to
 * hold a name it cannot, which makes the compiler print the names it does hold,
 * in full under `--noErrorTruncation`. An entry whose probe says anything else
 * stops the run rather than reading as exporting no value.
 */
function valueExportsOf(files) {
  const dir = mkdtempSync(join(tmpdir(), "nextly-exports-"));
  try {
    writeFileSync(join(dir, "probe.ts"), probeSource(files));
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: PROBE_OPTIONS, files: ["probe.ts"] })
    );
    const reported = compileWithTsc(["-p", join(dir, "tsconfig.json")], dir);
    if (reported.length !== files.length) {
      throw new Error(
        `doc samples: asked ${String(files.length)} entries for their values and was answered ${String(reported.length)} times`
      );
    }
    return new Set(reported.flatMap(probedValues));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PROBE_OPTIONS = {
  strict: true,
  skipLibCheck: true,
  target: "es2022",
  jsx: "react-jsx",
  module: "esnext",
  moduleResolution: "bundler",
  noErrorTruncation: true,
  types: [],
};

/** One line per entry, each asking `keyof` its namespace to hold `__probe__`. */
function probeSource(files) {
  const lines = files.map((file, index) => {
    // Imported by the runtime file it declares, as a consumer imports it.
    const specifier = file.replace(/\.d\.([mc]?)ts$/, ".$1js");
    return `import * as n${String(index)} from ${JSON.stringify(specifier)}; const k${String(index)}: keyof typeof n${String(index)} = "__probe__";`;
  });
  return `${lines.join("\n")}\nexport {};\n`;
}

const PROBED = /^Type '"__probe__"' is not assignable to type '(.*)'\.$/;

/** The value names one probe's diagnostic lists; anything else is refused. */
function probedValues(diagnostic) {
  const firstLine = diagnostic.message.split("\n")[0];
  const listed =
    diagnostic.code === "TS2322" ? PROBED.exec(firstLine)?.[1] : undefined;
  if (listed === undefined) {
    throw new Error(
      `doc samples: could not ask line ${String(diagnostic.line)} for its values: ${diagnostic.code} ${diagnostic.message}`
    );
  }
  return [...listed.matchAll(/"([^"]+)"/g)].map(match => match[1]);
}

export function workspaceExports() {
  if (exportedNames.size > 0) return exportedNames;
  const files = publishedDeclarations();
  files
    .flatMap(file => [...declarationExports(file)])
    .forEach(name => exportedNames.add(name));
  valueExportsOf(files).forEach(name => exportedValues.add(name));
  return exportedNames;
}

/** The value half of {@link workspaceExports}, built by the same pass. */
export function workspaceValueExports() {
  workspaceExports();
  return exportedValues;
}
