/**
 * Carrying out the plan of `nextly agents setup`: the package first, then each file the plan
 * writes, exactly as planned, then Nextly's record of what it now owns in those files.
 *
 * Every write stays inside the project. A file is written only at its planned path under the
 * project folder, and never through a link: where the file, or a folder between the project and
 * it, is a symbolic link (which may point anywhere, a home folder included), it is left alone and
 * the run says so. A file that changed since the plan read it is left alone too, so the person's
 * edit made meanwhile is never overwritten.
 *
 * Each file is written whole to a new file beside it, then put in its place in one step, so a run
 * stopped part way never leaves a file cut short: an existing file is replaced by the rename, and
 * a new one is linked into place only while nothing is there yet.
 *
 * @module cli/agents-setup/apply
 * @experimental
 */
import { randomBytes } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

import type { Owned } from "../agents/mcp-files/file-edit";
import {
  agentsFileNotWritten,
  agentsInstallFailed,
} from "../errors/areas/agents";

import type { PackageStep, SetupPlan } from "./plan";
import { RECORD_FILE, recordText, recordWith } from "./record";

/** What carrying out the plan needs from outside: running the package manager. */
export interface ApplyDeps {
  install(step: PackageStep): Promise<{ readonly code: number }>;
}

/** A file the run left alone though the plan wrote it, and why. */
export interface LeftAlone {
  readonly file: string;
  readonly why: string;
}

/** What the run did. */
export interface Applied {
  /** Whether the package was added. */
  readonly added: boolean;
  /** The files written, in the plan's order, Nextly's record last where it changed. */
  readonly written: readonly string[];
  readonly leftAlone: readonly LeftAlone[];
}

/** Whether `path` is a link, its target there or not (`existsSync` answers false for a dangling one). */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Why `file`, under `projectRoot`, can't be written safely, or undefined where it can: a path that
 * leaves the project, or a link on the way to it.
 */
function unsafePath(projectRoot: string, file: string): string | undefined {
  const root = resolve(projectRoot);
  const inside = relative(root, resolve(root, file));
  if (inside === "" || inside.startsWith("..") || inside.startsWith(sep)) {
    return "its path leaves the project folder";
  }
  let at = root;
  for (const part of inside.split(sep)) {
    at = resolve(at, part);
    if (isLink(at)) {
      return `${relative(root, at).split(sep).join("/")} is a link, which may lead outside the project`;
    }
    if (!existsSync(at)) break;
  }
  return undefined;
}

/** The project's `file` as it stands now, or undefined where there is none. */
function currentText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/**
 * Puts `text` at `path` in one step: written whole to a new file beside it, then renamed over an
 * existing file, or linked into place where there was none (which refuses a file made meanwhile).
 */
function writeWhole(path: string, text: string, created: boolean): void {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.nextly-tmp`;
  writeFileSync(temporary, text, { flag: "wx" });
  try {
    if (created) placeNew(temporary, path);
    else renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** The codes of a file system that keeps no hard links. */
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "ENOSYS", "EXDEV"]);

/**
 * Puts the new file `temporary` at `path` only while nothing is there: by a hard link, which
 * refuses an existing file in the same step, or, where the file system keeps no hard links, by a
 * rename right after finding the path still free.
 */
function placeNew(temporary: string, path: string): void {
  try {
    linkSync(temporary, path);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "";
    if (!NO_LINKS.has(code) || existsSync(path)) throw error;
    renameSync(temporary, path);
  }
}

/** Writes `text` to the project's `file`, read as `read` when planned, or answers why it was left alone. */
function writePlanned(
  projectRoot: string,
  file: string,
  read: string | undefined,
  text: string
): string | undefined {
  const unsafe = unsafePath(projectRoot, file);
  if (unsafe !== undefined) return unsafe;
  const path = resolve(projectRoot, file);
  if (currentText(path) !== read) {
    return "it changed since the plan read it; run the command again to see the new plan";
  }
  mkdirSync(dirname(path), { recursive: true });
  writeWhole(path, text, read === undefined);
  return undefined;
}

/** Writes `text` to `file`, throwing the run's refusal where the system refuses the write. */
function writeOrThrow(
  projectRoot: string,
  file: string,
  read: string | undefined,
  text: string,
  written: readonly string[]
): string | undefined {
  try {
    return writePlanned(projectRoot, file, read, text);
  } catch (error) {
    throw agentsFileNotWritten(file, written, error);
  }
}

/** Writes each file the plan writes, in order, and answers which were written and which left alone. */
function writeAll(
  plan: SetupPlan,
  projectRoot: string
): { written: string[]; leftAlone: LeftAlone[]; owned: Record<string, Owned> } {
  const written: string[] = [];
  const leftAlone: LeftAlone[] = [];
  const owned: Record<string, Owned> = {};
  for (const file of plan.tools.flatMap(tool => tool.files)) {
    if (file.edit.kind !== "write") continue;
    const why = writeOrThrow(
      projectRoot,
      file.file,
      file.read,
      file.edit.text,
      written
    );
    if (why !== undefined) {
      leftAlone.push({ file: file.file, why });
      continue;
    }
    written.push(file.file);
    owned[file.file] = file.owned;
  }
  // A file gone since the record named it leaves the record.
  for (const skipped of plan.skipped) {
    if (skipped.offRecord) owned[skipped.file] = {};
  }
  return { written, leftAlone, owned };
}

/** Carries out `plan` in `projectRoot`: the package, then the files, then the record. */
export async function applySetup(
  plan: SetupPlan,
  projectRoot: string,
  deps: ApplyDeps
): Promise<Applied> {
  const step = plan.package;
  const adds = step !== undefined && step.state !== "present";
  if (adds) {
    // Before any file: an MCP file that starts a package the project lacks starts nothing.
    const ran = await deps.install(step);
    if (ran.code !== 0) throw agentsInstallFailed(step.install, ran.code);
  }
  const files = writeAll(plan, projectRoot);
  const record = recordText(recordWith(plan.record, files.owned));
  const recordChanged =
    Object.keys(files.owned).length > 0 && record !== plan.recordRead;
  if (recordChanged) {
    const why = writeOrThrow(
      projectRoot,
      RECORD_FILE,
      plan.recordRead,
      record,
      files.written
    );
    if (why === undefined) files.written.push(RECORD_FILE);
    else files.leftAlone.push({ file: RECORD_FILE, why });
  }
  return { added: adds, written: files.written, leftAlone: files.leftAlone };
}
