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
 * stopped part way never leaves a file cut short: an existing file is replaced by the rename, with
 * its permission bits kept (a file kept private, holding a server's secrets, stays private, and
 * what it held is only its owner's to read while it is written), and a new one is linked into
 * place only while nothing is there yet; a file made there meanwhile is left alone, as one changed
 * since the plan read it is.
 *
 * Nextly's record is written last, for every file the run wrote or found already as planned. Where
 * the system refuses a write part way, the record is still written for the files written before
 * it, so the run again, once the cause is fixed, finds them on the record.
 *
 * @module cli/agents-setup/apply
 * @experimental
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

import {
  agentsFileNotWritten,
  agentsInstallFailed,
} from "../errors/areas/agents";

import { settledFiles, type PackageStep, type SetupPlan } from "./plan";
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

/** The code of a file system error, or "" for anything else. */
function codeOf(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "";
}

/** Why a file the plan found absent is left alone: one was made there since. */
const MADE_MEANWHILE =
  "a file was made there since the plan read it; run the command again to see the new plan";

/**
 * Puts `text` at `path` in one step: written whole to a new file beside it, then renamed over an
 * existing file, with that file's permission bits, or linked into place where there was none.
 * Answers false where a file was made at `path` meanwhile, which is then left as it is. A write
 * that fails, on a disk that fills up part way through the text too, leaves nothing beside `path`.
 *
 * A replacement carries the file's own text, a server's token perhaps, so the new file is its
 * owner's alone from the moment it exists, and takes the replaced file's bits once it is whole. A
 * file made where there was none holds only Nextly's entries and takes the process's default bits.
 * Windows keeps no such bits: there both files take the access their folder gives.
 */
function writeWhole(path: string, text: string, created: boolean): boolean {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.nextly-tmp`;
  // Made before the clean-up below covers it, so only a file this run made is ever removed.
  const opened = openSync(temporary, "wx", created ? 0o666 : 0o600);
  try {
    try {
      writeFileSync(opened, text);
    } finally {
      closeSync(opened);
    }
    if (created) return placeNew(temporary, path);
    // Set after the write: the mode a write is given passes through the process's umask.
    chmodSync(temporary, statSync(path).mode & 0o7777);
    renameSync(temporary, path);
    return true;
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** The codes of a file system that keeps no hard links. */
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "ENOSYS", "EXDEV"]);

/**
 * Puts the new file `temporary` at `path` only while nothing is there: by a hard link, which
 * refuses an existing file in the same step, or, where the file system keeps no hard links, by a
 * rename right after finding the path still free. False where a file is there now.
 */
function placeNew(temporary: string, path: string): boolean {
  try {
    linkSync(temporary, path);
    return true;
  } catch (error) {
    const code = codeOf(error);
    if (code === "EEXIST") return false;
    if (!NO_LINKS.has(code)) throw error;
    if (existsSync(path)) return false;
    renameSync(temporary, path);
    return true;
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
  return writeWhole(path, text, read === undefined)
    ? undefined
    : MADE_MEANWHILE;
}

/** How writing Nextly's record ended. */
type RecordWrite =
  | { readonly kind: "written" | "unchanged" }
  | { readonly kind: "left-alone"; readonly why: string };

/** Writes Nextly's record as `plan` leaves it with `written` done, where that changes what it holds. */
function writeRecord(
  plan: SetupPlan,
  projectRoot: string,
  written: readonly string[]
): RecordWrite {
  const record = recordWith(
    plan.record,
    settledFiles(plan, new Set(written)),
    plan.config
  );
  const text = recordText(record);
  const readable =
    plan.recordRead !== undefined && plan.recordProblem === undefined;
  const unchanged = readable
    ? text === recordText(plan.record)
    : Object.keys(record.files).length === 0;
  if (unchanged) return { kind: "unchanged" };
  const why = writePlanned(projectRoot, RECORD_FILE, plan.recordRead, text);
  return why === undefined ? { kind: "written" } : { kind: "left-alone", why };
}

/**
 * Writes each file the plan writes, in order, and answers which were written and which left alone.
 * Where the system refuses one, the record is written for those before it, then the refusal thrown.
 */
function writeAll(
  plan: SetupPlan,
  projectRoot: string
): { written: string[]; leftAlone: LeftAlone[] } {
  const written: string[] = [];
  const leftAlone: LeftAlone[] = [];
  for (const file of plan.tools.flatMap(tool => tool.files)) {
    if (file.edit.kind !== "write") continue;
    let why: string | undefined;
    try {
      why = writePlanned(projectRoot, file.file, file.read, file.edit.text);
    } catch (error) {
      throw agentsFileNotWritten(
        file.file,
        [...written, ...recordedAfterRefusal(plan, projectRoot, written)],
        error
      );
    }
    if (why === undefined) written.push(file.file);
    else leftAlone.push({ file: file.file, why });
  }
  return { written, leftAlone };
}

/** The record written for `written` after a refusal, as the files it names; none where it couldn't be. */
function recordedAfterRefusal(
  plan: SetupPlan,
  projectRoot: string,
  written: readonly string[]
): string[] {
  try {
    return writeRecord(plan, projectRoot, written).kind === "written"
      ? [RECORD_FILE]
      : [];
  } catch {
    // The refusal being reported says what to fix; the record is written by the run again.
    return [];
  }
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
  let record: RecordWrite;
  try {
    record = writeRecord(plan, projectRoot, files.written);
  } catch (error) {
    throw agentsFileNotWritten(RECORD_FILE, files.written, error);
  }
  if (record.kind === "written") files.written.push(RECORD_FILE);
  if (record.kind === "left-alone") {
    files.leftAlone.push({ file: RECORD_FILE, why: record.why });
  }
  return { added: adds, written: files.written, leftAlone: files.leftAlone };
}
