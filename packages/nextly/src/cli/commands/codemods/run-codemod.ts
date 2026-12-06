/**
 * `nextly codemods run <name> [paths...]`: runs a codemod over a project's own
 * source files, writes what it rewrote (nothing under `--dry-run`), and says
 * which calls it rewrote and which it could not, so the author changes those
 * by hand.
 *
 * It reads and writes the project's files only, never a database. Folders a
 * build or a package manager writes (`node_modules`, `.next`, `dist` and the
 * like) are never read, and a package's `build`, `out` and `coverage` beside
 * its `package.json` are not either. A dry run prints the plan as every
 * command's dry run does. Either run exits 0: what is left for hand is
 * listed, and `--json` names it for a script to act on.
 *
 * @module cli/commands/codemods/run-codemod
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

import type { Command } from "commander";

import { createContext } from "../../context";
import { projectPath, reportDryRun } from "../../dry-run";
import { exitWithError } from "../../errors";
import type { CodemodName } from "../codemods.command";

import {
  rewriteCheckedServerCalls,
  type CallSite,
} from "./checked-server-calls";

/** The codemods this command runs, by the names it accepts. */
const CODEMODS: Record<CodemodName, typeof rewriteCheckedServerCalls> = {
  "checked-server-calls": rewriteCheckedServerCalls,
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
  dryRun?: boolean;
  json?: boolean;
}

