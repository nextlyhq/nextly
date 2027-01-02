/**
 * Reading the plugin's package before anything is installed: what the name
 * names (a short name, a package or a folder), its package.json from the
 * folder, the installed copy or the registry, and the site it is checked
 * against.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { PluginCatalogueEntry } from "../../../plugins/catalogue/catalogue";
import { resolvePluginName } from "../../../plugins/catalogue/resolve";
import type { PluginSiteFacts } from "../../../plugins/declaration/fits-site";
import {
  pluginFolderUnreadable,
  pluginNameUnreadable,
  pluginNotOnRegistry,
  pluginPackageNotInstalled,
  pluginRegistryNotHttps,
  pluginRegistryUnreachable,
  pluginShortNameUnknown,
} from "../../errors/areas/plugins";
import { clearConfigCache } from "../../utils/config-loader";
import { environmentReadElsewhere } from "../plugins-add/environment-elsewhere";
import {
  findInstalledPackage,
  type PackageManifest,
} from "../plugins-add/installed-package";
import type { PluginAddPlan } from "../plugins-add/plan";
import {
  isVersion,
  versionToInstall,
  type PluginRegistry,
  type RegistryPackage,
} from "../plugins-add/registry-read";
import { detectPackageManager } from "../upgrade-packages/package-manager";
import { isNextlyPackage } from "../upgrade-packages/project-packages";

import type { ResolvedAddOptions } from "./options";

// ── Reading the package before anything is installed ────────────────────────

/** Where a name says the package is, before it is read. */
type AddTarget =
  /** A package on the registry, from the catalogue or by its full name. */
  | {
      kind: "package";
      name: string;
      wanted?: string;
      entry?: PluginCatalogueEntry;
    }
  /** A folder on this machine, read where it is. */
  | { kind: "folder"; location: string; dir: string };

/** A location that is a folder holding a package.json, as a path from `cwd`. */
function folderOf(cwd: string, location: string): string | undefined {
  const path = location.startsWith("file:")
    ? location.slice("file:".length)
    : location;
  const dir = resolve(cwd, path);
  try {
    return statSync(join(dir, "package.json")).isFile() ? dir : undefined;
  } catch {
    return undefined;
  }
}

/** `cwd` and each folder above it, nearest first. */
function foldersUp(cwd: string): string[] {
  const folders = [resolve(cwd)];
  for (let at = folders[0]; dirname(at) !== at; at = dirname(at)) {
    folders.push(dirname(at));
  }
  return folders;
}

/** The text of `file` in `folder`, empty where there is none to read. */
function textIn(folder: string, file: string): string {
  try {
    return readFileSync(join(folder, file), "utf8");
  } catch {
    return "";
  }
}

/**
 * Whether the package manager of the project at `cwd` reads a path in a spec
 * from another folder: Yarn 1 does in a member of a workspace, from the root
 * whose package.json names the `workspaces`. The Yarn after it reads it from
 * the project, and is known by its settings file or its lockfile's metadata.
 */
function readsPathsElsewhere(cwd: string): boolean {
  if (detectPackageManager(cwd).manager !== "yarn") return false;
  const [, ...above] = foldersUp(cwd);
  const later = foldersUp(cwd).some(
    folder =>
      existsSync(join(folder, ".yarnrc.yml")) ||
      /^__metadata:/m.test(textIn(folder, "yarn.lock"))
  );
  return (
    !later &&
    above.some(folder =>
      /"workspaces"\s*:/.test(textIn(folder, "package.json"))
    )
  );
}

/**
 * Whether `from`, a path from the project at `cwd`, leads its package manager
 * to the folder `dir`. The manager starts in the folder `cwd` is, whatever link
 * leads there.
 */
function leadsTo(dir: string, cwd: string, from: string): boolean {
  return (
    !isAbsolute(from) &&
    !readsPathsElsewhere(cwd) &&
    isSameFolder(resolve(realpathSync(cwd), from), dir)
  );
}

