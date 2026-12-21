/**
 * Add Command
 *
 * `nextly plugins add <name>`, also run as `nextly add <name>`: one command
 * that adds a plugin to a site. It
 *
 * 1. reads the name: a short name (`seo`) through Nextly's own catalogue, a
 *    package by its full name, or a folder;
 * 2. reads the package.json of the version it would install from the package
 *    registry, before anything is installed (or, for a folder or with
 *    `--skip-install`, from the package itself), and checks that it is a
 *    Nextly plugin and that it fits the site: its Nextly versions, the site's
 *    database, the plugins it requires and the ones it can't run beside;
 * 3. shows one plan: the tier, the fit, every package with its exact version,
 *    the config change as a diff, env vars, files, tables and migrations, the
 *    commands and agent tools it adds, what it may access, and the build step.
 *    `--plan` (and `--dry-run`, which means the same here) stops there;
 * 4. asks once to apply it, with No the default for a Community package;
 *    `--yes` answers, and with no terminal or under `--json` nothing is
 *    asked, so without `--yes` the run is refused with nothing changed;
 * 5. applies it as one step (`plugins-add/apply`): a copy of every project
 *    file it may touch, then the install (no input, its output on standard
 *    error), the declaration read again from the installed package and
 *    checked against the plugin's own definition, the config, the build
 *    step, the types, the config loaded with the plugin, the database, and
 *    the health check. A failure or a stop at any step puts every file back
 *    and installs again from the restored lockfile;
 * 6. reports what it did in the plan's terms: each step, where it differs
 *    from the plan, what to do next and how to remove it again.
 *
 * A refusal before step 5 leaves package.json, the lockfile and
 * `node_modules` as they were; a plugin whose own package declares an
 * install script is refused there. A step with nothing to do is skipped, so
 * running the command again changes nothing. A plugin is added in code, so
 * the command refuses `--site`: a site gets it when it is deployed.
 *
 * @module cli/commands/add
 *
 * @example
 * ```bash
 * nextly plugins add seo
 * nextly plugins add seo --plan              # show the plan; change nothing
 * nextly plugins add seo --plan --json       # the plan as one document
 * nextly plugins add seo --yes --json        # apply it; what was done as one document
 * nextly plugins add @acme/seo --option siteUrl=https://example.com
 * nextly plugins add @acme/seo --skip-install   # already installed
 * ```
 */

import { existsSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import * as clack from "@clack/prompts";
import type { Command } from "commander";
import pc from "picocolors";

import {
  canPrompt,
  setNonInteractive,
} from "../../domains/schema/migrate/can-prompt";
import type { PluginCatalogueEntry } from "../../plugins/catalogue/catalogue";
import { pluginLookAlike } from "../../plugins/catalogue/look-alike";
import { resolvePluginName } from "../../plugins/catalogue/resolve";
import { pluginTierOf } from "../../plugins/catalogue/tier";
import { BLOCK_MANIFEST_FILENAME } from "../../plugins/codegen/block-manifest";
import {
  COMPONENT_IMPORT_MAP_FILENAME,
  COMPONENT_PATHS_FILENAME,
} from "../../plugins/codegen/component-import-map";
import {
  comparePluginPackageDeclaration,
  type PluginDeclarationDifference,
} from "../../plugins/declaration/compare";
import type { PluginSiteFacts } from "../../plugins/declaration/fits-site";
import type { PluginPackageDeclaration } from "../../plugins/declaration/format";
import { readPluginPackageDeclaration } from "../../plugins/declaration/read";
import type { PluginDefinition } from "../../plugins/plugin-context";
import {
  generatedTypesFile,
  generatedZodDir,
} from "../../shared/lib/generated-output-paths";
import {
  DEFAULT_DB_CONFIG,
  DEFAULT_TYPESCRIPT_CONFIG,
} from "../../shared/types/config";
import {
  createContext,
  type CommandContext,
  type GlobalOptions,
} from "../context";
import { projectPath } from "../dry-run";
import { endingStatusOf, exitWithError } from "../errors";
import { packageInstallFailed } from "../errors/areas/commands";
import {
  pluginAddFailed,
  pluginAddNeedsApproval,
  pluginAddNeedsConsent,
  pluginAddOnSite,
  pluginConfigNotEditable,
  pluginDeclarationDisagrees,
  pluginDeclarationInvalid,
  pluginHasInstallScript,
  pluginNameUnreadable,
  pluginNotOnRegistry,
  pluginPackageNotInstalled,
  pluginRegistryUnreachable,
  pluginShortNameUnknown,
} from "../errors/areas/plugins";
import { CliError } from "../errors/cli-error";
import { outputModeOf } from "../render/output-mode";
import { runRendered } from "../render/run-rendered";
import { exitRun } from "../usage-data/exit";
import {
  clearConfigCache,
  findNextlyConfig,
  loadConfig,
} from "../utils/config-loader";
import { answered } from "../utils/prompt-cancelled";

import { appConsentFor, declarationIn } from "./plugins-add/access";
import { approvalWay, type ApprovalWay } from "./plugins-add/access-record";
import {
  ApplyStopped,
  applyPlan,
  checkConsentName,
  checkInstalledAccess,
  HealthCheckFailed,
  runAccessStep,
  runDatabaseStep,
  runEnvStep,
  runFilesStep,
  wasPrintedByStep,
  type StepDone,
} from "./plugins-add/apply";
import { buildScriptEdit } from "./plugins-add/build-script";
import {
  manualRegistrationLines,
  pluginRegistrationEdit,
} from "./plugins-add/config-registration";
import { plannedEnvVars } from "./plugins-add/env-vars";
import { environmentReadElsewhere } from "./plugins-add/environment-elsewhere";
import type { SnapshotPaths } from "./plugins-add/file-snapshot";
import {
  checkPluginFits,
  newerFittingVersion,
  type PluginFitCheck,
} from "./plugins-add/fit-check";
import { runHealthCheck } from "./plugins-add/health-check";
import {
  findInstalledPackage,
  importEntry,
  type PackageManifest,
} from "./plugins-add/installed-package";
import { optionsFromParent } from "./plugins-add/options-from-parent";
import {
  differencesFromPlan,
  envAndFileNextSteps,
  lineDiff,
  pluginAddApprovalQuestion,
  pluginAddPlan,
  pluginAddPlanText,
  pluginAddResultText,
  type PluginAddApplied,
  type PluginAddPlan,
  type PluginAddPlanBuild,
  type PluginAddPlanConfig,
} from "./plugins-add/plan";
import { plannedFiles, pluginRecordFile } from "./plugins-add/project-files";
import {
  entryText,
  optionProblem,
  pluginFrom,
  readDeclaration,
  registrationFromExports,
  settleOptions,
  type AskOption,
  type PluginShape,
  type Registration,
} from "./plugins-add/registration";
import {
  newestInRange,
  pluginRegistry,
  publisherOf,
  versionToInstall,
  type PluginRegistry,
  type RegistryPackage,
} from "./plugins-add/registry-read";
import {
  dependencyBuildScriptNote,
  installRuns,
  installScriptsOf,
  managerRunsBuildScript,
  runInstall,
  type DependencyBuildScript,
} from "./plugins-add/run-install";
import {
  detectPackageManager,
  forgetInstallState,
  installArgs,
  yarnKindIn,
} from "./upgrade-packages/package-manager";
import { isNextlyPackage } from "./upgrade-packages/project-packages";

export interface AddCommandOptions {
  /** Install as a dev dependency. @default false */
  dev?: boolean;
  /** Skip the package-manager install: the package is installed already. @default false */
  skipInstall?: boolean;
  /** Show the plan and change nothing, as `--plan` does. @default false */
  dryRun?: boolean;
  /** Show the plan and change nothing. @default false */
  plan?: boolean;
  /** Give the plan as one JSON document; needs `--plan` or `--dry-run`. @default false */
  json?: boolean;
  /** A saved site the command was aimed at, which it refuses. */
  site?: string;
  /** The options the plugin asks for, each as `<name>=<value>`. */
  option?: string[];
  /** Apply the plan without asking; needed with no terminal or with `--json`. @default false */
  yes?: boolean;
}

export interface ResolvedAddOptions extends AddCommandOptions {
  cwd?: string;
  config?: string;
  verbose?: boolean;
  quiet?: boolean;
}

/**
 * What the command reads the world through, so a test can stand in for the
 * registry and the site: the registry the package manager uses, and the site
 * as `nextly plugins search` reads it.
 */
export interface AddSources {
  registry?: PluginRegistry;
  site?: () => Promise<PluginSiteFacts>;
}

/**
 * What a run of `nextly plugins add` produced: the plan it showed, with what
 * it applied, and the exit code it ends with (130 when it was stopped).
 */
export interface AddOutcome {
  plan: PluginAddPlan;
  exitCode: number;
  /** What a failed apply ends with, after its files were put back. */
  error?: CliError;
}

/** Asks for an option the plugin needs at the terminal, checking it as it is typed. */
const askInTerminal: AskOption = async (name, option) =>
  answered(
    await clack.text({
      message: `${option.description} (${name})`,
      validate: value => optionProblem(name, option, value ?? ""),
    })
  );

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

/**
 * Reads the name given: a short name only through the catalogue, a package by
 * its full name, a folder where it is. A short name the catalogue does not
 * hold, an unreadable name, and a git or web address (which can be read only
 * once installed) are refused here, before the registry is asked anything.
 */
function targetOf(given: string, cwd: string): AddTarget {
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
  return typeof version === "string" ? version : undefined;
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
    ...(options.skipInstall ? {} : { install: target.location }),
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
  if (target.kind === "folder") return readFolder(target, options);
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
async function siteFactsOf(
  cwd: string,
  options: ResolvedAddOptions
): Promise<PluginSiteFacts> {
  const { loadPluginSiteFacts } = await import("./plugins");
  try {
    return await loadPluginSiteFacts({ cwd, config: options.config });
  } finally {
    // The loader keeps what it read; the steps after the plan read the file anew.
    clearConfigCache();
  }
}

/** Each companion package the declaration names, at the version that would be installed. */
async function companionsOf(
  check: PluginFitCheck,
  read: ReadPackage,
  registry: PluginRegistry
): Promise<PluginAddPlan["packages"]> {
  if (check.reading.kind !== "declared") return [];
  const companions = Object.entries(check.reading.declaration.companions ?? {});
  return Promise.all(
    companions.map(async ([name, range]) => {
      // Read without the registry, a companion is shown with its range.
      if (read.found === undefined)
        return { name, version: range, exact: false };
      const answer = await registry.read(name);
      const version =
        answer.kind === "found"
          ? newestInRange(answer.found, range)
          : undefined;
      return version === undefined
        ? { name, version: range, exact: false }
        : { name, version, exact: true };
    })
  );
}

/** Who published a community package, its downloads last week and its first publish. */
async function communityOf(
  read: ReadPackage,
  registry: PluginRegistry
): Promise<PluginAddPlan["community"]> {
  if (pluginTierOf(read.name) !== "community") return null;
  if (read.found === undefined || read.version === undefined) {
    return { publisher: null, weeklyDownloads: null, firstPublished: null };
  }
  return {
    publisher: publisherOf(read.found, read.version) ?? null,
    weeklyDownloads: (await registry.weeklyDownloads(read.name)) ?? null,
    firstPublished: read.found.created ?? null,
  };
}

/** The value each option is shown with in the plan: as given, or `<name>` where it is still to come. */
function shownOptions(
  registration: Registration,
  given: readonly string[]
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const flag of given) {
    const at = flag.indexOf("=");
    if (at > 0) values[flag.slice(0, at).trim()] = flag.slice(at + 1).trim();
  }
  for (const name of Object.keys(registration.options)) {
    values[name] ??= `<${name}>`;
  }
  return values;
}

/**
 * The options a run would settle: checked now, so a value that can't be used
 * is refused before anything is installed. One left out is asked for at a
 * terminal; with no one to ask, the real run refuses it here, and the plan
 * says it would.
 */
async function checkOptions(
  name: string,
  registration: Registration,
  options: ResolvedAddOptions,
  planOnly: boolean,
  notes: string[]
): Promise<void> {
  try {
    await settleOptions(name, registration.options, options.option ?? []);
  } catch (error) {
    if (
      !(error instanceof CliError && error.code === "PLUGIN_OPTION_MISSING")
    ) {
      throw error;
    }
    if (!planOnly && !canPrompt()) throw error;
    notes.push(
      planOnly && !canPrompt()
        ? `A real run would refuse: ${error.what}`
        : `It asks for ${Object.keys(registration.options).join(", ")} when it is added.`
    );
  }
}

/** The config section: the entry and its diff, or why the file is left to the person. */
async function configSection(
  read: ReadPackage,
  site: PluginSiteFacts,
  cwd: string,
  options: ResolvedAddOptions,
  planOnly: boolean,
  notes: string[]
): Promise<PluginAddPlanConfig> {
  const file = configFileOf(cwd, options);
  const shown = file === undefined ? null : projectPath(cwd, file);
  const declared = readDeclaration(read.manifest);
  if (declared.kind === "invalid") {
    throw pluginDeclarationInvalid(read.name, declared.problem);
  }
  const none = { entry: null, diff: [], byHand: [], reason: null };
  if (declared.kind === "none") {
    return { file: shown, change: "from-entry", ...none };
  }
  const registration = declared.registration;
  await checkOptions(read.name, registration, options, planOnly, notes);
  const values = shownOptions(registration, options.option ?? []);
  const entry = (local: string) => entryText(registration, local, values);
  const lines = {
    packageName: read.name,
    exportName: registration.exportName,
    localName: registration.localName,
    entry,
  };
  if (site.plugins[read.name] !== undefined) {
    return { file: shown, change: "listed", ...none };
  }
  const text =
    file === undefined
      ? undefined
      : await readFile(file, "utf8").catch(() => undefined);
  if (file === undefined || text === undefined) {
    return byHand(
      shown,
      "No nextly.config.ts was found in the project",
      manualRegistrationLines(lines),
      read.name,
      notes
    );
  }
  const { parse } = await import("@babel/parser");
  const answer = pluginRegistrationEdit({
    file: projectPath(cwd, file),
    text,
    parser: parse,
    ...lines,
  });
  switch (answer.kind) {
    case "listed":
      return { file: shown, change: "listed", ...none };
    case "manual":
      return byHand(shown, answer.reason, answer.lines, read.name, notes);
    case "edit":
      return {
        file: shown,
        change: "add",
        entry: entry(registration.localName),
        diff: lineDiff(text, answer.after),
        byHand: [],
        reason: null,
      };
  }
}

/** A config the run can't edit: the lines to add, and the refusal the real run meets. */
function byHand(
  file: string | null,
  reason: string,
  lines: string[],
  name: string,
  notes: string[]
): PluginAddPlanConfig {
  notes.push(
    `A real run would refuse: ${pluginConfigNotEditable(reason, lines, name).what}`
  );
  return {
    file,
    change: "by-hand",
    entry: null,
    diff: [],
    byHand: lines,
    reason,
  };
}

/** The build section: the step the build script gains, has, or needs by hand. */
async function buildSection(
  name: string,
  cwd: string
): Promise<PluginAddPlanBuild> {
  const text = await readFile(join(cwd, "package.json"), "utf8").catch(
    () => ""
  );
  const answer = buildScriptEdit(text, name);
  const step = `nextly plugins install ${name}`;
  switch (answer.kind) {
    case "edit":
      return { file: "package.json", change: "add", step, reason: null };
    case "installed":
      return { file: "package.json", change: "present", step, reason: null };
    case "manual":
      return {
        file: "package.json",
        change: "by-hand",
        step: answer.step,
        reason: answer.reason,
      };
  }
}

/**
 * The package to check. For a plugin the config registers already and
 * `node_modules` holds, that is the installed package: it is the version the
 * site keeps, so it is the one checked, and nothing is installed again. The
 * registry is still asked, only for a newer version that fits; an answer it
 * can't give changes nothing. Otherwise the package as `target` names it.
 */
async function readToCheck(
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

/**
 * Each dependency the plugin's package names that has a build script, at the
 * version its range resolves to on the registry, and whether the project's
 * package manager runs it. Read only where the plugin itself was read from
 * the registry; a dependency the registry can't answer for is left out.
 */
async function dependencyBuildScripts(
  read: ReadPackage,
  cwd: string,
  registry: PluginRegistry
): Promise<DependencyBuildScript[]> {
  if (read.found === undefined) return [];
  const dependencies =
    typeof read.manifest.dependencies === "object" &&
    read.manifest.dependencies !== null
      ? Object.entries(read.manifest.dependencies as Record<string, unknown>)
      : [];
  const detected = detectPackageManager(cwd);
  const found: DependencyBuildScript[] = [];
  for (const [name, range] of dependencies) {
    if (typeof range !== "string") continue;
    const answer = await registry.read(name);
    if (answer.kind !== "found") continue;
    const version = newestInRange(answer.found, range);
    const manifest = version && answer.found.versions[version];
    if (!version || !manifest) continue;
    const scripts = installScriptsOf(manifest);
    if (scripts.length === 0) continue;
    found.push({
      name,
      version,
      scripts,
      runs: managerRunsBuildScript(detected.manager, detected.root, name),
    });
  }
  return found;
}

/**
 * The name a command that applies this plan gives: the package at the exact
 * version read from the registry (or the catalogue), so it installs that
 * version or is refused; a folder, or a package read from `node_modules`, as
 * it was given.
 */
function pinnedName(given: string, read: ReadPackage): string {
  const pinned =
    read.version !== undefined &&
    (read.readFrom === "registry" || read.readFrom === "catalogue");
  return pinned ? `${read.name}@${read.version}` : given;
}

/**
 * What `nextly plugins update` changes in the plan and the apply, so it runs
 * through them rather than beside them; `add` itself passes none.
 */
export interface AddHooks {
  /** Read the version asked for from the registry, and install it, though the plugin is added already. */
  readonly update?: boolean;
  /** The command that applies the plan without a question, from the pinned name. */
  readonly applyCommand?: (pinned: string) => string;
  /** The options to check the package with, from its package.json, in place of `--option`. */
  readonly options?: (manifest: PackageManifest) => string[];
}

/** The plan, and what the run needs of it to go on. */
export interface Planned {
  plan: PluginAddPlan;
  read: ReadPackage;
}

/**
 * Reads, checks and plans, refusing before anything changes: the name, the
 * package, whether it is a plugin and fits, the options and the config.
 */
export async function planAdd(
  given: string,
  cwd: string,
  options: ResolvedAddOptions,
  sources: AddSources,
  hooks: AddHooks = {}
): Promise<Planned> {
  const registry = sources.registry ?? pluginRegistry({ cwd });
  const target = targetOf(given, cwd);
  const notes: string[] = [];
  const site = await projectSite(
    sources.site === undefined
      ? await siteFactsOf(cwd, options)
      : await sources.site(),
    cwd,
    notes
  );
  const added = site.plugins[target.kind === "package" ? target.name : ""];
  const read = await readToCheck(
    target,
    hooks.update ? undefined : added,
    cwd,
    options,
    registry
  );
  notes.push(...read.notes);
  // A plugin's own install scripts are never run: one that declares any is
  // refused before anything is installed.
  // A folder is installed from where it is, which runs its `prepare` too.
  const scripts = installScriptsOf(read.manifest, {
    fromFolder: read.readFrom === "folder" && read.install !== undefined,
  });
  if (scripts.length > 0) {
    throw pluginHasInstallScript(read.name, read.version, scripts);
  }
  const check = checkPluginFits({
    name: read.name,
    version: read.version,
    manifest: read.manifest,
    site,
    found: read.found,
  });
  const planOnly = options.plan === true || options.dryRun === true;
  const config = await configSection(
    read,
    site,
    cwd,
    hooks.options
      ? { ...options, option: hooks.options(read.manifest) }
      : options,
    planOnly,
    notes
  );
  // The env vars and project files as the project has them now.
  const declared: Partial<PluginPackageDeclaration> =
    check.reading.kind === "declared" ? check.reading.declaration : {};
  const { parse } = await import("@babel/parser");
  const plan = pluginAddPlan({
    package: read.name,
    version: read.version,
    readFrom: read.readFrom,
    tier: pluginTierOf(read.name),
    lookAlike: pluginLookAlike(read.name),
    community: await communityOf(read, registry),
    reading: check.reading,
    fit: check.fit,
    site,
    companions: await companionsOf(check, read, registry),
    config,
    env: await plannedEnvVars(cwd, declared.env ?? []),
    files: await plannedFiles(cwd, read.name, declared, parse),
    // What the app lists plugins for, read only for one asking for such access.
    consent: await appConsentFor(check.reading, cwd, options.config),
    build: await buildSection(read.name, cwd),
    alreadyAdded: added,
    newerVersion:
      added === undefined || read.found === undefined
        ? undefined
        : newerFittingVersion(read.found, added, site),
    notes: [
      ...notes,
      ...(await dependencyBuildScripts(read, cwd, registry)).map(each =>
        dependencyBuildScriptNote(detectPackageManager(cwd).manager, each)
      ),
    ],
    applyCommand: (
      hooks.applyCommand ?? (pinned => applyCommand(pinned, options))
    )(pinnedName(given, read)),
  });
  return { plan, read };
}

// ── Applying it: one step, and the way back ──────────────────────────────────

/** What the run learned from the installed package: how it is registered, with what, and the plugin that makes. */
interface Registered {
  registration: Registration;
  values: Record<string, string>;
  plugin: PluginShape;
  /** The installed package's declaration; undefined where it has none. */
  declaration: PluginPackageDeclaration | undefined;
}

/**
 * Whether `difference` is access the declaration grants and the plugin, as
 * registered, does not use: an outbound host, a secret, a longer time limit
 * or a yes-or-no access it reaches only once configured, as the form builder
 * reaches a bot check's host only once its secret is set. The declaration is
 * what the plugin may reach at most, so reaching less is no disagreement;
 * reaching more is, and so is any other kind of difference, since the plan
 * was made from the declaration.
 */
function reachesLessThanDeclared(
  difference: PluginDeclarationDifference
): boolean {
  return difference.kind === "access" && difference.direction === "less";
}

/**
 * How the installed package is registered, the options it asks for, and the
 * plugin those make, with its declaration read again from the installed
 * package and checked against the plugin's own definition: read and checked
 * before any file is touched. A difference refuses the plugin, each named.
 */
async function planRegistration(
  name: string,
  cwd: string,
  options: ResolvedAddOptions
): Promise<Registered> {
  const found = await findInstalledPackage(cwd, name);
  if (found === undefined) throw pluginPackageNotInstalled(name);
  const declared = readDeclaration(found.manifest);
  if (declared.kind === "invalid") {
    throw pluginDeclarationInvalid(name, declared.problem);
  }
  const exports = await importEntry(cwd, name);
  const registration =
    declared.kind === "declared"
      ? declared.registration
      : registrationFromExports(name, exports);
  // Asked at a terminal only: under `--json` nothing is asked.
  const ask = canPrompt() && options.json !== true ? askInTerminal : undefined;
  const values = await settleOptions(
    name,
    registration.options,
    options.option ?? [],
    ask
  );
  const plugin = await pluginFrom(name, exports, registration, values);
  const reading = readPluginPackageDeclaration(found.manifest);
  if (reading.kind === "declared") {
    const differences = comparePluginPackageDeclaration(
      reading.declaration,
      plugin as PluginDefinition
    ).filter(difference => !reachesLessThanDeclared(difference));
    if (differences.length > 0) {
      throw pluginDeclarationDisagrees(
        name,
        differences.map(each => each.message)
      );
    }
  }
  return {
    registration,
    values,
    plugin,
    declaration: declarationIn(reading),
  };
}

/** The config file to register the plugin in: the one `--config` names, or the one the project has. */
function configFileOf(cwd: string, options: ResolvedAddOptions) {
  return options.config === undefined
    ? findNextlyConfig(cwd)
    : resolve(cwd, options.config);
}

/**
 * Whether the site's config, loaded as every command loads it, registers a
 * plugin named `pluginName` already. A config that does not load now says
 * nothing either way; the steps after the edit load it and report why.
 */
async function alreadyConfigured(
  pluginName: string,
  cwd: string,
  options: ResolvedAddOptions
): Promise<boolean> {
  try {
    const { config } = await loadConfig({ configPath: options.config, cwd });
    return (config.plugins ?? []).some(each => each.name === pluginName);
  } catch {
    return false;
  } finally {
    // The loader keeps what it read; the steps after the edit read the file anew.
    clearConfigCache();
  }
}

/** Registers the plugin in the config. */
async function register(
  name: string,
  registered: Registered,
  cwd: string,
  options: ResolvedAddOptions
): Promise<StepDone> {
  const { registration, values, plugin } = registered;
  const entry = (local: string) => entryText(registration, local, values);
  const file = configFileOf(cwd, options);
  const text =
    file === undefined
      ? undefined
      : await readFile(file, "utf8").catch(() => undefined);
  if (file === undefined || text === undefined) {
    throw pluginConfigNotEditable(
      "No nextly.config.ts was found in the project",
      manualRegistrationLines({
        packageName: name,
        exportName: registration.exportName,
        localName: registration.localName,
        entry,
      }),
      plugin.name
    );
  }
  const shown = projectPath(cwd, file);
  const { parse } = await import("@babel/parser");
  const answer = pluginRegistrationEdit({
    file: shown,
    text,
    parser: parse,
    packageName: name,
    exportName: registration.exportName,
    localName: registration.localName,
    entry,
  });
  if (answer.kind === "listed") {
    return { outcome: "skipped", detail: `${shown} lists it already` };
  }
  // The file can list the plugin in a shape the edit does not read, such as
  // `const made = factory()` and then `made.plugin`, or a list imported from
  // a file of its own; a second entry would be a duplicate the config
  // refuses, and an edit it can't make is no reason to refuse. What the
  // config registers decides it.
  if (await alreadyConfigured(plugin.name, cwd, options)) {
    return { outcome: "skipped", detail: `${shown} registers it already` };
  }
  if (answer.kind === "manual") {
    throw pluginConfigNotEditable(answer.reason, answer.lines, plugin.name);
  }
  await writeFile(file, answer.after);
  // The loader keeps the config it read last; the next step must read this one.
  clearConfigCache();
  return { outcome: "done", detail: `registered in ${shown}` };
}

/** Adds the plugin's install step to the build script. */
async function addBuildStep(
  pluginName: string,
  cwd: string
): Promise<StepDone> {
  const file = join(cwd, "package.json");
  const text = await readFile(file, "utf8").catch(() => "");
  const answer = buildScriptEdit(text, pluginName);
  if (answer.kind === "installed") {
    return {
      outcome: "skipped",
      detail: `runs nextly plugins install ${pluginName} already`,
    };
  }
  if (answer.kind === "manual") {
    // Not a failure: the plugin works in development without it, and a
    // build that migrates some other way is the site's to finish.
    return {
      outcome: "skipped",
      detail: `${answer.reason}; run "${answer.step}" where your build runs "nextly migrate", before the app is built`,
    };
  }
  await writeFile(file, answer.after);
  return {
    outcome: "done",
    detail: `the build now runs nextly plugins install ${pluginName}`,
  };
}

/**
 * Loads the config as every command loads it, fresh, and finds the plugin
 * in it: a plugin the loader refuses, such as one asking for another core
 * version, fails here, before the database is touched.
 */
async function loadsWithPlugin(
  pluginName: string,
  cwd: string,
  options: ResolvedAddOptions
): Promise<StepDone> {
  clearConfigCache();
  try {
    const { config } = await loadConfig({ configPath: options.config, cwd });
    if (!(config.plugins ?? []).some(each => each.name === pluginName)) {
      throw pluginConfigNotEditable(
        `The config loads, and does not register ${pluginName}`,
        [],
        pluginName
      );
    }
    return { outcome: "done", detail: `the config loads with ${pluginName}` };
  } finally {
    clearConfigCache();
  }
}

/**
 * Installs every package the plan lists, at the versions it shows, with the
 * project's package manager. A plugin already added and installed is left as
 * it is: nothing is installed again.
 */
export async function installStep(
  planned: Planned,
  cwd: string,
  options: ResolvedAddOptions,
  context: CommandContext,
  ran: { install: boolean },
  update = false
): Promise<StepDone> {
  const { plan, read } = planned;
  if (read.install === undefined) {
    return { outcome: "skipped", detail: "the package is installed already" };
  }
  if (
    !update &&
    plan.alreadyAdded !== null &&
    (await findInstalledPackage(cwd, read.name)) !== undefined
  ) {
    return { outcome: "skipped", detail: "the package is installed already" };
  }
  const companions = plan.packages
    .filter(each => each.name !== read.name)
    // An exact version, or the range the declaration gives where none was
    // read: never the bare name, which would install whatever is newest.
    // Each is recorded as the plan shows it: exactly where it says "(exact)".
    .map(each => ({
      name: each.name,
      spec: `${each.name}@${each.version}`,
      exact: each.exact,
    }));
  // The plugin itself is recorded exactly where the plan shows its version so
  // and the install names that version; a folder is installed from its path,
  // which the package manager records as the path whatever the flag.
  const shown = plan.packages.find(each => each.name === read.name);
  const packages = [
    {
      name: read.name,
      spec: read.install,
      exact: shown?.exact === true && read.readFrom !== "folder",
    },
    ...companions,
  ];
  // The one detection the upgrade uses: lockfiles, Bun's included, then the
  // manifest's packageManager field, up to the repository's root.
  const pm = detectPackageManager(cwd).manager;
  // One run, or two where packages recorded exactly and others are installed
  // together: Nextly's own and each one the plan shows at an exact version
  // are recorded at that version. An update records every version its plan
  // approved exactly, whoever made it.
  for (const { specs, args } of installRuns(
    pm,
    packages,
    options.dev,
    update
  )) {
    context.logger.info(
      `Installing ${pc.cyan(specs.join(" "))} with ${pc.yellow(pm)}…`
    );
    ran.install = true;
    const run = await runInstall(pm, args, cwd);
    if (run.stopped) throw new ApplyStopped();
    if (run.code !== 0) throw packageInstallFailed(pm, read.install, run.code);
  }
  return {
    outcome: "done",
    detail: packages.map(each => each.spec).join(" "),
  };
}

/**
 * Puts `node_modules` back as the restored lockfile records it, after a run
 * that installed and then failed or was stopped.
 */
export async function reinstall(
  cwd: string,
  context: CommandContext
): Promise<"ran" | "failed"> {
  const detected = detectPackageManager(cwd);
  const pm = detected.manager;
  const yarn = pm === "yarn" ? await yarnKindIn(detected.root) : {};
  context.logger.info(
    `Installing again from the restored lockfile with ${pc.yellow(pm)}…`
  );
  // An install stopped part-way leaves pnpm's records saying nothing changed.
  forgetInstallState(pm, detected.root);
  const run = await runInstall(pm, installArgs(pm, yarn), detected.root);
  return run.code === 0 && !run.stopped ? "ran" : "failed";
}

/** Generates the types, as `nextly generate:types` does. */
async function typesStep(
  options: ResolvedAddOptions,
  context: CommandContext
): Promise<StepDone> {
  const { runGenerateTypes } = await import("./generate-types");
  await runGenerateTypes(
    { cwd: options.cwd, config: options.config, quiet: options.quiet },
    context
  );
  return { outcome: "done" };
}

/**
 * The env files, project files and generated files the apply may change,
 * beside package.json, the lockfile and the config: each file the plan adds
 * or wraps, and the record of added files, so a failure removes them again.
 */
export async function touchedPaths(
  cwd: string,
  options: ResolvedAddOptions,
  plan: PluginAddPlan
): Promise<SnapshotPaths> {
  const detected = detectPackageManager(cwd);
  const config = configFileOf(cwd, options);
  // What generation writes: the types file, and beside it the block manifest,
  // the component map and its path list, and the file the old default name
  // re-exports from, each by name, since the folder may be the project's own
  // root; and the Zod schemas' folder, which is generation's alone. Read from
  // the config as the generator reads them; the defaults where it does not
  // load now (the steps then refuse it).
  let typescript: { outputFile: string } = DEFAULT_TYPESCRIPT_CONFIG;
  let db: { schemasDir: string } = DEFAULT_DB_CONFIG;
  try {
    const { config: loaded } = await loadConfig({
      configPath: options.config,
      cwd,
    });
    typescript = loaded.typescript;
    db = loaded.db;
  } catch {
    // Kept at the defaults.
  } finally {
    clearConfigCache();
  }
  const typesFile = generatedTypesFile(cwd, typescript.outputFile);
  const beside = (name: string) => join(dirname(typesFile), name);
  return {
    files: [
      join(cwd, "package.json"),
      // The workspace root's manifest and lockfile, where the manager installs from.
      join(detected.root, "package.json"),
      ...LOCKFILE_NAMES.map(name => join(detected.root, name)),
      ...(config === undefined ? [] : [config]),
      ...ENV_FILES.map(name => join(cwd, name)),
      ...plan.files
        .filter(file => file.change === "add" || file.change === "wrap")
        .map(file => join(cwd, file.path)),
      pluginRecordFile(cwd, config),
      typesFile,
      ...GENERATED_BESIDE_TYPES.map(beside),
    ],
    folders: [generatedZodDir(cwd, db.schemasDir)],
  };
}

/** The files generation writes beside the types file, by name. */
const GENERATED_BESIDE_TYPES = [
  BLOCK_MANIFEST_FILENAME,
  COMPONENT_IMPORT_MAP_FILENAME,
  COMPONENT_PATHS_FILENAME,
  "payload-types.ts",
] as const;

/** Every lockfile a package manager may write, by name. */
const LOCKFILE_NAMES = [
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
] as const;

/** The env files a plugin's variables may go to. */
const ENV_FILES = [".env", ".env.local", ".env.example"] as const;

/** Each planned package as `node_modules` has it now. */
export async function installedPackages(
  plan: PluginAddPlan,
  cwd: string
): Promise<PluginAddApplied["packages"]> {
  const found: PluginAddApplied["packages"] = [];
  for (const each of plan.packages) {
    const installed = await findInstalledPackage(cwd, each.name);
    const version = installed?.manifest.version;
    if (typeof version === "string") {
      found.push({ name: each.name, version });
    }
  }
  return found;
}

/** What to do next once the plugin is added: the env vars and files still the person's, then start the site. */
function nextSteps(plan: PluginAddPlan): string[] {
  return [
    ...envAndFileNextSteps(plan),
    "Start your dev server (next dev) or run your build to see it.",
  ];
}

/**
 * How the plugin is removed again: its database part with `nextly plugins
 * uninstall`, then its entry, its build step and its package.
 */
function removeCommand(pluginName: string, packageName: string, cwd: string) {
  const pm = detectPackageManager(cwd).manager;
  return `nextly plugins uninstall ${pluginName}, then take it out of nextly.config.ts and the build script, and run "${pm} remove ${packageName}"`;
}

/** Quotes a value for the shell where it needs it. */
export const shellWord = (value: string): string =>
  /^[\w@./:=+-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/**
 * The flags a command that applies a plan repeats from the run that made it:
 * the project and config the plan was read from, so it applies to the same
 * ones from the same shell, and the options the plugin was given.
 */
export function repeatedFlags(options: ResolvedAddOptions): string[] {
  const cwd =
    options.cwd !== undefined && resolve(options.cwd) !== process.cwd()
      ? [`--cwd ${shellWord(options.cwd)}`]
      : [];
  const config =
    options.config === undefined
      ? []
      : [`--config ${shellWord(options.config)}`];
  return [
    ...cwd,
    ...config,
    ...(options.option ?? []).map(value => `--option ${shellWord(value)}`),
  ];
}

/** The command that applies the plan without a question, as the person ran it plus `--yes`. */
function applyCommand(given: string, options: ResolvedAddOptions): string {
  return [
    "nextly plugins add",
    shellWord(given),
    ...repeatedFlags(options),
    ...(options.dev ? ["-D"] : []),
    ...(options.skipInstall ? ["--skip-install"] : []),
    ...(options.json ? ["--json"] : []),
    "--yes",
  ].join(" ");
}

/**
 * Whether the person approves the plan: `--yes` does; at a terminal it is
 * asked once, with No as the default for a Community package; with no
 * terminal, or under `--json`, nothing is asked and the run is refused,
 * naming the command that applies it.
 */
async function approved(
  plan: PluginAddPlan,
  given: string,
  options: ResolvedAddOptions
): Promise<boolean> {
  if (options.yes === true) return true;
  if (options.json === true || !canPrompt()) {
    throw pluginAddNeedsApproval(
      plan.plugin.package,
      plan.applyCommand ?? applyCommand(given, options),
      options.json === true ? "json" : "no-terminal"
    );
  }
  const answer = await answered(
    await clack.confirm({
      message: pluginAddApprovalQuestion(plan),
      initialValue: plan.tier !== "community",
    })
  );
  return answer === true;
}

/**
 * Applies the plan as one step (`applyPlan`), with the steps in their order,
 * and answers what was done, its differences from the plan, what to do next
 * and how to remove it again.
 */
async function apply(
  planned: Planned,
  cwd: string,
  options: ResolvedAddOptions,
  context: CommandContext,
  how: ApprovalWay
): Promise<{ applied: PluginAddApplied; exitCode: number; error?: unknown }> {
  const name = planned.read.name;
  const ran = { install: false };
  let registered: Registered | undefined;
  let database: StepDone["outcome"] = "skipped";
  const pluginName = () => registered?.plugin.name ?? name;
  // The env vars and files the plan was made from, applied as they stand then.
  const reading = readPluginPackageDeclaration(planned.read.manifest);
  const declared: Partial<PluginPackageDeclaration> =
    reading.kind === "declared" ? reading.declaration : {};
  const outcome = await applyPlan({
    cwd,
    touches: await touchedPaths(cwd, options, planned.plan),
    steps: [
      {
        step: "install",
        run: () => installStep(planned, cwd, options, context, ran),
      },
      {
        step: "declaration",
        // It may wait at a prompt for an option, and starts nothing.
        stopsAtOnce: true,
        run: async () => {
          // The installed package must declare the access the plan showed and
          // the person approved, checked before its code is imported.
          await checkInstalledAccess({
            cwd,
            packageName: name,
            planned: declarationIn(reading),
          });
          registered = await planRegistration(name, cwd, options);
          checkConsentName({
            packageName: name,
            pluginName: registered.plugin.name,
            installed: registered.declaration,
          });
          return {
            outcome: "done",
            detail: "matches the plugin's own definition",
          };
        },
      },
      {
        step: "config",
        run: () => register(name, registered as Registered, cwd, options),
      },
      { step: "env", run: () => runEnvStep(cwd, name, declared.env) },
      {
        step: "files",
        run: () =>
          runFilesStep({
            cwd,
            packageName: name,
            declaration: declared,
            recordFile: pluginRecordFile(cwd, configFileOf(cwd, options)),
          }),
      },
      {
        step: "access",
        run: () =>
          runAccessStep({
            cwd,
            config: options.config,
            packageName: name,
            declaration: registered?.declaration,
            how,
            recordFile: pluginRecordFile(cwd, configFileOf(cwd, options)),
          }),
      },
      { step: "build", run: () => addBuildStep(pluginName(), cwd) },
      { step: "types", run: () => typesStep(options, context) },
      { step: "load", run: () => loadsWithPlugin(pluginName(), cwd, options) },
      {
        step: "database",
        run: async () => {
          const done = await runDatabaseStep(pluginName(), options, context);
          database = done.outcome;
          return done;
        },
      },
      {
        step: "health",
        run: async () => {
          const health = await runHealthCheck({
            cwd,
            config: options.config,
            pluginName: pluginName(),
            database:
              database === "left-to-build" ? "left-to-build" : "applied",
            conflictingFiles: declared.conflictingFiles,
          });
          const failed = health.checks.filter(
            each => each.outcome === "failed"
          );
          if (failed.length > 0) {
            throw new HealthCheckFailed(
              failed
                .map(each => `${each.check}: ${each.detail ?? "failed"}`)
                .join("; "),
              health.checks
            );
          }
          return {
            outcome: "done",
            detail: "passed",
            health: health.checks,
          };
        },
      },
    ],
    reinstall: async () =>
      ran.install ? reinstall(cwd, context) : "not-needed",
    installedPackages: () => installedPackages(planned.plan, cwd),
  });
  const done = outcome.applied.status === "done";
  const applied: PluginAddApplied = {
    ...outcome.applied,
    differences: done ? differencesFromPlan(planned.plan, outcome.applied) : [],
    next: done ? nextSteps(planned.plan) : [],
    remove: done ? removeCommand(pluginName(), name, cwd) : null,
  };
  return { applied, exitCode: outcome.exitCode, error: outcome.error };
}

/**
 * Runs `nextly plugins add <given>`: refuses a saved site, reads, checks and
 * plans, prints the plan as text unless `--json` asked for the document, and,
 * without `--plan` or `--dry-run`, applies it once approved.
 */
export async function runAdd(
  given: string,
  options: ResolvedAddOptions,
  context: CommandContext,
  sources: AddSources = {}
): Promise<AddOutcome> {
  // Absolute, so every path made from it names the project once, whatever
  // `--cwd` was given as.
  const cwd = resolve(options.cwd ?? process.cwd());
  // First: a plugin is added in code, so a run aimed at a site reads nothing.
  if (options.site !== undefined) throw pluginAddOnSite(options.site);
  const planOnly = options.plan === true || options.dryRun === true;

  // Under `--json` nothing is asked, by this command or by any it runs (the
  // database step's consent to delete data is refused rather than asked).
  if (options.json === true) setNonInteractive(true);
  context.logger.header("Add a plugin");
  const planned = await planAdd(given, cwd, options, sources);
  const print = (lines: string[]) => {
    if (options.json !== true) process.stdout.write(`${lines.join("\n")}\n`);
  };
  print(pluginAddPlanText(planned.plan));
  if (planOnly) return { plan: planned.plan, exitCode: 0 };
  // Access only the app's own config grants is never granted here, `--yes`
  // or not: refused before the question, with the line for the person to add.
  if (planned.plan.consent.length > 0) {
    const error = pluginAddNeedsConsent(
      planned.plan.plugin.package,
      planned.plan.consent
    );
    return { plan: planned.plan, exitCode: exitCodeOf(error), error };
  }
  let approval: boolean;
  try {
    approval = await approved(planned.plan, given, options);
  } catch (error) {
    // Refused for want of an approval: the plan still goes in the document.
    if (!(error instanceof CliError)) throw error;
    return { plan: planned.plan, exitCode: exitCodeOf(error), error };
  }
  if (!approval) {
    print(["Not applied. Nothing was changed."]);
    return { plan: planned.plan, exitCode: 0 };
  }

  // How it was approved, as the record says: answered, or skipped with `--yes`.
  const how = approvalWay(options.yes === true, canPrompt());
  const { applied, exitCode, error } = await apply(
    planned,
    cwd,
    options,
    context,
    how
  );
  const plan = { ...planned.plan, applied };
  print(pluginAddResultText(applied));
  if (applied.status === "failed") {
    // An error in the CLI's shape keeps its own code, after the result above
    // said what was put back; any other failure is the apply's.
    const failed =
      error instanceof CliError
        ? error
        : pluginAddFailed({
            name: planned.read.name,
            step: applied.failedStep ?? "install",
            reason: applied.reason ?? "it did not finish",
            restored: applied.restored,
            reinstalled: applied.reinstalled,
          });
    return { plan, exitCode: exitCodeOf(failed), error: failed };
  }
  return { plan, exitCode };
}

/**
 * The refusals that end a run with 2, refused until something named is fixed:
 * a name, a package or a site the command does not add. Anything else is 1.
 */
const REFUSALS: ReadonlySet<string> = new Set([
  "PLUGIN_ADD_ON_SITE",
  "PLUGIN_ADD_NEEDS_APPROVAL",
  "PLUGIN_ADD_NEEDS_CONSENT",
  "PLUGIN_ADD_ACCESS_DIFFERS",
  "PLUGIN_ADD_CONSENT_NAME_DIFFERS",
  "PLUGIN_DECLARATION_DISAGREES",
  "PLUGIN_HAS_INSTALL_SCRIPT",
  "PLUGIN_DOES_NOT_FIT",
  "PLUGIN_NAME_UNREADABLE",
  "PLUGIN_NOT_A_NEXTLY_PLUGIN",
  "PLUGIN_NOT_ON_REGISTRY",
  "PLUGIN_SHORT_NAME_UNKNOWN",
]);

/** The exit code a run that failed with `error` ends with. */
export function exitCodeOf(error: unknown): 1 | 2 {
  return error instanceof CliError && REFUSALS.has(error.code) ? 2 : 1;
}

/**
 * What a plugin command's action runs with: its context, whether it writes
 * text or one JSON document, and its options with the global ones.
 */
export function actionOptions<Options extends AddCommandOptions>(
  cmdOptions: Options,
  cmd: Command
) {
  const globalOpts: GlobalOptions = cmd.optsWithGlobals();
  const mode = outputModeOf(cmdOptions, process.env);
  const resolved: Options & ResolvedAddOptions = {
    ...cmdOptions,
    json: mode === "json",
    cwd: globalOpts.cwd,
    config: globalOpts.config,
    verbose: globalOpts.verbose,
    quiet: globalOpts.quiet,
  };
  return { context: createContext(globalOpts), mode, resolved };
}

/** The action of `nextly plugins add` and `nextly add`, loaded when it runs. */
export async function addAction(
  pkg: string,
  cmdOptions: AddCommandOptions,
  cmd: Command
) {
  const { context, mode, resolved } = actionOptions(cmdOptions, cmd);
  // Options a starting run passed on standard input, kept off the command line.
  const fromParent = await optionsFromParent();
  if (fromParent !== undefined) resolved.option = fromParent;
  if (mode === "text") {
    let outcome: AddOutcome | undefined;
    try {
      outcome = await runAdd(pkg, resolved, context);
    } catch (error) {
      exitWithError(context.logger, error, exitCodeOf(error));
    }
    if (outcome?.error !== undefined) {
      // The error a step printed as it ended is in the result above already:
      // the run ends on it with its code, and prints it once.
      if (wasPrintedByStep(outcome.error)) {
        await exitRun(endingStatusOf(outcome.error, exitCodeOf(outcome.error)));
        return;
      }
      exitWithError(context.logger, outcome.error, exitCodeOf(outcome.error));
    }
    // A run stopped part-way has put its files back and said so; it ends as interrupted.
    if (outcome !== undefined && outcome.exitCode !== 0) {
      await exitRun(outcome.exitCode);
    }
    return;
  }
  // The plan as one document in the envelope every command's `--json` writes,
  // under the ID it will keep on the operation list.
  const exitCode = await runRendered<PluginAddPlan>({
    operation: { id: "plugins.add", version: 1 },
    command: ["plugins", "add"],
    mode,
    run: async () => {
      try {
        const { plan, exitCode, error } = await runAdd(pkg, resolved, context);
        // A failed apply still gives its plan and what it did, beside the error.
        return {
          exitCode,
          result: plan,
          ...(error === undefined ? {} : { errors: [error] }),
        };
      } catch (error) {
        return { exitCode: exitCodeOf(error), result: null, errors: [error] };
      }
    },
    renderText: () => {},
  });
  // The document carries any error in the CLI's shape; the run ends with its code.
  await exitRun(exitCode);
}
