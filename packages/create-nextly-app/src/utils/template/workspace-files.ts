/**
 * The other files a scaffold writes around the template: the pnpm
 * workspace file, `.npmrc`, the README, and the SQLite ignores.
 */

import path from "path";

import fs from "fs-extra";

import {
  generateProjectReadme,
  type ProjectReadmeInput,
} from "../../generators/readme";
import type { PackageManager } from "../../types";
import { findEnclosingWorkspace } from "../workspace";

/** What keeps a SQLite project's local database out of git: the file, and its journal and WAL files. */
const SQLITE_IGNORES = ["*.db", "*.db-journal", "*.db-wal", "*.db-shm"];

/**
 * Adds the SQLite database's files to the project's `.gitignore`, those it
 * does not list yet. The database holds this machine's content and is made
 * at the first run or by the first `nextly plugins add`, so without these
 * lines the first commit, and every commit after it, would carry it. A
 * linked `.gitignore` is shared with whatever else links to it, so it is
 * left alone, as the env file's line is.
 */
export async function ignoreSqliteDatabase(targetDir: string): Promise<void> {
  const file = path.join(targetDir, ".gitignore");
  const stat = await fs.lstat(file).catch(() => undefined);
  if (stat?.isSymbolicLink()) return;
  const text = stat ? await fs.readFile(file, "utf-8") : "";
  const listed = new Set(text.split(/\r?\n/).map(line => line.trim()));
  const missing = SQLITE_IGNORES.filter(pattern => !listed.has(pattern));
  if (missing.length === 0) return;
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  await fs.writeFile(
    file,
    `${text}${separator}\n# SQLite: the local database, and the journal and WAL files beside it\n${missing.join("\n")}\n`,
    "utf-8"
  );
}

// ============================================================
// pnpm-workspace.yaml Generation
// ============================================================

/**
 * Native dependencies whose install/build scripts must be allow-listed so
 * pnpm 10+ actually compiles them. npm and yarn run these by default.
 *
 * Without the allowlist, `pnpm install` aborts with ERR_PNPM_IGNORED_BUILDS
 * on pnpm 11, better-sqlite3 never gets a compiled binding (sqlite apps crash
 * at boot), and sharp/esbuild/unrs-resolver silently degrade to slow paths.
 *
 * better-sqlite3 is always included: it's a direct dependency only for sqlite
 * scaffolds, but the --use-yalc dev flow installs every adapter (so a
 * postgres/mysql yalc scaffold still pulls and must build better-sqlite3), and
 * allow-listing a package that isn't installed is a harmless no-op.
 */
export const NATIVE_BUILD_DEPENDENCIES = [
  "better-sqlite3",
  "esbuild",
  "sharp",
  "unrs-resolver",
] as const;

/**
 * The native packages Nextly itself brings: the SQLite driver, the config
 * compiler and the image processor. `unrs-resolver` comes with a template's
 * ESLint setup, so adding Nextly to an app the person set up leaves its
 * approval to them.
 */
export const NEXTLY_NATIVE_BUILD_DEPENDENCIES: Exclude<
  (typeof NATIVE_BUILD_DEPENDENCIES)[number],
  "unrs-resolver"
>[] = NATIVE_BUILD_DEPENDENCIES.filter(dep => dep !== "unrs-resolver");

/**
 * Generate the `pnpm-workspace.yaml` for a scaffolded project.
 *
 * pnpm 10+ blocks dependency build scripts by default and the allowlist's
 * home changed across versions:
 *   - pnpm 11+ reads `allowBuilds` (a map of package -> boolean) and no longer
 *     reads the `pnpm` field from package.json at all.
 *   - pnpm 10.6+ reads `onlyBuiltDependencies` (an array; deprecated in 11).
 *
 * Both keys are emitted so native deps compile on any pnpm 10.6+/11. pnpm 9
 * runs build scripts by default. npm, Yarn and Bun never read the file; it is
 * written for every project outside another workspace, so one installed with
 * another manager and later run with pnpm still builds them (see
 * writePnpmWorkspaceFile).
 *
 * `packages` is emitted for pnpm 9 specifically. Before pnpm repurposed this
 * file as the general settings home, its mere presence declared a workspace
 * and a missing `packages` key was fatal:
 *
 *   ERR_PNPM_INVALID_WORKSPACE_CONFIGURATION  packages field missing or empty
 *
 * so a scaffold shipping the allowlist alone could not be installed at all on
 * those versions.
 *
 * Measured, installing the file exactly as generated: 8.15.9, 9.0.0, 9.0.6,
 * 9.1.0, 9.2.0 and 9.3.0 all refuse it; 9.4.0, 9.7.0, 9.15.9, 10.5.2, 10.6.1,
 * 10.18.3 and 11.0.0 all accept it with or without the key. So the affected
 * range is pnpm 8 through 9.3 — which includes the 9.0.0 this repository pins,
 * and therefore the pnpm a contributor following the setup instructions has.
 *
 * The empty list is the honest value — a scaffolded app has no workspace
 * members — and it leaves `pnpm add` behaving normally, which declaring the
 * project's own root as a member would also have done but with a claim about
 * the layout that is not true.
 */
