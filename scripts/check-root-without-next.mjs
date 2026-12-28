#!/usr/bin/env node
/**
 * Fails when `nextly`'s root entry or `nextly/config` loads Next.js when it is
 * imported.
 *
 * Both entries are meant to load in a process with no Next.js at all: a
 * script, a worker or a test reads the config and the types without an app
 * (`next` is a peer of `nextly`, needed only by its Next.js subpaths). A
 * manifest says nothing about what an import pulls in, and under pnpm `next`
 * stays resolvable from the package whether or not anything declares it, so
 * this asks the resolver. Each entry is imported by its bare name, as a
 * consumer imports it, from a folder outside the repository where `nextly`
 * is linked in, in a child process whose resolver refuses `next` and every
 * `next/*` subpath to every importer and records which module asked. An entry
 * that asked fails the check, named with that module, even where it caught
 * the refusal: asking is what this rules out.
 *
 * Each entry gets a process of its own, so a module the first one loaded
 * cannot hide what the second asks for.
 *
 *   node scripts/check-root-without-next.mjs
 *
 * Needs `nextly` built (`pnpm --filter nextly... build`): it imports the
 * built entries. Exit status: 0 when neither asks for `next`, 1 when either
 * does or cannot be imported.
 *
 * @module scripts/check-root-without-next
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isCliEntry } from "./cli-entry.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The package checked by default. */
export const NEXTLY = join(root, "packages", "nextly");

/** The entries that must load without Next.js, by the names a consumer imports. */
export const ENTRIES = Object.freeze(["nextly", "nextly/config"]);

/**
 * The child each entry is imported in: its resolver refuses `next` and every
 * `next/*` subpath, recording who asked, then it imports the entry named on its
 * command line and prints what happened as JSON.
 */
const CHILD = `import { registerHooks } from "node:module";
const asked = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next" || specifier.startsWith("next/")) {
      asked.push({ specifier, by: context.parentURL ?? null });
      const error = new Error("Cannot find package '" + specifier + "': this process has no Next.js");
      error.code = "ERR_MODULE_NOT_FOUND";
      throw error;
    }
    return nextResolve(specifier, context);
  },
});
let error = null;
try {
  await import(process.argv[2]);
} catch (caught) {
  error = String(caught?.message ?? caught).split("\\n")[0];
}
process.stdout.write(JSON.stringify({ error, asked }));
`;

/**
 * Imports each of `entries` of the package at `packageDir`, linked into a
 * folder outside the repository, with `next` unresolvable.
 *
 * @param {{packageDir?: string, entries?: readonly string[]}} [options]
 * @returns {{entry: string, error: string|null, asked: {specifier: string, by: string|null}[]}[]}
 */
export function checkWithoutNext({
  packageDir = NEXTLY,
  entries = ENTRIES,
} = {}) {
  const { name } = JSON.parse(
    readFileSync(join(packageDir, "package.json"), "utf8")
  );
  const work = mkdtempSync(join(tmpdir(), "without-next-"));
  try {
    writeFileSync(
      join(work, "package.json"),
      `${JSON.stringify({ name: "without-next", private: true, type: "module" })}\n`
    );
    const link = join(work, "node_modules", ...name.split("/"));
    mkdirSync(dirname(link), { recursive: true });
    // A junction on Windows, which needs no privilege a symbolic link does.
    symlinkSync(
      resolve(packageDir),
      link,
      process.platform === "win32" ? "junction" : "dir"
    );
    writeFileSync(join(work, "child.mjs"), CHILD);
    return entries.map(entry => {
      const run = spawnSync(process.execPath, ["child.mjs", entry], {
        cwd: work,
        encoding: "utf8",
      });
      try {
        return { entry, ...JSON.parse(run.stdout) };
      } catch {
        return {
          entry,
          error: `the import ended without an answer (exit ${run.status}): ${String(run.stderr).trim().split("\n").slice(-3).join(" ")}`,
          asked: [],
        };
      }
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Where a module that asked for `next` lives, relative to the package where it
 * is inside it. Compared by real paths, since the resolver names a module by
 * its real path and a temporary folder's path can pass through a link.
 */
function where(url, packageDir) {
  if (!url?.startsWith("file:")) return String(url);
  const path = fileURLToPath(url);
  const within = relative(realpathSync(resolve(packageDir)), path);
  return within.startsWith("..") ? path : within.split("\\").join("/");
}

/**
 * The lines that say what failed, one per module that asked for `next` and one
 * per entry that could not be imported for another reason; none when both
 * loaded without it.
 */
export function failures(results, packageDir = NEXTLY) {
  return results.flatMap(({ entry, error, asked }) => {
    if (asked.length)
      return asked.map(
        ({ specifier, by }) =>
          `${entry} loads Next.js: ${where(by, packageDir)} imports "${specifier}"`
      );
    return error ? [`${entry} could not be imported: ${error}`] : [];
  });
}

function main() {
  const results = checkWithoutNext();
  const failed = failures(results);
  if (failed.length) {
    console.error(
      `FAIL: an entry that must load without Next.js loaded it\n${failed.map(line => `  ${line}`).join("\n")}`
    );
    console.error(
      "Move what imports Next.js behind a Next.js subpath (nextly/runtime, nextly/next), keeping every export."
    );
    return 1;
  }
  console.log(
    `OK: ${results.map(r => r.entry).join(" and ")} load with Next.js unresolvable`
  );
  return 0;
}

if (isCliEntry(import.meta.url)) process.exit(main());
