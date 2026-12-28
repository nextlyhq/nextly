/**
 * Where `nextly ai setup` writes a key on this machine: the project's local
 * environment file, the one Next.js reads for local secrets (`.env.local`
 * where there is one, else `.env`). One line is added, or an empty `NAME=`
 * line filled in place; a line holding another value is never overwritten,
 * and every other line is left as it is. A file git tracks or doesn't
 * ignore, and a link out of the project, are refused. A refusal names the
 * file and the variable, never a value.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @experimental
 * @module cli/commands/ai-setup-env-file
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

import { parse } from "dotenv";

import {
  aiSetupEnvFileTracked,
  aiSetupEnvFileUnsafe,
  aiSetupEnvLineByHand,
  aiSetupEnvValueDiffers,
} from "../errors/areas/ai";

/**
 * Whether git tracks a file (relative to the root), doesn't ignore it, or
 * can't be asked (no git to run, so whether it is ignored is unknown); null
 * where the project is in no git repository.
 */
export type GitKeeps = (
  file: string
) => "tracked" | "not-ignored" | "unknown" | null;

/** The project's local env file: `.env.local` where there is one, else `.env`. */
export function localEnvFile(root: string): ".env.local" | ".env" {
  return existsSync(join(root, ".env.local")) ? ".env.local" : ".env";
}

/**
 * Whether `line` assigns `variable`, as the loader reads it: dotenv's own
 * grammar (`NAME=value`, `export NAME=value`, `NAME: value`), so a form the
 * loader takes is never missed. Read a line at a time only once the file has
 * no value over several lines (`refuseUncertain`).
 */
function assigns(line: string, variable: string): boolean {
  return Object.hasOwn(parse(line), variable);
}

/**
 * The value `line` gives `variable`, read by the same parser `nextly plugins
 * add` reads env files with (dotenv's), so `NAME= # paste here` and
 * `NAME="" # note` read as empty here as they do there.
 */
function valueOf(line: string, variable: string): string {
  return parse(line)[variable] ?? "";
}

/** What writing the key did to the env file. */
export interface KeyWritten {
  readonly file: string;
  readonly change: "added" | "filled" | "unchanged";
}

/**
 * Whether `file` may hold a key: not a link out of the project, and kept
 * out of git (ignored, and not tracked). Refused naming why.
 */
function checkEnvFile(root: string, file: string, gitKeeps: GitKeeps): void {
  const path = join(root, file);
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    const inside = relative(realpathSync(root), realpathSync(path));
    if (inside.startsWith("..") || isAbsolute(inside)) {
      throw aiSetupEnvFileUnsafe(
        file,
        "it is a link that leads out of the project"
      );
    }
  }
  const kept = gitKeeps(file);
  if (kept === "tracked") throw aiSetupEnvFileTracked(file);
  if (kept === "not-ignored") {
    throw aiSetupEnvFileUnsafe(file, "git doesn't ignore it");
  }
  // Closed where it can't be told: a key goes into no file that might be
  // committed.
  if (kept === "unknown") {
    throw aiSetupEnvFileUnsafe(
      file,
      "git can't be run here to check that it ignores the file"
    );
  }
}

/** What the write reaches of the file system, replaceable in a test. */
export interface EnvFileSystem {
  rename(from: string, to: string): void;
}

const NODE_FILE_SYSTEM: EnvFileSystem = {
  rename: (from, to) => renameSync(from, to),
};

/** How many times a rename refused as busy (Windows) is tried, and how long apart. */
const RENAME_TRIES = 40;
const RENAME_WAIT_MS = 50;

/** The refusals a rename is tried again for: a file held for a moment (Windows, a scanner). */
const BUSY_CODES: ReadonlySet<unknown> = new Set(["EPERM", "EBUSY", "EACCES"]);

/** Waits `ms` without a timer, for a rename tried again on Windows. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Renames `from` over `to`, trying again a few times where Windows refuses
 * it as busy (`EPERM`, `EBUSY`, `EACCES`, for about two seconds: an editor
 * or a virus scanner holding the
 * file for a moment).
 */
function renameOver(fs: EnvFileSystem, from: string, to: string): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.rename(from, to);
      return;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (attempt >= RENAME_TRIES || !BUSY_CODES.has(code)) {
        throw error;
      }
      pause(RENAME_WAIT_MS);
    }
  }
}

/**
 * The env file the key is written to: the project's local one, unless a
 * file read before it (`precedence`: the files the run's environment loader
 * read, highest first, as `environmentFilesRead` gives them) assigns the
 * variable, even empty. That file's assignment wins at every start, so it is
 * the one written, under the same rules (an empty value filled in place,
 * another refused); writing below it would report a key the site never
 * reads.
 */
function fileToWrite(
  root: string,
  variable: string,
  precedence: readonly string[],
  mode: string | undefined
): string {
  const local = destinationFor(root, variable, precedence, mode);
  const at = precedence.indexOf(local);
  // Read before the local file: those listed ahead of it, or, where it isn't
  // listed (a `.env` not yet made, the last in precedence), every one.
  const above = at === -1 ? precedence : precedence.slice(0, at);
  const shadowing = above.find(name => {
    const path = join(root, name);
    if (!existsSync(path)) return false;
    const text = readFileSync(path, "utf8");
    refuseUncertain(text, name, variable);
    return text.split(/\r?\n/).some(line => assigns(line, variable));
  });
  return shadowing ?? local;
}

/**
 * The local file the run's mode reads: `.env.local` where there is one, else
 * `.env`; in test mode, where Next.js reads no `.env.local`, the
 * `.env.test.local` the loader read, or none, and the line is left to add
 * by hand.
 */
