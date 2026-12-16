import path from "path";

import fs from "fs-extra";
import picomatch from "picomatch";
import { parse } from "yaml";

import type { PackageManager } from "../types";

/**
 * Lockfiles, and the manager each one belongs to. Bun writes the text
 * `bun.lock` by default since 1.2; `bun.lockb` is the older binary form.
 */
const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
];

/** The manager whose lockfile is in `dir`, if one is. */
export async function lockfileManager(
  dir: string
): Promise<PackageManager | undefined> {
  return (await lockfileManagers(dir))[0];
}

/**
 * Every manager a lockfile in `dir` names, in the order above: more than one
 * when a stale lockfile was left beside the one in use.
 */
export async function lockfileManagers(dir: string): Promise<PackageManager[]> {
  const found: PackageManager[] = [];
  for (const [lockfile, manager] of LOCKFILES) {
    if (
      !found.includes(manager) &&
      (await fs.pathExists(path.join(dir, lockfile)))
    ) {
      found.push(manager);
    }
  }
  return found;
}

export interface WorkspaceRoot {
  dir: string;
  /** From the root's lockfile, or pnpm for a pnpm workspace not installed yet. */
  manager: PackageManager | undefined;
}

/**
 * The workspace `appDir` is a member of: the nearest directory above it whose
 * `pnpm-workspace.yaml` `packages`, or `package.json` `workspaces`, lists it.
 *
 * Membership is what makes a directory the app's workspace root. A lockfile
 * or workspace file above an app that no workspace lists says nothing about
 * the app: it may sit inside an unrelated project, and taking that project's
 * manager installs it with the wrong one. A `pnpm-workspace.yaml` with no
 * `packages` (the build allowlist a scaffold writes, say) lists nothing.
 *
 * The walk stops at the repository's root (the directory holding `.git`), so
 * a workspace somewhere above the repository is never taken for the app's.
 */
export async function findWorkspaceRoot(
  appDir: string
): Promise<WorkspaceRoot | undefined> {
  const app = path.resolve(appDir);
  let dir = app;
  while (!(await fs.pathExists(path.join(dir, ".git")))) {
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
    const relative = path.relative(dir, app).split(path.sep).join("/");
    const listed = await workspaceListing(dir);
    if (listed && listsMember(listed.globs, relative)) {
      return {
        dir,
        manager:
          (await lockfileManager(dir)) ?? (listed.pnpm ? "pnpm" : undefined),
      };
    }
  }
  return undefined;
}

/** The member globs `dir` declares, and whether pnpm's file declares them. */
async function workspaceListing(
  dir: string
): Promise<{ globs: string[]; pnpm: boolean } | undefined> {
  const pnpmFile = path.join(dir, "pnpm-workspace.yaml");
  if (await fs.pathExists(pnpmFile)) {
    const globs = stringsAt(
      readYaml(await fs.readFile(pnpmFile, "utf-8")),
      "packages"
    );
    if (globs) return { globs, pnpm: true };
  }
  const pkgFile = path.join(dir, "package.json");
  if (await fs.pathExists(pkgFile)) {
    const pkg: unknown = await fs.readJson(pkgFile).catch(() => undefined);
    const workspaces = isObject(pkg) ? pkg.workspaces : undefined;
    // npm, Bun and Yarn take an array; Yarn 1 also takes `{ packages: [...] }`.
    const globs = Array.isArray(workspaces)
      ? strings(workspaces)
      : stringsAt(workspaces, "packages");
    if (globs) return { globs, pnpm: false };
  }
  return undefined;
}

function readYaml(text: string): unknown {
  try {
    return parse(text);
  } catch {
    // A file pnpm itself could not read declares nothing this can rely on.
    return undefined;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const strings = (value: unknown[]): string[] =>
  value.filter((item): item is string => typeof item === "string");

function stringsAt(value: unknown, key: string): string[] | undefined {
  const list = isObject(value) ? value[key] : undefined;
  return Array.isArray(list) ? strings(list) : undefined;
}

/**
 * Whether the member globs include `relative`: one positive glob matches it
 * and no `!` glob does, as pnpm reads them whatever their order.
 *
 * Matched with picomatch, the matcher under the globbing pnpm and Yarn use,
 * so braces, character classes and extglobs list an app as the package
 * manager reads them; a hand-written subset took those for literals.
 */
function listsMember(globs: readonly string[], relative: string): boolean {
  const matches = (glob: string) =>
    picomatch(glob.replace(/^\.\//, "").replace(/\/+$/, ""))(relative);
  return (
    globs.some(glob => !glob.startsWith("!") && matches(glob)) &&
    !globs.some(glob => glob.startsWith("!") && matches(glob.slice(1)))
  );
}

/** A workspace that a folder sits inside, and the file that declares it. */
export interface EnclosingWorkspace {
  dir: string;
  file: "pnpm-workspace.yaml" | "package.json";
}

/**
 * The nearest workspace above `targetDir`, listed or not: a
 * `pnpm-workspace.yaml` in any parent folder, or a `package.json` there with
 * `workspaces`. Every parent up to the file system's root is read, as pnpm
 * itself looks for its workspace file, so a workspace above a repository
 * counts too.
 *
 * A new project inside one belongs in it: a workspace file of its own there
 * would make it a second, separate workspace, so the scaffold writes none and
 * says how to join this one instead.
 */
export async function findEnclosingWorkspace(
  targetDir: string
): Promise<EnclosingWorkspace | undefined> {
  let dir = path.resolve(targetDir);
  for (;;) {
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
    if (await fs.pathExists(path.join(dir, "pnpm-workspace.yaml"))) {
      return { dir, file: "pnpm-workspace.yaml" };
    }
    const pkgFile = path.join(dir, "package.json");
    if (await fs.pathExists(pkgFile)) {
      const pkg: unknown = await fs.readJson(pkgFile).catch(() => undefined);
      // Any `workspaces` value declares one; whether it lists this folder
      // is what the person decides next.
      if (isObject(pkg) && pkg.workspaces !== undefined) {
        return { dir, file: "package.json" };
      }
    }
  }
}

/**
 * What to do to make `targetDir` part of `workspace`: add the folder to the
 * workspace's list and install from its root, and for pnpm, allow the native
 * builds the project's own workspace file would have allowed.
 */
export function workspaceJoinMessage(
  targetDir: string,
  workspace: EnclosingWorkspace,
  nativeBuilds: readonly string[]
): string {
  const declared = path.join(workspace.dir, workspace.file);
  const folder = path
    .relative(workspace.dir, path.resolve(targetDir))
    .split(path.sep)
    .join("/");
  if (workspace.file === "pnpm-workspace.yaml") {
    return (
      `This folder is inside the pnpm workspace declared in ${declared}, so no pnpm-workspace.yaml was written for it. ` +
      `To make it part of that workspace, add "${folder}" to \`packages\` there, ` +
      `allow the native builds there under \`allowBuilds\` (${nativeBuilds.join(", ")}), ` +
      `and run pnpm install from ${workspace.dir}.`
    );
  }
  return (
    `This folder is inside the workspace declared in ${declared}, so no pnpm-workspace.yaml was written for it. ` +
    `To make it part of that workspace, add "${folder}" to \`workspaces\` there, ` +
    `and run the install from ${workspace.dir}.`
  );
}
