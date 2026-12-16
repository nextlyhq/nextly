/**
 * Which package manager a project is installed with, read from what the
 * project itself says: its lockfile first, then its `packageManager` field,
 * then the same two in each folder above it (a workspace keeps one lockfile at
 * its root), and npm where nothing says.
 *
 * Reads files and nothing else, so a running site may ask it (to name the
 * project's own command in an error) without reaching the command line's
 * process-ending helpers. `nextly upgrade` builds its install runs on it.
 *
 * @module shared/lib/project-package-manager
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

/** Each lockfile and the manager that keeps it. */
const LOCKFILES: readonly (readonly [string, PackageManager])[] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
];

const MANAGERS: readonly string[] = ["npm", "pnpm", "yarn", "bun"];

export interface DetectedManager {
  manager: PackageManager;
  /** Set once Yarn has been asked which it is. */
  yarn?: YarnKind;
  /** The lockfile the install rewrites, where the project has one. */
  lockfile: string | undefined;
  /** Where the lockfile is, or would be: the folder the manager installs from. */
  root: string;
}

/** The manager `dir`'s `package.json` declares in `packageManager`, if it names one. */
function declaredManager(dir: string): PackageManager | undefined {
  try {
    const manifest = JSON.parse(
      readFileSync(join(dir, "package.json"), "utf8")
    ) as { packageManager?: unknown };
    const name =
      typeof manifest.packageManager === "string"
        ? manifest.packageManager.split("@")[0]
        : undefined;
    return name !== undefined && MANAGERS.includes(name)
      ? (name as PackageManager)
      : undefined;
  } catch {
    return undefined;
  }
}

/** What `dir` itself says of its manager: a lockfile, or a declaration. */
function managerIn(dir: string): PackageManager | undefined {
  for (const [file, manager] of LOCKFILES) {
    if (existsSync(join(dir, file))) return manager;
  }
  return declaredManager(dir);
}

/**
 * `dir` and each folder above it, up to the one holding the repository
 * (`.git`), or to the top where there is none: where a workspace's root is,
 * and no further, so a lockfile left in a home folder is never taken for
 * the project's.
 */
function upToRepository(dir: string): string[] {
  const folders: string[] = [];
  for (let at = dir; ; at = dirname(at)) {
    folders.push(at);
    if (existsSync(join(at, ".git")) || dirname(at) === at) return folders;
  }
}

/**
 * The manager of the project in `projectDir`, and the lockfile its install
 * rewrites: the nearest one that manager keeps, which in a workspace is the
 * root's whatever the project's own `package.json` declares.
 */
export function detectPackageManager(projectDir: string): DetectedManager {
  const folders = upToRepository(projectDir);
  const decided = folders.find(dir => managerIn(dir) !== undefined);
  // Compared with `undefined` rather than read for truth: `decided && …` types as
  // possibly `""`, which is no manager.
  const manager =
    (decided === undefined ? undefined : managerIn(decided)) ?? "npm";
  const holder = folders.find(dir => lockfileOf(manager, dir) !== undefined);
  return {
    manager,
    lockfile: holder === undefined ? undefined : lockfileOf(manager, holder),
    root: holder ?? decided ?? projectDir,
  };
}

/** The lockfile `manager` keeps in `root` now, whichever spelling it uses. */
export function lockfileOf(
  manager: PackageManager,
  root: string
): string | undefined {
  return LOCKFILES.filter(([, keeper]) => keeper === manager)
    .map(([file]) => join(root, file))
    .find(file => existsSync(file));
}

/** Which Yarn a project runs: Yarn 1 takes other words than the releases after it. */
export interface YarnKind {
  classic?: boolean;
}