export function generatePnpmWorkspaceYaml(): string {
  const allowBuilds = NATIVE_BUILD_DEPENDENCIES.map(
    dep => `  ${dep}: true`
  ).join("\n");
  const onlyBuilt = NATIVE_BUILD_DEPENDENCIES.map(dep => `  - ${dep}`).join(
    "\n"
  );

  return (
    "# Allow native dependencies to run their build scripts. pnpm 10+ blocks\n" +
    "# dependency build scripts by default; without this better-sqlite3 has no\n" +
    "# compiled binding (sqlite apps crash at boot) and sharp/esbuild degrade.\n" +
    "#\n" +
    "# pnpm 11+ reads `allowBuilds`; pnpm 10.6+ reads `onlyBuiltDependencies`.\n" +
    "# npm and yarn ignore this file; pnpm 9 needs neither key, because it runs\n" +
    "# build scripts by default.\n" +
    "#\n" +
    "# It does still READ the file, which is what the empty `packages` list is\n" +
    "# for: through pnpm 9.3 the presence of this file declares a workspace, and\n" +
    "# a missing `packages` key fails the install outright. This app has no\n" +
    "# workspace members.\n" +
    "packages: []\n" +
    `allowBuilds:\n${allowBuilds}\n` +
    `onlyBuiltDependencies:\n${onlyBuilt}\n`
  );
}

/**
 * Write the project's `pnpm-workspace.yaml`, whatever manager installs it,
 * but never inside another workspace, where a file of its own would make the
 * project a second, separate workspace (the installer says how to join that
 * one). npm, Yarn and Bun never read the file; it is there for the day the
 * project is run with pnpm, which reinstalls and, without this allowlist,
 * refuses better-sqlite3's build and leaves the site with no SQLite binding.
 * Says whether it was written, since the `.npmrc` only undoes a side effect
 * of this file and is not wanted without it. `packageManager` is the one the
 * project is installed with, which decides what counts as a workspace above
 * it where nothing there names a manager.
 */
export async function writePnpmWorkspaceFile(
  targetDir: string,
  packageManager?: PackageManager
): Promise<boolean> {
  if (await findEnclosingWorkspace(targetDir, packageManager)) return false;
  await fs.writeFile(
    path.join(targetDir, "pnpm-workspace.yaml"),
    generatePnpmWorkspaceYaml(),
    "utf-8"
  );
  return true;
}

/**
 * Write a new app project's own README (see {@link generateProjectReadme}),
 * unless the folder already has one: a scaffold over an existing folder keeps
 * the person's file. Created with `wx`, so the check and the write are one
 * step and nothing is replaced.
 */
export async function writeProjectReadme(
  targetDir: string,
  input: ProjectReadmeInput
): Promise<void> {
  await fs
    .writeFile(
      path.join(targetDir, "README.md"),
      generateProjectReadme(input),
      { encoding: "utf-8", flag: "wx" }
    )
    .catch((error: unknown) => {
      if ((error as { code?: string }).code !== "EEXIST") throw error;
    });
}

