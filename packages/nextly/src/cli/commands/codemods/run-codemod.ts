/**
 * `nextly codemods run <name> [paths...]`: runs a codemod over a project's own
 * source files, writes what it rewrote (nothing under `--dry-run`), and says
 * which calls it rewrote and which it could not, so the author changes those
 * by hand.
 *
 * It reads and writes the project's files only, never a database. Folders a
 * build or a package manager writes (`node_modules`, `.next`, `dist` and the
 * like) are never read.
 *
 * @module cli/commands/codemods/run-codemod
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";

import type { Command } from "commander";

import { NextlyError } from "../../../errors/nextly-error";
import { exitWithError } from "../../errors";
import { createContext } from "../../context";

import {
  rewriteCheckedServerCalls,
  type CallSite,
} from "./checked-server-calls";

/** The codemods this command runs, by name. */
const CODEMODS = {
  "checked-server-calls": rewriteCheckedServerCalls,
} as const;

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
  const files: string[] = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) {
        files.push(...(await sourceFiles(join(path, entry.name))));
      }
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

export async function runCodemodAction(
  name: string,
  paths: string[],
  options: CodemodOptions,
  cmd: Command
): Promise<void> {
  const globalOpts = cmd.optsWithGlobals<{ cwd?: string }>();
  const { logger } = createContext(globalOpts);
  try {
    const codemod = (
      CODEMODS as Record<string, typeof rewriteCheckedServerCalls>
    )[name];
    if (!codemod) {
      throw NextlyError.invalidInput({
        message: `There is no codemod named "${name}". Codemods: ${Object.keys(CODEMODS).join(", ")}.`,
        logContext: { reason: "codemod-unknown", name },
      });
    }
    const root = resolve(globalOpts.cwd ?? process.cwd());
    const { parse } = await import("@babel/parser");
    const files = (
      await Promise.all(
        (paths.length > 0 ? paths : ["."]).map(path =>
          sourceFiles(resolve(root, path))
        )
      )
    ).flat();

    const reports: FileReport[] = [];
    const unreadable: { path: string; error: string }[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      const path = relative(root, file);
      const result = codemod(source, file, parse);
      if ("unreadable" in result) {
        unreadable.push({ path, error: result.unreadable });
        continue;
      }
      if (result.rewritten.length === 0 && result.unrewritable.length === 0)
        continue;
      reports.push({
        path,
        rewritten: result.rewritten,
        unrewritable: result.unrewritable,
      });
      if (options.dryRun !== true && result.output !== source) {
        await writeFile(file, result.output, "utf8");
      }
    }

    const rewritten = reports.flatMap(report =>
      report.rewritten.map(site => where(report.path, site))
    );
    const unrewritable = reports.flatMap(report =>
      report.unrewritable.map(
        site => `${where(report.path, site)}: ${site.reason ?? ""}`
      )
    );
    if (options.json === true) {
      process.stdout.write(
        `${JSON.stringify(
          {
            codemod: name,
            dryRun: options.dryRun === true,
            filesRead: files.length,
            files: reports,
            unreadable,
          },
          null,
          2
        )}\n`
      );
      return;
    }
    const verb = options.dryRun === true ? "Would rewrite" : "Rewrote";
    if (rewritten.length === 0) {
      logger.info(
        `No call needed changing in ${counted(files.length, "file")}.`
      );
    } else {
      const changed = reports.filter(
        report => report.rewritten.length > 0
      ).length;
      logger.success(
        `${verb} ${counted(rewritten.length, "call")} in ${counted(changed, "file")}:`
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
      for (const file of unreadable) logger.item(`${file.path}: ${file.error}`);
    }
  } catch (error) {
    exitWithError(logger, error);
  }
}
