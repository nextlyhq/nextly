#!/usr/bin/env node
/**
 * Fails when a file a pull request adds or changes is not formatted the way the
 * commit hook would format it.
 *
 * Formatting is otherwise enforced only by lint-staged, on the machine that
 * makes a commit. A commit that skips the hook lands unformatted: a web edit, a
 * bot's commit, a commit made with `HUSKY=0` or `--no-verify`. The next person
 * to merge the default branch into their own branch then stages those files,
 * their hook reformats them, and the formatting arrives in an unrelated pull
 * request where a reviewer has to tell it apart from the real change.
 *
 * ## The same files the hook formats, by the hook's own answer
 *
 * Which files are formatted is read from `lint-staged.config.mjs`: a pattern
 * belongs to the check when one of its commands runs Prettier, and a path
 * matches a pattern exactly as lint-staged matches it. A list of extensions
 * written here would agree with the hook today and drift the first time either
 * changed, and the drift would show only as a pull request failing over a file
 * its author's hook never touched, or passing one it would have reformatted.
 *
 * Prettier then runs as the hook runs it: its own command line over the file
 * paths, so the repository's settings and its `.prettierignore` decide what
 * "formatted" means, as they do at commit time.
 *
 * ## Only what the pull request adds or changes
 *
 * A file the pull request does not touch never fails it: formatting someone
 * else's file is not its author's job. Deleted files have nothing left to
 * check, and a file only RENAMED keeps its content, so it is not this pull
 * request's formatting either. A rename that also edits the file is checked.
 *
 * `--all` checks every tracked file instead, for the one-time pass that formats
 * what is already on the default branch, and to confirm afterwards that
 * nothing is left.
 *
 * @module check-format
 */
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";

import micromatch from "micromatch";

import hookConfig from "../lint-staged.config.mjs";

/**
 * Prettier's own command line, found by resolving the package as an import
 * does. A literal path into `node_modules` assumes one install layout.
 */
const PRETTIER_BIN = fileURLToPath(
  import.meta.resolve("prettier/bin/prettier.cjs")
);

/**
 * How lint-staged matches a staged path against a pattern (its
 * `generateTasks`): dot files included, and a pattern with no `/` matched
 * against the file's name in any directory.
 */
function matchesAsTheHookDoes(file, pattern) {
  return micromatch.isMatch(file, pattern, {
    dot: true,
    matchBase: !pattern.includes("/"),
    posixSlashes: true,
    strictBrackets: true,
  });
}

/** A command that runs Prettier, by itself or through `pnpm exec` or `npx`. */
const RUNS_PRETTIER = /(?:^|\s)prettier(?:\s|$)/;

/**
 * The hook's patterns whose commands run Prettier.
 *
 * A pattern's task is a command, a list of them, or a function from the staged
 * files to either, as lint-staged allows. A function is asked with one
 * placeholder path, since the commands it builds are what is read, not the
 * files they name.
 *
 * @param {Record<string, unknown>} [config] a lint-staged configuration
 * @returns {Promise<string[]>} the patterns, in the configuration's order
 */
export async function formattedPatterns(config = hookConfig) {
  const patterns = [];

  for (const [pattern, task] of Object.entries(config)) {
    const commands =
      typeof task === "function" ? await task(["placeholder"]) : task;
    const list = Array.isArray(commands) ? commands : [commands];
    if (
      list.some(
        command => typeof command === "string" && RUNS_PRETTIER.test(command)
      )
    ) {
      patterns.push(pattern);
    }
  }

  return patterns;
}

/**
 * The paths among `files` that the hook would format.
 *
 * @param {string[]} files repository-relative paths, with `/` separators
 * @param {string[]} patterns from {@link formattedPatterns}
 * @returns {string[]} the paths, in the order given
 */
export function selectFormatted(files, patterns) {
  return files.filter(file =>
    patterns.some(pattern => matchesAsTheHookDoes(file, pattern))
  );
}