/** What one file came to. */
interface FileReport {
  path: string;
  rewritten: CallSite[];
  unrewritable: CallSite[];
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

/** One call as the report names it: where it is and what it is. */
function where(file: string, site: CallSite): string {
  return `${file}:${site.line}:${site.column}  ${site.call}`;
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

/** What the codemod came to over `files`, written unless `dryRun`. */
/**
 * The first of `files` that configures the shared instance with
 * `requireNextly(config)`, by its project path. Read before any file is
 * rewritten: that call sets the default every shared-instance call in the
 * project follows, wherever they are.
 */
async function configuringFile(
  files: string[],
  root: string
): Promise<string | undefined> {
  for (const file of files) {
    const source = await readFile(file, "utf8");
    if (configuresShared(source)) return projectPath(root, file);
  }
  return undefined;
}

/**
 * Whether `source` may hand `requireNextly` a configuration, by its own name or
 * an alias it imports it under (`import { requireNextly as getCms }`), so a
 * renamed getter configures the shared instance as the plain one does.
 *
 * Read from the text, erring the safe way: comments and import declarations
 * are set aside, and every other mention counts unless it is a call with
 * nothing between its parentheses. So a call with arguments counts whatever
 * stands between the name and them (a comment, a type argument), and so does
 * the getter handed on as a value (`const get = requireNextly`), whose calls
 * cannot be followed here.
 */
function configuresShared(source: string): boolean {
  const aliases = [...source.matchAll(/\brequireNextly\s+as\s+([\w$]+)/g)];
  const names = ["requireNextly", ...aliases.map(alias => alias[1]!)];
  const code = withoutImports(withoutComments(source));
  return names.some(name => mentionsBeyondEmptyCall(code, name));
}

/** `source` with its comments blanked, so nothing in one is read as code. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
}

/** `source` with its import declarations, and re-exports from a module, removed. */
function withoutImports(source: string): string {
  // Each form spelled out, so a match cannot run on past the declaration
  // into the code after it: `import a, { b as c } from "m"`, `import * as n
  // from "m"`, `export { b } from "m"` and `export * from "m"`.
  return source.replace(
    /\bimport\s+(?:type\s+)?[\w$*\s,]*(?:\{[^{}]*\})?\s*from\s*(['"])[^'"\n]*\1|\bexport\s+(?:type\s+)?(?:\{[^{}]*\}|\*(?:\s+as\s+[\w$]+)?)\s*from\s*(['"])[^'"\n]*\2/g,
    " "
  );
}

/** Whether `code` names `name` anywhere but in an empty call, `name()`. */
function mentionsBeyondEmptyCall(code: string, name: string): boolean {
  const escaped = name.replace(/\$/g, "\\$");
  const mention = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, "g");
  // An empty call: the name, an optional type argument, and `()`.
  const emptyCall = /^\s*(?:<[^<>()]*>\s*)?\(\s*\)/;
  for (const found of code.matchAll(mention)) {
    const after = code.slice(found.index + name.length);
    if (!emptyCall.test(after)) return true;
  }
  return false;
}

async function runOver(
  files: string[],
  root: string,
  codemod: typeof rewriteCheckedServerCalls,
  dryRun: boolean
): Promise<{
  reports: FileReport[];
  unreadable: { path: string; error: string }[];
}> {
  const { parse } = await import("@babel/parser");
  const reports: FileReport[] = [];
  const unreadable: { path: string; error: string }[] = [];
  // The default the shared instance's calls follow is set wherever in the
  // project `requireNextly(config)` is called, whichever paths this run
  // rewrites, so every project file is read for it, skipping the same folders.
  const sharedConfiguredIn = await configuringFile(
    await sourceFiles(root),
    root
  );
  for (const file of files) {
    const source = await readFile(file, "utf8");
    const path = projectPath(root, file);
    const result = codemod(
      source,
      file,
      parse,
      sharedConfiguredIn === undefined ? {} : { sharedConfiguredIn }
    );
    if ("unreadable" in result) {
      unreadable.push({ path, error: result.unreadable });
      continue;
    }
    const { rewritten, unrewritable } = result;
    if (rewritten.length === 0 && unrewritable.length === 0) continue;
    reports.push({ path, rewritten, unrewritable });
    if (!dryRun && result.output !== source) {
      await writeFile(file, result.output, "utf8");
    }
  }
  return { reports, unreadable };
}

/** The calls a run left for hand, and the files it could not read, as lines. */
function leftForHand(ran: Ran): { calls: string[]; files: string[] } {
  return {
    calls: ran.reports.flatMap(report =>
      report.unrewritable.map(
        site => `${where(report.path, site)}: ${site.reason ?? ""}`
      )
    ),
    files: ran.unreadable.map(file => `${file.path}: ${file.error}`),
  };
}

/** A dry run's plan, worded as every command's dry run is. */
function tellDryRun(logger: Logger, ran: Ran): void {
  const left = leftForHand(ran);
  reportDryRun(logger, {
    changes: ran.reports.flatMap(report =>
      report.rewritten.map(site => ({
        action: "edit",
        target: `${where(report.path, site)} to ask for trust`,
      }))
    ),
    notes: [
      ...left.calls.map(line => `Left for you to change by hand: ${line}`),
      ...left.files.map(line => `Could not read, left as it is: ${line}`),
    ],
  });
}

/** The report, told as lines for a person. */
function tell(logger: Logger, ran: Ran, filesRead: number): void {
  const { reports } = ran;
  const rewritten = reports.flatMap(report =>
    report.rewritten.map(site => where(report.path, site))
  );
  const { calls: unrewritable, files: unreadable } = leftForHand(ran);
  if (rewritten.length === 0) {
    logger.info(`No call needed changing in ${counted(filesRead, "file")}.`);
  } else {
    const changed = reports.filter(report => report.rewritten.length > 0);
    logger.success(
      `Rewrote ${counted(rewritten.length, "call")} in ${counted(changed.length, "file")}:`
    );
    for (const line of rewritten) logger.item(line);
  }
  if (unrewritable.length > 0) {
    logger.newline();
    logger.warn(
      `Could not rewrite ${counted(unrewritable.length, "call")}; change each by hand:`
    );
    for (const line of unrewritable) logger.item(line);
  }
  if (unreadable.length > 0) {
    logger.newline();
    logger.warn(
      `Could not read ${counted(unreadable.length, "file")}, left as they were:`
    );
    for (const line of unreadable) logger.item(line);
  }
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
    const dryRun = options.dryRun === true;
    const root = resolve(globalOpts.cwd ?? process.cwd());
    const files = await filesUnder(root, paths);
    const ran = await runOver(files, root, CODEMODS[name], dryRun);
    if (options.json === true) {
      process.stdout.write(
        `${JSON.stringify(
          {
            codemod: name,
            dryRun,
            filesRead: files.length,
            files: ran.reports,
            unreadable: ran.unreadable,
          },
          null,
          2
        )}\n`
      );
      return;
    }
    if (dryRun) tellDryRun(logger, ran);
    else tell(logger, ran, files.length);
  } catch (error) {
    exitWithError(logger, error);
  }
}
