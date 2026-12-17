/**
 * `nextly codemods run <name> [paths...]`: reads a project's own source files
 * and reports the calls the change in Nextly may affect, each with where it
 * is and what to do about it, so a person decides each one. It changes no
 * file.
 *
 * It reads the project's files only, never a database. Folders a build or a
 * package manager writes (`node_modules`, `.next`, `dist` and the like) are
 * never read, and a package's `build`, `out` and `coverage` beside its
 * `package.json` are not either. A run exits 0 whatever it finds, and non-zero
 * only when it could not run; `--json` lists what it found for a script.
 *
 * @module cli/commands/codemods/run-codemod
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

import type { Command } from "commander";

import { createContext } from "../../context";
import { projectPath } from "../../dry-run";
import { exitWithError } from "../../errors";
import type { CodemodName } from "../codemods.command";

import {
  REPORT_BOUNDS,
  findCheckedServerCalls,
  type CallSite,
} from "./checked-server-calls";

/**
 * The codemods this command runs, by the names it accepts: what each finds
 * calls with, and what its report promises, said at its end.
 */
const CODEMODS: Record<
  CodemodName,
  { find: typeof findCheckedServerCalls; bounds: string }
> = {
  "checked-server-calls": {
    find: findCheckedServerCalls,
    bounds: REPORT_BOUNDS,
  },
};

/** The source files a codemod reads. */
const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

/** Folders a build, a package manager or version control writes: never the project's own code. */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  "node_modules",
  ".next",
  ".nextly",
  ".git",
  ".turbo",
  ".vercel",
  "dist",
]);

/**
 * Folders a package's build or test run writes beside its `package.json`.
 * Elsewhere they are the project's own, such as an app's `build` route.
 */
const SKIPPED_BESIDE_PACKAGE: ReadonlySet<string> = new Set([
  "build",
  "out",
  "coverage",
]);

interface CodemodOptions {
  json?: boolean;
}

/** The calls one file holds that the report names. */
interface FileReport {
  path: string;
  calls: CallSite[];
}

/** Every source file under `path`, or `path` itself when it is one. */
async function sourceFiles(path: string): Promise<string[]> {
  const info = await stat(path);
  if (info.isFile()) return SOURCE_EXTENSIONS.has(extname(path)) ? [path] : [];
  const entries = await readdir(path, { withFileTypes: true });
  const isPackage = entries.some(
    entry => entry.isFile() && entry.name === "package.json"
  );
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const skipped =
        SKIPPED_FOLDERS.has(entry.name) ||
        (isPackage && SKIPPED_BESIDE_PACKAGE.has(entry.name));
      if (!skipped) files.push(...(await sourceFiles(join(path, entry.name))));
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name))) {
      files.push(join(path, entry.name));
    }
  }
  return files.sort();
}

/** `count` and the noun, singular for one. */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** One call as the report names it: where it is, what it is, and what to do. */
function where(file: string, site: CallSite): string {
  return `${file}:${site.line}:${site.column}  ${site.call}: ${site.edit}`;
}

/** Every source file the paths name, read from `root`: the whole project when none is named. */
async function filesUnder(root: string, paths: string[]): Promise<string[]> {
  const named = paths.length > 0 ? paths : ["."];
  return (
    await Promise.all(named.map(path => sourceFiles(resolve(root, path))))
  ).flat();
}

/** The logger a run reports through. */
type Logger = ReturnType<typeof createContext>["logger"];

/** What a run came to. */
type Ran = Awaited<ReturnType<typeof runOver>>;

/** What the report found over `files`. It reads them and writes nothing. */
async function runOver(
  files: string[],
  root: string,
  find: typeof findCheckedServerCalls
): Promise<{
  reports: FileReport[];
  unreadable: { path: string; error: string }[];
}> {
  const { parse } = await import("@babel/parser");
  const reports: FileReport[] = [];
  const unreadable: { path: string; error: string }[] = [];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    const path = projectPath(root, file);
    const result = find(source, file, parse);
    if ("unreadable" in result) {
      unreadable.push({ path, error: result.unreadable });
      continue;
    }
    if (result.calls.length > 0) reports.push({ path, calls: result.calls });
  }
  return { reports, unreadable };
}

/** The report, told as lines for a person, with its count and, last, what it promises. */
function tell(
  logger: Logger,
  ran: Ran,
  filesRead: number,
  bounds: string
): void {
  const { reports, unreadable } = ran;
  const found = reports.reduce(
    (total, report) => total + report.calls.length,
    0
  );
  if (found === 0) {
    logger.info(
      `Found no call that may rely on trusted access in ${counted(filesRead, "file")}.`
    );
  } else {
    logger.warn(
      `Found ${counted(found, "call")} in ${counted(reports.length, "file")} that may rely on trusted access. No file was changed: decide each one.`
    );
    for (const report of reports) {
      for (const site of report.calls) logger.item(where(report.path, site));
    }
  }
  if (unreadable.length > 0) {
    logger.newline();
    logger.warn(
      `Could not read ${counted(unreadable.length, "file")}; check them by hand:`
    );
    for (const file of unreadable) logger.item(`${file.path}: ${file.error}`);
  }
  logger.newline();
  logger.info(bounds);
}

export async function runCodemodAction(
  // Commander has refused any name not in `CODEMOD_NAMES` before this runs.
  name: CodemodName,
  paths: string[],
  options: CodemodOptions,
  cmd: Command
): Promise<void> {
  const globalOpts = cmd.optsWithGlobals<{ cwd?: string }>();
  const { logger } = createContext(globalOpts);
  try {
    const root = resolve(globalOpts.cwd ?? process.cwd());
    const files = await filesUnder(root, paths);
    const codemod = CODEMODS[name];
    const ran = await runOver(files, root, codemod.find);
    if (options.json === true) {
      process.stdout.write(
        `${JSON.stringify(
          {
            codemod: name,
            filesRead: files.length,
            found: ran.reports.reduce(
              (total, report) => total + report.calls.length,
              0
            ),
            files: ran.reports,
            unreadable: ran.unreadable,
            bounds: codemod.bounds,
          },
          null,
          2
        )}\n`
      );
      return;
    }
    tell(logger, ran, files.length, codemod.bounds);
  } catch (error) {
    exitWithError(logger, error);
  }
}