function destinationFor(
  root: string,
  variable: string,
  precedence: readonly string[],
  mode: string | undefined
): string {
  if (mode !== "test") return localEnvFile(root);
  const testLocal = ".env.test.local";
  if (precedence.includes(testLocal)) return testLocal;
  throw aiSetupEnvLineByHand(
    testLocal,
    variable,
    "in test mode Next.js reads no .env.local, and there is no .env.test.local to fill"
  );
}

/**
 * Whether `text` holds a quoted value that runs over more than one line: a
 * line opening a quote it doesn't close. Its lines can't be told apart from
 * assignments by reading them one at a time.
 */
function hasMultilineValue(text: string): boolean {
  return text.split(/\r?\n/).some(line => {
    const opened =
      /^\s*(?:export\s+)?[A-Za-z_][\w.-]*\s*(?:=|:)\s*(["'`])(.*)$/.exec(line);
    if (opened === null) return false;
    const [, quote, rest] = opened;
    return !(rest ?? "").includes(quote ?? "");
  });
}

/** Refuses an edit of `file` that isn't certain: a value over several lines. */
function refuseUncertain(text: string, file: string, variable: string): void {
  if (hasMultilineValue(text)) {
    throw aiSetupEnvLineByHand(
      file,
      variable,
      "a value in it runs over several lines, so its lines can't be told apart with certainty"
    );
  }
}

/**
 * Writes `variable=key` into the project's local env file: fills an empty
 * `variable=` line in place, adds one at the end where there is none, and
 * refuses where the line holds another value. Every other line is left as
 * it is. Written to a file beside it and renamed over it, keeping its mode
 * (a new file is the owner's alone), so a stop part-way leaves the old file
 * whole. The key is never printed: a refusal names the file and the variable.
 */
export function writeKeyLine(
  root: string,
  variable: string,
  key: string,
  gitKeeps: GitKeeps,
  fs: EnvFileSystem = NODE_FILE_SYSTEM,
  precedence: readonly string[] = [],
  envMode?: string
): KeyWritten {
  const file = fileToWrite(root, variable, precedence, envMode);
  checkEnvFile(root, file, gitKeeps);
  const path = join(root, file);
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  refuseUncertain(before, file, variable);
  const edited = editedText(before, file, variable, key);
  if (edited === "unchanged") return { file, change: "unchanged" };
  replaceFile(fs, path, edited.after);
  return { file, change: edited.change };
}

/**
 * `before` with `variable=key` in it: the last assignment of the variable filled where it is
 * empty, or a line added at the end where there is none; "unchanged" where it already holds the
 * key. Refuses an assignment holding another value, naming the file and the variable only.
 */
function editedText(
  before: string,
  file: string,
  variable: string,
  key: string
): { after: string; change: "filled" | "added" } | "unchanged" {
  // The file's own line ending, kept: a Windows file stays CRLF.
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  const lines = before.split(/\r?\n/);
  // The last assignment is the one that counts, as dotenv reads a file
  // that names the variable twice: that one is filled or refused.
  const at = lines.findLastIndex(line => assigns(line, variable));
  if (at < 0) {
    const ending = before === "" || before.endsWith("\n") ? "" : eol;
    return {
      after: `${before}${ending}# Added by nextly ai setup${eol}${variable}=${key}${eol}`,
      change: "added",
    };
  }
  const value = valueOf(lines[at] ?? "", variable);
  if (value === key) return "unchanged";
  if (value !== "") throw aiSetupEnvValueDiffers(file, variable);
  lines[at] = `${variable}=${key}`;
  return { after: lines.join(eol), change: "filled" };
}

/**
 * Replaces the file at `path` with `after`: written to a file beside it and renamed over it,
 * keeping its mode (a new file is the owner's alone), so a stop part-way leaves the old file whole.
 */
function replaceFile(fs: EnvFileSystem, path: string, after: string): void {
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  // Named so the ignore rules that cover env files cover it too (`.env*`,
  // `.env*.local`): it holds every secret the file does, for a moment.
  const temporary = join(dirname(path), `.env.nextly-tmp-${process.pid}.local`);
  try {
    writeFileSync(temporary, after, { mode, flag: "wx" });
    renameOver(fs, temporary, path);
  } catch (error) {
    // Never left behind: it holds the key. A failure to remove it never
    // hides why the write failed.
    try {
      rmSync(temporary, { force: true });
    } catch {
      // The first error is the one that says what went wrong.
    }
    throw error;
  }
}

/**
 * Whether git tracks `file`, or doesn't ignore it, in `root`'s repository;
 * null outside one, and unknown where git can't be run (`command`, a test's
 * own, unless given).
 */
export function gitKeepsIn(
  root: string,
  file: string,
  command = "git"
): ReturnType<GitKeeps> {
  const git = (args: string[]): boolean => {
    try {
      execFileSync(command, ["-C", root, ...args], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  // No git to run at all: whether the file is ignored can't be told.
  try {
    execFileSync(command, ["--version"], { stdio: "ignore" });
  } catch {
    return "unknown";
  }
  // Outside a repository git says so; any other refusal (a folder another
  // user owns, as WSL's /mnt/c, Docker or a network drive give, which git
  // calls dubious ownership) leaves whether the file is ignored unknown.
  const inside = spawnSync(
    command,
    ["-C", root, "rev-parse", "--is-inside-work-tree"],
    { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }
  );
  if (inside.status !== 0) {
    return /not a git repository/i.test(inside.stderr ?? "") ? null : "unknown";
  }
  if (git(["ls-files", "--error-unmatch", "--", file])) return "tracked";
  return git(["check-ignore", "-q", "--", file]) ? null : "not-ignored";
}
