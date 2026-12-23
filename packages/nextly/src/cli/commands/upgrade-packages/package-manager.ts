/**
 * The package manager a project is installed with, and how `nextly upgrade`
 * asks it for the three things it needs: what a registry holds for a
 * package, an install after `package.json` changed, and an install that puts
 * back what the lockfile records.
 *
 * Detected as the scaffold detects it: the project's own lockfile first,
 * then its `packageManager` field, then the same two in each folder above it
 * (a workspace keeps one lockfile at its root), and npm where nothing says.
 *
 * @module cli/commands/upgrade-packages/package-manager
 */

import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  detectPackageManager,
  lockfileOf,
  type DetectedManager,
  type PackageManager,
  type YarnKind,
} from "../../../shared/lib/project-package-manager";
import { exitStopped, stopWithCommand } from "../../utils/stop-with-command";

// The detection reads files only and lives in shared/lib, where a running
// site can reach it without this module's process-ending helpers; it is
// re-exported so the command line keeps one import for its package manager.
export { detectPackageManager, lockfileOf };
export type { DetectedManager, PackageManager, YarnKind };

/** Whether the project is installed with Yarn's Plug'n'Play, which keeps no `node_modules`. */
export function usesPlugAndPlay(root: string): boolean {
  return (
    existsSync(join(root, ".pnp.cjs")) || existsSync(join(root, ".pnp.js"))
  );
}

/** Whether what `yarn --version` printed names Yarn 1. */
export function isYarnClassic(version: string): boolean {
  return version.trim().startsWith("1.");
}

/**
 * The arguments of the install run once `package.json` names the new
 * versions. A manager that refuses to change a lockfile where it sees a CI
 * environment is told it may: changing it is what was asked for. Yarn 1
 * changes its lockfile unless told not to, and refuses a flag it does not
 * know.
 */
export function installArgs(
  manager: PackageManager,
  yarn: YarnKind = {}
): string[] {
  switch (manager) {
    case "pnpm":
      return ["install", "--no-frozen-lockfile"];
    case "yarn":
      return yarn.classic === true
        ? ["install"]
        : ["install", "--no-immutable"];
    default:
      return ["install"];
  }
}

/**
 * Makes `manager` install again from the lockfile, in full, where it would
 * otherwise take the folder for up to date. pnpm records what it last linked
 * in `node_modules/.modules.yaml` and `node_modules/.pnpm/lock.yaml`; an
 * install that failed part-way has unlinked packages and left both records
 * as they were, so an install from the same lockfile finds nothing to do.
 * Without the records it links everything the lockfile names, from its
 * store.
 */
export function forgetInstallState(
  manager: PackageManager,
  root: string
): void {
  if (manager !== "pnpm") return;
  for (const record of [".modules.yaml", join(".pnpm", "lock.yaml")]) {
    rmSync(join(root, "node_modules", record), { force: true });
  }
}

/** The arguments asking `manager` what the registry holds for `name`, as JSON. */
export function viewArgs(
  manager: PackageManager,
  name: string,
  yarn: YarnKind = {}
): string[] {
  switch (manager) {
    case "yarn":
      return yarn.classic === true
        ? ["info", name, "--json"]
        : ["npm", "info", name, "--fields", "dist-tags,versions", "--json"];
    case "bun":
      return ["pm", "view", name, "--json"];
    default:
      return ["view", name, "dist-tags", "versions", "--json"];
  }
}

/**
 * The arguments asking `manager` for one release's own `package.json` as the registry publishes
 * it, as JSON: what `nextly upgrade` reads that release's peer ranges from. Each manager prints the
 * whole manifest for `name@version` this way; Yarn 1 wraps it in `{ type, data }`.
 */
export function manifestArgs(
  manager: PackageManager,
  name: string,
  version: string,
  yarn: YarnKind = {}
): string[] {
  const spec = `${name}@${version}`;
  switch (manager) {
    case "yarn":
      return yarn.classic === true
        ? ["info", spec, "--json"]
        : [
            "npm",
            "info",
            spec,
            "--fields",
            "version,peerDependencies",
            "--json",
          ];
    case "bun":
      return ["pm", "view", spec, "--json"];
    default:
      return ["view", spec, "--json"];
  }
}

export interface ManagerRun {
  /** The exit status, or null where the manager could not be started or was stopped. */
  status: number | null;
  /** What it printed on standard output, up to `STDOUT_LIMIT`. */
  stdout: string;
  /** The end of everything it printed, both streams, for a failure's report. */
  output: string;
}

/** How much of a run's output is kept for a report: its end. */
const OUTPUT_TAIL = 64 * 1024;
/** How much standard output is kept: a registry's whole answer for a package, with room. */
const STDOUT_LIMIT = 16 * 1024 * 1024;

/**
 * Runs `manager <args>` in `cwd` and waits for it to end, keeping the end of
 * what it printed. A command stopped while it runs stops it, with all it
 * started, and then ends (`exitStopped`): `onStopped` puts back what the run
 * may have changed and says what was done, and this never returns.
 */
export function runManager(
  manager: PackageManager,
  args: readonly string[],
  cwd: string,
  {
    onStopped = () => "nothing was changed.",
  }: { onStopped?: () => string } = {}
): Promise<ManagerRun> {
  return new Promise((settle, fail) => {
    // In a process group of its own where there are such, so that stopping
    // it stops the scripts and downloads it started with it.
    const group = process.platform !== "win32";
    // Through a shell on Windows, where each manager is a `.cmd` shim.
    // It is given no input: a manager or a script waiting for some reads
    // the end of it at once, rather than waiting on a run nobody can answer.
    const child = spawn(manager, args, {
      cwd,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      detached: group,
    });
    const watched = stopWithCommand(child, { name: manager, group });
    let stdout = "";
    let output = "";
    const keep = (chunk: string) => {
      output = (output + chunk).slice(-OUTPUT_TAIL);
    };
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (stdout.length < STDOUT_LIMIT) stdout += chunk;
      keep(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", keep);
    const finish = async (status: number | null): Promise<void> => {
      if (await watched.ended()) await exitStopped(onStopped);
      settle({ status, stdout, output });
    };
    child.on("error", error => {
      keep(`${manager} could not be started: ${error.message}`);
      // A child that never started has no end to wait for.
      if (child.pid === undefined) finish(null).catch(fail);
    });
    child.on("close", status => {
      finish(status).catch(fail);
    });
  });
}

/** Which Yarn `cwd` runs, asked of Yarn itself. */
export async function yarnKindIn(cwd: string): Promise<YarnKind> {
  const run = await runManager("yarn", ["--version"], cwd);
  return { classic: run.status === 0 && isYarnClassic(run.stdout) };
}