// What package managers read in a path in another way. A backslash parts a path on Windows;
// anywhere else it is a character of a name.
const READ_OTHERWISE =
  sep === "/" ? /[#?%\\]|\s(?:\/|$)/ : /[#?%]|\s(?:[\\/]|$)/;

/** `from`, a path from the project, spelled so that it is always read as a path: `./plugins/seo`, `../`. */
function asPath(from: string): string {
  if (from === "..") return "../";
  return from.startsWith("../") ? from : `./${from}`;
}

/**
 * How the package manager is told to install the folder `dir`, the one read
 * and shown: by its path from the project, which package.json then records
 * and which holds on another machine, wherever that path leads the manager to
 * this folder; else by its whole path. It says what was read rather than what
 * was typed, and always as a path. A path holding what package managers read
 * in another way is refused.
 */
function folderSpec(cwd: string, location: string, dir: string): string {
  const from = relative(resolve(cwd), dir).split(sep).join("/");
  const spec = leadsTo(dir, cwd, from) ? asPath(from) : dir;
  if (/^~(?:\/|$)/.test(from) || READ_OTHERWISE.test(spec)) {
    throw pluginFolderUnreadable(dir);
  }
  return location.startsWith("file:") ? `file:${spec}` : spec;
}

/** Whether both paths are one folder on disk, however each leads there. */
function isSameFolder(one: string, other: string): boolean {
  try {
    return realpathSync(one) === realpathSync(other);
  } catch {
    return false;
  }
}

/**
 * Reads the name given: a short name only through the catalogue, a package by
 * its full name, a folder where it is. A short name the catalogue does not
 * hold, an unreadable name, and a git or web address (which can be read only
 * once installed) are refused here, before the registry is asked anything.
 */
export function targetOf(given: string, cwd: string): AddTarget {
  const resolved = resolvePluginName(given);
  switch (resolved.kind) {
    case "unknown-short-name":
      throw pluginShortNameUnknown(
        resolved.name,
        resolved.nearest,
        resolved.version
      );
    case "unreadable":
      throw pluginNameUnreadable(resolved.given);
    case "catalogue":
      return {
        kind: "package",
        name: resolved.entry.package,
        wanted: resolved.version,
        entry: resolved.entry,
      };
    case "package":
      return { kind: "package", name: resolved.name, wanted: resolved.version };
    case "location": {
      const dir = folderOf(cwd, resolved.location);
      // A git or web address is read once installed: install it, then add it
      // by the name in its package.json with --skip-install.
      if (dir === undefined) throw pluginPackageNotInstalled(given);
      return { kind: "folder", location: resolved.location, dir };
    }
  }
}

/** The package as read, before anything is installed, and where from. */
export interface ReadPackage {
  name: string;
  version: string | undefined;
  manifest: PackageManifest;
  readFrom: PluginAddPlan["plugin"]["readFrom"];
  /** The registry's record of it, when it was read there. */
  found?: RegistryPackage;
  /** What to give the package manager, or nothing with `--skip-install`. */
  install?: string;
  notes: string[];
}

/** The version of nextly the site has installed, which Nextly's own packages are added at. */
async function siteNextlyVersion(cwd: string): Promise<string | undefined> {
  const core = await findInstalledPackage(cwd, "nextly");
  const version = core?.manifest.version;
  return typeof version === "string" && isVersion(version)
    ? version
    : undefined;
}

/**
 * A catalogue plugin's declaration as the release ships it, for when the
 * registry can't be reached: the check still runs, on what this release knows.
 */
function fromCatalogue(
  entry: PluginCatalogueEntry,
  version: string | undefined,
  reason: string
): ReadPackage | undefined {
  if (entry.declaration.kind !== "declared") return undefined;
  return {
    name: entry.package,
    version,
    manifest: {
      name: entry.package,
      ...(version === undefined ? {} : { version }),
      keywords: ["nextly-plugin"],
      nextly: entry.declaration.declaration,
    },
    readFrom: "catalogue",
    install:
      version === undefined ? entry.package : `${entry.package}@${version}`,
    notes: [
      `The package registry could not be reached (${reason}), so the declaration this release of Nextly ships for ${entry.package} was checked.`,
    ],
  };
}

/** A version as a package.json gives it, or undefined where it gives none. */
const versionIn = (manifest: PackageManifest): string | undefined =>
  typeof manifest.version === "string" ? manifest.version : undefined;

/** A folder's package, read where it is; installed from the folder unless told to skip. */
async function readFolder(
  target: Extract<AddTarget, { kind: "folder" }>,
  cwd: string,
  options: ResolvedAddOptions
): Promise<ReadPackage> {
  const manifest = JSON.parse(
    await readFile(join(target.dir, "package.json"), "utf8")
  ) as PackageManifest;
  const name = typeof manifest.name === "string" ? manifest.name : "";
  if (name === "") throw pluginPackageNotInstalled(target.location);
  // npm builds a folder holding a `binding.gyp` with node-gyp as its install
  // script, whatever its package.json says; the registry records that as
  // `gypfile`, which a folder's own package.json need not have.
  const builds = existsSync(join(target.dir, "binding.gyp"));
  return {
    name,
    version: versionIn(manifest),
    manifest: builds ? { ...manifest, gypfile: true } : manifest,
    readFrom: "folder",
    ...(options.skipInstall
      ? {}
      : { install: folderSpec(cwd, target.location, target.dir) }),
    notes: [],
  };
}

/** The package as `node_modules` has it, for `--skip-install`: no registry is asked. */
async function readInstalled(name: string, cwd: string): Promise<ReadPackage> {
  const found = await findInstalledPackage(cwd, name);
  if (found === undefined) throw pluginPackageNotInstalled(name);
  return {
    name,
    version: versionIn(found.manifest),
    manifest: found.manifest,
    readFrom: "installed",
    notes: [],
  };
}

/**
 * The version that would be installed, read from the registry. A catalogue
 * plugin the registry can't be asked about is read from the catalogue; any
 * other package is refused.
 */
async function readFromRegistry(
  target: Extract<AddTarget, { kind: "package" }>,
  cwd: string,
  registry: PluginRegistry
): Promise<ReadPackage> {
  const { name } = target;
  // Nextly's own packages go in at the version of the nextly the site has:
  // they are released together, and a package manager left to choose can
  // pick another release.
  const pinned =
    target.wanted === undefined && isNextlyPackage(name)
      ? await siteNextlyVersion(cwd)
      : undefined;
  const answer = await registry.read(name);
  if (answer.kind === "missing") throw pluginNotOnRegistry(name);
  // Refused for a catalogue plugin too: the package manager would install it
  // from this same registry, with the same credentials.
  if (answer.kind === "not-https") {
    throw pluginRegistryNotHttps(name, registry.addressOf(name));
  }
  if (answer.kind === "unreachable") {
    const fallback =
      target.entry &&
      fromCatalogue(target.entry, target.wanted ?? pinned, answer.reason);
    if (fallback) return fallback;
    throw pluginRegistryUnreachable(
      name,
      registry.addressOf(name),
      answer.reason
    );
  }
  const version = versionToInstall(answer.found, target.wanted, pinned);
  const manifest = version && answer.found.versions[version];
  if (!version || !manifest) {
    throw pluginNotOnRegistry(name, target.wanted ?? pinned);
  }
  return {
    name,
    version,
    manifest,
    readFrom: target.entry === undefined ? "registry" : "catalogue",
    found: answer.found,
    install: `${name}@${version}`,
    notes: [],
  };
}

/** The package `target` names, read from the registry, the folder or `node_modules`. */
function readTarget(
  target: AddTarget,
  cwd: string,
  options: ResolvedAddOptions,
  registry: PluginRegistry
): Promise<ReadPackage> {
  if (target.kind === "folder") return readFolder(target, cwd, options);
  if (options.skipInstall) return readInstalled(target.name, cwd);
  return readFromRegistry(target, cwd, registry);
}

/**
 * The site as the fit reads it: this Nextly, the database the environment
 * names and the plugins the config registers. A config that does not load is
 * refused here, in the loader's words, before anything is installed: the
 * plugins it registers can't be checked, and the steps after the install
 * would meet the same refusal with the package already in.
 */
export async function siteFactsOf(
  cwd: string,
  options: ResolvedAddOptions
): Promise<PluginSiteFacts> {
  const { loadPluginSiteFacts } = await import("../plugins");
  try {
    return await loadPluginSiteFacts({ cwd, config: options.config });
  } finally {
    // The loader keeps what it read; the steps after the plan read the file anew.
    clearConfigCache();
  }
}

/**
 * The package to check. For a plugin the config registers already and
 * `node_modules` holds, that is the installed package: it is the version the
 * site keeps, so it is the one checked, and nothing is installed again. The
 * registry is still asked, only for a newer version that fits; an answer it
 * can't give changes nothing. Otherwise the package as `target` names it.
 */
export async function readToCheck(
  target: AddTarget,
  added: string | undefined,
  cwd: string,
  options: ResolvedAddOptions,
  registry: PluginRegistry
): Promise<ReadPackage> {
  if (added !== undefined && target.kind === "package") {
    const installed = await findInstalledPackage(cwd, target.name);
    if (installed !== undefined) {
      const kept = await readInstalled(target.name, cwd);
      if (options.skipInstall) return kept;
      const answer = await registry.read(target.name);
      return answer.kind === "found" ? { ...kept, found: answer.found } : kept;
    }
  }
  return readTarget(target, cwd, options, registry);
}

/**
 * The site as the project the plugin goes into has it: the Nextly it has
 * installed, which a command run from elsewhere (another install, `--cwd`)
 * need not be, the running one standing in only where the project has none;
 * and its database only where the environment files were read from that
 * project. Files read from another folder name another project's database,
 * so it is left unchecked, and the plan says so.
 */
export async function projectSite(
  site: PluginSiteFacts,
  cwd: string,
  notes: string[]
): Promise<PluginSiteFacts> {
  const installed = await siteNextlyVersion(cwd);
  const environment = environmentReadElsewhere(cwd);
  const elsewhere = environment !== undefined;
  if (elsewhere && site.database !== undefined) {
    notes.push(
      `The environment files were read from ${environment}, not from ${resolve(cwd)}, so the database was not checked.`
    );
  }
  return {
    ...site,
    ...(installed === undefined ? {} : { nextlyVersion: installed }),
    ...(elsewhere ? { database: undefined } : {}),
  };
}
