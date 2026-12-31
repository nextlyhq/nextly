/**
 * The install `nextly plugins add` makes, and what it checks of the packages
 * before it makes it: a plugin that declares its own install script is
 * refused, and each dependency whose build script the install would run is
 * named in the plan.
 *
 * The package manager is given no input and writes to standard error: a
 * script that asks something reads the end of its input at once instead of
 * waiting for an answer nobody can give, and standard output stays the
 * command's own, which under `--json` is one document.
 *
 * @module cli/commands/plugins-add/run-install
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PackageManager } from "../upgrade-packages/package-manager";
import { isNextlyPackage } from "../upgrade-packages/project-packages";
import { stopWithCommand } from "../../utils/stop-with-command";

import type { PackageManifest } from "./installed-package";

/** Build the install argv for the given package manager and packages (pure — unit-tested). */
export function buildInstallArgs(
  pm: PackageManager,
  pkg: string | readonly string[],
  dev: boolean,
  exact = false
): string[] {
  const devFlag = dev ? ["-D"] : [];
  const exactFlag = exact ? [EXACT_FLAG[pm]] : [];
  const specs = typeof pkg === "string" ? [pkg] : [...pkg];
  return [pm === "npm" ? "install" : "add", ...devFlag, ...exactFlag, ...specs];
}

/**
 * Each package manager's flag for recording a dependency at exactly the
 * version installed. Without it every one of them records `name@1.2.3` as
 * `^1.2.3`, and a caret over a prerelease (`^0.0.2-alpha.91`) is met by the
 * stable `0.0.2` too, which a later fresh resolution then installs instead.
 */
const EXACT_FLAG: Readonly<Record<PackageManager, string>> = {
  npm: "--save-exact",
  pnpm: "--save-exact",
  yarn: "--exact",
  bun: "--exact",
};

/** A package to install: its name, and the spec handed to the package manager. */
export interface PackageToInstall {
  name: string;
  spec: string;
  /**
   * Whether the plan shows this package at an exact version read from the
   * registry, so it is recorded at that version and not the range the
   * package manager writes by default.
   */
  exact?: boolean;
}

/** One run of the package manager: the specs it installs and its arguments. */
export interface PlannedInstallRun {
  specs: string[];
  args: string[];
}

/**
 * The runs that install `packages` with `pm`. A package is recorded at
 * exactly the version installed where the plan shows it so: Nextly's own
 * packages, which version in lockstep as the scaffold and `nextly upgrade`
 * declare them, and any package read from the registry at an exact version,
 * so a later install without the lockfile can't move to a version the fit and
 * access checks never saw. A range read without the registry is recorded as
 * the package manager records it by default. The exact flag applies to a
 * whole run, so a mix takes two runs: the others first, as they may be peers
 * the exact ones need, then the exact ones. `exact` records every package at
 * exactly its version, as an update records the one its plan approved.
 */
export function installRuns(
  pm: PackageManager,
  packages: readonly PackageToInstall[],
  dev = false,
  exact = false
): PlannedInstallRun[] {
  const recordedExactly = (each: PackageToInstall) =>
    exact || each.exact === true || isNextlyPackage(each.name);
  const groups = [
    { exact: false, specs: packages.filter(p => !recordedExactly(p)) },
    { exact: true, specs: packages.filter(recordedExactly) },
  ];
  return groups
    .filter(group => group.specs.length > 0)
    .map(group => {
      const specs = group.specs.map(each => each.spec);
      return { specs, args: buildInstallArgs(pm, specs, dev, group.exact) };
    });
}

/** How an install ended: the package manager's exit code, and whether the run was stopped. */
export interface InstallRun {
  /** The exit code, 1 where it ended without one or could not be started. */
  code: number;
  /** Whether the command was asked to stop while it ran. */
  stopped: boolean;
}

/**
 * Runs `pm <args>` in `cwd`, with no input and its output on standard error,
 * and answers how it ended. A command stopped while it runs passes the signal
 * on and waits for its end; the caller puts back what it changed.
 */
export function runInstall(
  pm: string,
  args: readonly string[],
  cwd: string
): Promise<InstallRun> {
  return new Promise((resolve, reject) => {
    // In a process group of its own where there are such, so that stopping
    // it stops the build scripts it started too, before anything is put back.
    const group = process.platform !== "win32";
    const child = spawn(pm, args, {
      cwd,
      // No input, and both of its outputs on this process's standard error.
      stdio: ["ignore", 2, 2],
      // Windows resolves package-manager shims via the shell.
      shell: process.platform === "win32",
      detached: group,
    });
    const watched = stopWithCommand(child, { name: pm, group });
    const finish = async (code: number): Promise<void> => {
      resolve({ code, stopped: await watched.ended() });
    };
    child.on("error", () => {
      finish(1).catch(reject);
    });
    child.on("close", code => {
      finish(code ?? 1).catch(reject);
    });
  });
}

/** The scripts a package manager runs when it installs a package. */
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"] as const;

/**
 * The scripts it also runs for a package installed from a folder (or a git
 * address): npm runs `prepare` for a folder it links, and the hooks around it.
 */
const FOLDER_INSTALL_SCRIPTS = [
  "preprepare",
  "prepare",
  "postprepare",
] as const;

