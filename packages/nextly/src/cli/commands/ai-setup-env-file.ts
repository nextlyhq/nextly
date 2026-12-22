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
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

import {
  aiSetupEnvFileUnsafe,
  aiSetupEnvValueDiffers,
} from "../errors/areas/ai";

/** Whether git tracks a file (relative to the root), or doesn't ignore it; null with no git repository. */
export type GitKeeps = (file: string) => "tracked" | "not-ignored" | null;

/** The project's local env file: `.env.local` where there is one, else `.env`. */
export function localEnvFile(root: string): ".env.local" | ".env" {
  return existsSync(join(root, ".env.local")) ? ".env.local" : ".env";
}

/** The line that sets `variable`, as an env file writes it, `export` allowed. */
function lineFor(variable: string): RegExp {
  return new RegExp(`^\\s*(?:export\\s+)?${variable}\\s*=(.*)$`);
}

/** A value as an env file holds it: unquoted, with a trailing comment dropped. */
function valueOf(raw: string): string {
  const text = raw.trim();
  const quoted = /^(['"])(.*)\1$/.exec(text);
  if (quoted) return quoted[2] ?? "";
  return text.replace(/\s+#.*$/, "").trim();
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
  if (kept === "tracked") throw aiSetupEnvFileUnsafe(file, "git tracks it");
  if (kept === "not-ignored") {
    throw aiSetupEnvFileUnsafe(file, "git doesn't ignore it");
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
  gitKeeps: GitKeeps
): KeyWritten {
  const file = localEnvFile(root);
  checkEnvFile(root, file, gitKeeps);
  const path = join(root, file);
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const lines = before.split("\n");
  const at = lines.findIndex(line => lineFor(variable).test(line));
  let after: string;
  let change: KeyWritten["change"];
  if (at >= 0) {
    const value = valueOf(lineFor(variable).exec(lines[at] ?? "")?.[1] ?? "");
    if (value === key) return { file, change: "unchanged" };
    if (value !== "") throw aiSetupEnvValueDiffers(file, variable);
    lines[at] = `${variable}=${key}`;
    after = lines.join("\n");
    change = "filled";
  } else {
    const ending = before === "" || before.endsWith("\n") ? "" : "\n";
    after = `${before}${ending}# Added by nextly ai setup\n${variable}=${key}\n`;
    change = "added";
  }
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  const temporary = join(
    dirname(path),
    `.${file}.nextly-ai-setup-${process.pid}`
  );
  writeFileSync(temporary, after, { mode, flag: "wx" });
  renameSync(temporary, path);
  return { file, change };
}

/** Whether git tracks `file`, or doesn't ignore it, in `root`'s repository; null outside one. */
export function gitKeepsIn(
  root: string,
  file: string
): "tracked" | "not-ignored" | null {
  const git = (args: string[]): boolean => {
    try {
      execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  if (!git(["rev-parse", "--is-inside-work-tree"])) return null;
  if (git(["ls-files", "--error-unmatch", "--", file])) return "tracked";
  return git(["check-ignore", "-q", "--", file]) ? null : "not-ignored";
}
