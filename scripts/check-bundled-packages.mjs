#!/usr/bin/env node
/**
 * What a site gets with the packages nextly's build puts into its own files.
 *
 * nextly's devDependencies that its source imports are bundled: the Markdown parser is. A site
 * installs none of them, which leaves three things to hold, read here from the package as it would
 * be published:
 *
 * - Their licences are in it. `dist/THIRD-PARTY-NOTICES` names every package a chunk holds code of.
 *   Which those are is read from the chunks themselves, where the bundler names each module it put
 *   in, so a package bundled later is missed by nobody.
 * - No published type names a package a site does not have: one that is neither a dependency of the
 *   package nor a peer, nor built into Node.
 * - Asking the command line for help does not load the parser.
 *
 * Run after the packages are built:
 *
 *   node scripts/check-bundled-packages.mjs --package <dir>   the packed package, unpacked
 *   node scripts/check-bundled-packages.mjs --help-loads      the build in this checkout
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BOUNDARIES,
  filesUnder,
  specifiersOf,
} from "./check-bundle-boundaries.mjs";
import { isCliEntry } from "./cli-entry.mjs";
import { NOTICES_FILE } from "./third-party-notices.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The parser, which is bundled as long as this repository reads Markdown: the control below. */
export const PARSER = BOUNDARIES.find(({ name }) => name === "Markdown parser");

/** The package a bare specifier names: `@scope/name` or `name`, without its subpath. */
const packageOf = specifier =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/**
 * The packages whose modules a chunk holds, from the line the bundler writes above each module, its
 * path alone: `// ../../node_modules/.pnpm/a@1.0.0/node_modules/a/index.js`, or the same after
 * `//#region`, as one version of it or another does.
 */
export function bundledPackages(code) {
  const found = new Set();
  for (const [, path] of code.matchAll(
    /^\s*\/\/(?:#region)? \S*\bnode_modules\/((?:@[^/\s]+\/)?[^/\s]+)\/\S*$/gm
  )) {
    found.add(path);
  }
  return found;
}

/** What is wrong with the licences in the package at `dir`, one line per problem. */
export function noticeProblems(dir, control = PARSER.specifier) {
  const notices = join(dir, "dist", NOTICES_FILE);
  if (!existsSync(notices))
    return [`the package holds no dist/${NOTICES_FILE}`];
  const text = readFileSync(notices, "utf8");
  const bundled = new Set();
  for (const file of filesUnder(join(dir, "dist"), name =>
    /\.[cm]?js$/.test(name)
  )) {
    for (const name of bundledPackages(readFileSync(file, "utf8")))
      bundled.add(name);
  }
  const problems = [...bundled]
    .sort()
    .filter(name => !text.includes(`\n${name}@`))
    .map(
      name =>
        `dist/${NOTICES_FILE} has no licence of ${name}, whose code the package holds`
    );
  // Without this, a bundler that stops naming its modules would leave nothing to look for.
  if (!bundled.has(control)) {
    problems.push(
      `no chunk names a module of ${control}: does the bundler still write the path of each module above it?`
    );
  }
  return problems;
}

/** What the published types of the package at `dir` name that a site does not have. */
export function typeProblems(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const installed = new Set([
    manifest.name,
    ...builtinModules,
    ...["dependencies", "peerDependencies", "optionalDependencies"].flatMap(
      field => Object.keys(manifest[field] ?? {})
    ),
  ]);
  const declarations = filesUnder(join(dir, "dist"), name =>
    /\.d\.[cm]?ts$/.test(name)
  ).sort();
  if (declarations.length === 0)
    return ["the package holds no declaration file"];
  return declarations.flatMap(file =>
    [...specifiersOf(readFileSync(file, "utf8"), file)]
      .filter(source => !source.startsWith(".") && !source.startsWith("node:"))
      .map(packageOf)
      .filter(name => !installed.has(name))
      .map(
        name =>
          `${relative(dir, file).split("\\").join("/")} names ${name}, which a site does not have`
      )
  );
}

/** Loaded ahead of the command: prints every file Node loads, one per line, on standard error. */
const TRACE = `import{registerHooks}from"node:module";registerHooks({load(url,context,next){process.stderr.write("loaded "+url+"\\n");return next(url,context)}})`;

/** The files Node loads for the command at `file` with `args`. */
export function filesLoadedBy(file, args) {
  const ran = spawnSync(
    process.execPath,
    [
      `--import=data:text/javascript,${encodeURIComponent(TRACE)}`,
      file,
      ...args,
    ],
    { encoding: "utf8", timeout: 60_000 }
  );
  return {
    status: ran.status,
    files: [...ran.stderr.matchAll(/^loaded file:\/\/(\S+)$/gm)].map(match =>
      fileURLToPath(`file://${match[1]}`)
    ),
  };
}

/** What is wrong with what `nextly --help` loads from the package at `dir`. */
export function helpProblems(dir, marker = PARSER.marker) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const { status, files } = filesLoadedBy(join(dir, manifest.bin.nextly), [
    "--help",
  ]);
  if (status !== 0) return [`nextly --help ended with ${status}`];
  if (files.length === 0) return ["nextly --help loaded no file: is it read?"];
  return files
    .filter(file => readFileSync(file, "utf8").includes(marker))
    .map(file => `nextly --help loads the Markdown parser (${file})`);
}

function report(problems, holds) {
  if (problems.length === 0) {
    console.log(`check-bundled-packages: ${holds}.`);
    return true;
  }
  for (const problem of problems) console.error(`  ${problem}`);
  return false;
}

export function main(args) {
  if (args.length === 1 && args[0] === "--help-loads") {
    return report(
      helpProblems(join(root, "packages/nextly")),
      "nextly --help loads no Markdown parser"
    )
      ? 0
      : 1;
  }
  if (args.length === 2 && args[0] === "--package") {
    const dir = resolve(args[1]);
    const outcomes = [
      report(
        noticeProblems(dir),
        "every bundled package's licence is in the package"
      ),
      report(
        typeProblems(dir),
        "no published type names a package a site does not have"
      ),
    ];
    return outcomes.every(Boolean) ? 0 : 1;
  }
  console.error(
    "usage: node scripts/check-bundled-packages.mjs --package <dir> | --help-loads"
  );
  return 64;
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