/**
 * The paths a range adds or changes, read from `git diff --name-status -z`.
 *
 * Added, copied, modified and type-changed paths count. A deleted path has
 * nothing to check. A rename counts only when git scores it below 100, that is
 * when the file's content changed as well as its name; it is then checked under
 * its new name.
 *
 * @param {string} output the diff's NUL-separated name-status output
 * @returns {string[]} the paths to check
 */
export function changedPaths(output) {
  const tokens = output.split("\0").filter(token => token !== "");
  const paths = [];

  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i];
    if (status.startsWith("R") || status.startsWith("C")) {
      const renamedOnly = status === "R100";
      if (!renamedOnly) paths.push(tokens[i + 2]);
      i += 3;
      continue;
    }
    if (status !== "D") paths.push(tokens[i + 1]);
    i += 2;
  }

  return paths;
}

/** True for a regular file on disk: not a deleted path, a symlink or a directory. */
function isRegularFile(file) {
  try {
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
}

/** Files per Prettier call, well under any platform's argument limit. */
const CHUNK = 200;

/**
 * The files Prettier reports as unformatted, and any it could not read.
 *
 * `--list-different` prints each unformatted path and exits 1, and exits 2 on
 * a file it cannot parse. A file the hook could not format is not formatted
 * either, so the second is reported with the first rather than passed.
 *
 * @param {string[]} files paths to check
 * @returns {{unformatted: string[], failures: string[]}}
 */
export function prettierVerdict(files) {
  const unformatted = [];
  const failures = [];

  for (let start = 0; start < files.length; start += CHUNK) {
    const chunk = files.slice(start, start + CHUNK);
    const run = spawnSync(
      process.execPath,
      [PRETTIER_BIN, "--list-different", "--", ...chunk],
      {
        encoding: "utf8",
      }
    );
    const listed = run.stdout.split("\n").filter(line => line.trim() !== "");
    if (run.status === 0 || run.status === 1) {
      unformatted.push(...listed);
      continue;
    }
    unformatted.push(...listed);
    failures.push(run.stderr.trim() || `prettier exited ${String(run.status)}`);
  }

  return { unformatted, failures };
}

/** The paths to check for the arguments given, or null when they name none. */
function candidates(argv) {
  if (argv[0] === "--all" && argv.length === 1) {
    return execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
      .split("\0")
      .filter(file => file !== "");
  }
  if (argv[0] === "--base" && argv.length === 2) {
    // `--find-renames` explicitly: a pure rename is told apart only when git
    // detects it, and `diff.renames` is a setting a checkout may turn off.
    const output = execFileSync(
      "git",
      [
        "diff",
        "--name-status",
        "-z",
        "--find-renames",
        "--no-ext-diff",
        argv[1],
        "HEAD",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
    );
    return changedPaths(output);
  }
  return null;
}

/**
 * Runs the check from the repository root.
 *
 * @param {string[]} argv `--base <ref>`, or `--all`
 * @returns {Promise<number>} the exit code: 0 formatted, 1 not, 2 misused
 */
async function main(argv) {
  const paths = candidates(argv);
  if (paths === null) {
    console.error("usage: node scripts/check-format.mjs --base <ref> | --all");
    return 2;
  }

  const files = selectFormatted(paths, await formattedPatterns()).filter(
    isRegularFile
  );
  if (files.length === 0) {
    console.log(
      "check-format: no file of a kind the commit hook formats to check."
    );
    return 0;
  }

  const { unformatted, failures } = prettierVerdict(files);
  for (const failure of failures) console.error(failure);
  if (unformatted.length === 0 && failures.length === 0) {
    console.log(
      `check-format: ${String(files.length)} file(s) checked, all formatted.`
    );
    return 0;
  }

  if (unformatted.length > 0) {
    console.error(
      `check-format: ${String(unformatted.length)} file(s) are not formatted:`
    );
    for (const file of unformatted) console.error(`  ${file}`);
    console.error(
      `Format them with: pnpm exec prettier --write ${unformatted.map(file => JSON.stringify(file)).join(" ")}`
    );
  }
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