/**
 * Generate the `.npmrc` for a scaffolded project, or `null` when it needs none.
 *
 * Written only for pnpm scaffolds, and only to undo a side effect of shipping
 * `pnpm-workspace.yaml`: through pnpm 9.3 the presence of that file makes the
 * project a workspace ROOT, so an ordinary
 *
 *     pnpm add zod
 *
 * is refused with `ERR_PNPM_ADDING_TO_ROOT` and a suggestion to pass `-w`. The
 * check exists to stop a dependency landing in a monorepo's root instead of the
 * package that wanted it; a scaffolded app has no other package, so there is
 * nothing for it to protect and it only obstructs.
 *
 * Measured: 9.0.0 refuses `pnpm add` without this and accepts it with; 10.18.3
 * and 11.0.0 accept it either way. Two alternatives were measured and rejected —
 * declaring the root as a member (`packages: ["."]`) is refused identically, and
 * the same setting written into `pnpm-workspace.yaml` is not read by pnpm 9 at
 * all, since that file only became the settings home in 10.6.
 *
 * NOT written for npm, yarn or bun, which is the whole reason this is a separate
 * function rather than an unconditional file: npm reads `.npmrc` too and prints
 *
 *     npm warn Unknown project config "ignore-workspace-root-check".
 *     This will stop working in the next major version of npm.
 *
 * on every command. A permanent warning for the majority is a poor trade for a
 * setting they cannot use.
 *
 * The residual gap, stated rather than left to be discovered: a project
 * scaffolded with npm and later opened with pnpm 9.3 or older still meets
 * `ERR_PNPM_ADDING_TO_ROOT`. That error names its own remedy, and the affected
 * pnpm range is closed and shrinking.
 */
export function generateNpmrc(packageManager: PackageManager): string | null {
  if (packageManager !== "pnpm") return null;

  return (
    "# This project is a single package, not a monorepo. pnpm 9 treats the\n" +
    "# pnpm-workspace.yaml shipped for its build allowlist as declaring a\n" +
    "# workspace root, which makes `pnpm add <pkg>` demand a -w flag. There is no\n" +
    "# other package here for that check to protect.\n" +
    `${NPMRC_WORKSPACE_ROOT_KEY}=true\n`
  );
}

/** The setting {@link generateNpmrc} exists to add, named once so the writer can look for it. */
const NPMRC_WORKSPACE_ROOT_KEY = "ignore-workspace-root-check";

/**
 * Give a scaffolded project the `.npmrc` its package manager needs, WITHOUT destroying one that
 * is already there.
 *
 * Appends rather than writes. A scaffold does not always land on an empty directory — the CLI
 * can overlay an existing project, and a `--local-template` can carry its own `.npmrc` — and that
 * file is where private registries, auth tokens, proxies and `node-linker` live. Replacing it
 * would break the install that runs moments later, and would do it by pointing at the wrong
 * registry rather than by failing loudly.
 *
 * An existing declaration of the key WINS, whatever its value. Someone who has written
 * `ignore-workspace-root-check=false` on purpose means it, and a scaffold is not the right place
 * to overrule them.
 *
 * One helper for both scaffold types, because two copies of "write this file" drift: a correction
 * to the app path that misses the plugin path is invisible until someone scaffolds a plugin.
 */
export async function writeScaffoldNpmrc(
  targetDir: string,
  packageManager: PackageManager
): Promise<void> {
  const addition = generateNpmrc(packageManager);
  if (!addition) return;

  const npmrcPath = path.join(targetDir, ".npmrc");

  // A SYMLINK here is left completely alone. Reading and writing it back would follow the link
  // and append to whatever it points at — commonly a shared or home-directory config — so a
  // scaffold would silently edit settings belonging to every other project on the machine.
  // `lstat` reports the link itself rather than its target, which is the only way to see this:
  // `pathExists` and `readFile` both resolve it and report the referent as though it were here.
  //
  // Skipping means a pnpm 9 user with a linked `.npmrc` still meets ERR_PNPM_ADDING_TO_ROOT on
  // their first `pnpm add`. That error names its own remedy; silently rewriting a file outside
  // the project does not, and is not the scaffolder's to make.
  const link = await fs.lstat(npmrcPath).catch(() => null);
  if (link?.isSymbolicLink()) return;

  // A HARD link is the same hazard wearing a disguise `lstat` cannot see through: it reports a
  // regular file, because that is exactly what a hard link is. The shared config and the path
  // here are one inode, so appending would edit every project pointing at it.
  //
  // `nlink` is what separates them — an ordinary file has one directory entry. Checked after the
  // symlink test rather than instead of it: the two are different relationships and a file can
  // only be one of them, so neither check subsumes the other.
  if (link && link.nlink > 1) return;

  const existing = link ? await fs.readFile(npmrcPath, "utf-8") : "";

  // Matched at the start of a line so a value mentioning the key, or a commented-out example,
  // is not read as a declaration.
  const alreadyDeclared = new RegExp(
    `^\\s*${NPMRC_WORKSPACE_ROOT_KEY}\\s*=`,
    "m"
  ).test(existing);
  if (alreadyDeclared) return;

  const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
  await fs.writeFile(npmrcPath, existing + separator + addition, "utf-8");
}
