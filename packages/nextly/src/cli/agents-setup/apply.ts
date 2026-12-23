/**
 * Carrying out the plan of `nextly agents setup`: the package first, then each file the plan
 * writes, exactly as planned.
 *
 * Every write stays inside the project. A file is written only at its planned path under the
 * project folder, and never through a link: where the file, or a folder between the project and
 * it, is a symbolic link (which may point anywhere, a home folder included), it is left alone and
 * the run says so. A file that changed since the plan read it is left alone too, so the person's
 * edit made meanwhile is never overwritten; a file that was absent is created only while it still
 * is (`wx`).
 *
 * @module cli/agents-setup/apply
 * @experimental
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

import {
  agentsFileNotWritten,
  agentsInstallFailed,
} from "../errors/areas/agents";

import type { PackageStep, PlannedFile, SetupPlan } from "./plan";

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
  /** The files written, in the plan's order. */
  readonly written: readonly string[];
  readonly leftAlone: readonly LeftAlone[];
}

/**
 * Why `file`, under `projectRoot`, can't be written safely, or undefined where it can: a path that
 * leaves the project, or a link on the way to it.
 */
function unsafePath(projectRoot: string, file: string): string | undefined {
  const root = resolve(projectRoot);
  const path = resolve(root, file);
  const inside = relative(root, path);
  if (inside === "" || inside.startsWith("..") || inside.startsWith(sep)) {
    return "its path leaves the project folder";
  }
  let at = root;
  for (const part of inside.split(sep)) {
    at = resolve(at, part);
    if (!existsSync(at) && !isDanglingLink(at)) break;
    if (lstatSync(at).isSymbolicLink()) {
      return `${relative(root, at).split(sep).join("/")} is a link, which may lead outside the project`;
    }
  }
  return undefined;
}

/** Whether `path` is a link whose target is gone (`existsSync` answers false for one). */
function isDanglingLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The project's `file` as it stands now, or undefined where there is none. */
function currentText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** Writes one planned file, or answers why it was left alone. */
function writePlanned(
  projectRoot: string,
  planned: PlannedFile,
  text: string
): string | undefined {
  const unsafe = unsafePath(projectRoot, planned.file);
  if (unsafe !== undefined) return unsafe;
  const path = resolve(projectRoot, planned.file);
  if (currentText(path) !== planned.read) {
    return "it changed since the plan read it; run the command again to see the new plan";
  }
  mkdirSync(dirname(path), { recursive: true });
  // A file that was absent is created only while it still is: `wx` refuses one made meanwhile.
  writeFileSync(path, text, planned.read === undefined ? { flag: "wx" } : {});
  return undefined;
}

/** Writes each file the plan writes, in order, and answers which were written and which left alone. */
function writeAll(
  plan: SetupPlan,
  projectRoot: string
): { written: string[]; leftAlone: LeftAlone[] } {
  const written: string[] = [];
  const leftAlone: LeftAlone[] = [];
  const planned = plan.tools.flatMap(tool => tool.files);
  for (const file of planned) {
    if (file.edit.kind !== "write") continue;
    let why: string | undefined;
    try {
      why = writePlanned(projectRoot, file, file.edit.text);
    } catch (error) {
      throw agentsFileNotWritten(file.file, written, error);
    }
    if (why === undefined) written.push(file.file);
    else leftAlone.push({ file: file.file, why });
  }
  return { written, leftAlone };
}

/** Carries out `plan` in `projectRoot`: the package, then the files. */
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
  return { added: adds, ...writeAll(plan, projectRoot) };
}