/**
 * The install scripts `manifest` declares, by name: each of `preinstall`,
 * `install` and `postinstall` it has, `install` where the registry says it
 * has one it builds by itself (a `binding.gyp` makes one), and, for a
 * package installed from a folder, `prepare` and its hooks.
 */
export function installScriptsOf(
  manifest: PackageManifest,
  { fromFolder = false }: { fromFolder?: boolean } = {}
): string[] {
  const scripts =
    typeof manifest.scripts === "object" && manifest.scripts !== null
      ? (manifest.scripts as Record<string, unknown>)
      : {};
  const run: readonly string[] = fromFolder
    ? [...INSTALL_SCRIPTS, ...FOLDER_INSTALL_SCRIPTS]
    : INSTALL_SCRIPTS;
  const named = run.filter(
    name => typeof scripts[name] === "string" && scripts[name] !== ""
  );
  const builds =
    manifest.hasInstallScript === true || manifest.gypfile === true;
  if (builds && !named.includes("install")) named.push("install");
  return named;
}

/** One dependency of the plugin that has a build script, and whether this install runs it. */
export interface DependencyBuildScript {
  name: string;
  version: string;
  scripts: string[];
  /** Whether the project's package manager runs it on this install. */
  runs: boolean;
}

/** The names `onlyBuiltDependencies` lists in the `pnpm` block of `root`'s package.json. */
function pnpmManifestAllowList(root: string): string[] {
  try {
    const manifest = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8")
    ) as { pnpm?: { onlyBuiltDependencies?: unknown } };
    const listed = manifest.pnpm?.onlyBuiltDependencies;
    return Array.isArray(listed)
      ? listed.filter((name): name is string => typeof name === "string")
      : [];
  } catch {
    // No package.json, or one that does not parse: it allows nothing.
    return [];
  }
}

/** The lines of the top-level `key:` block in a YAML text, up to the next top-level key. */
function yamlBlock(text: string, key: string): string[] {
  const lines = text.split("\n");
  const start = lines.findIndex(line => line.trimEnd() === `${key}:`);
  if (start === -1) return [];
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && !/^\s/.test(line)) break;
    block.push(line);
  }
  return block;
}

/** A name as YAML writes it, quoted or not. */
const unquoted = (name: string): string => name.replace(/^['"]|['"]$/g, "");

/**
 * pnpm's verdicts in `root`'s pnpm-workspace.yaml: `allowBuilds` (pnpm 11),
 * a map of each package to whether it may build, and the older
 * `onlyBuiltDependencies` list, read as pnpm writes them.
 */
function pnpmWorkspaceVerdicts(root: string): Map<string, boolean> {
  const verdicts = new Map<string, boolean>();
  let text: string;
  try {
    text = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  } catch {
    return verdicts;
  }
  for (const line of yamlBlock(text, "onlyBuiltDependencies")) {
    const listed = /^\s+-\s+(\S+)/.exec(line);
    if (listed) verdicts.set(unquoted(listed[1]), true);
  }
  for (const line of yamlBlock(text, "allowBuilds")) {
    const entry = /^\s+(\S+):\s*(true|false)\b/.exec(line);
    if (entry) verdicts.set(unquoted(entry[1]), entry[2] === "true");
  }
  return verdicts;
}

/** Whether pnpm lets `name` build in `root`: its package.json's list, then the workspace's verdicts. */
function pnpmAllows(root: string, name: string): boolean {
  return (
    pnpmWorkspaceVerdicts(root).get(name) ??
    pnpmManifestAllowList(root).includes(name)
  );
}

/** The packages Bun lets run their scripts (`trustedDependencies` in `package.json`). */
function bunTrusted(root: string): Set<string> {
  try {
    const manifest = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8")
    ) as { trustedDependencies?: unknown };
    return new Set(
      Array.isArray(manifest.trustedDependencies)
        ? manifest.trustedDependencies.filter(
            (name): name is string => typeof name === "string"
          )
        : []
    );
  } catch {
    return new Set();
  }
}

/**
 * Whether `pm`, installing in `root`, runs the build script of `name`: pnpm
 * (10 and later) and Bun only for a package their allow-list names, npm and
 * Yarn for every package unless scripts are turned off for the whole project.
 */
export function managerRunsBuildScript(
  pm: PackageManager,
  root: string,
  name: string
): boolean {
  switch (pm) {
    case "pnpm":
      return pnpmAllows(root, name);
    case "bun":
      return bunTrusted(root).has(name);
    case "npm":
    case "yarn":
      return true;
  }
}

/** A dependency with a build script as the plan words it. */
export function dependencyBuildScriptNote(
  pm: PackageManager,
  each: DependencyBuildScript
): string {
  const what = `${each.name}@${each.version}, a dependency, has a build script (${each.scripts.join(", ")})`;
  if (each.runs) return `${what}, which ${pm} runs when it installs it.`;
  return pm === "pnpm"
    ? `${what}, which pnpm leaves unrun: its allowBuilds (or onlyBuiltDependencies) does not allow it.`
    : `${what}, which bun leaves unrun: its trustedDependencies list does not name it.`;
}
