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
 * 4. installs the package with the project's package manager;
 * 5. reads how the installed package is registered and settles the options
 *    the install asks for, from `--option <name>=<value>` or a prompt, and
 *    makes the plugin from that, so a wrong declaration or refused options
 *    stop the run before the config changes;
 * 6. registers it in `nextly.config.ts`;
 * 7. adds its `nextly plugins install` step to the build script, which a
 *    production boot needs before it starts;
 * 8. runs `nextly generate:types`;
 * 9. applies its schema with `nextly plugins install`, or, on a database
 *    `nextly migrate` has not prepared yet, leaves that to the build.
 *
 * A refusal before step 4 leaves package.json, the lockfile and
 * `node_modules` as they were. A step with nothing to do is skipped, so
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
 * nextly plugins add @acme/seo --option siteUrl=https://example.com
 * nextly plugins add @acme/seo --skip-install   # already installed
 * ```
 */

import { existsSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import * as clack from "@clack/prompts";
import type { Command } from "commander";
import pc from "picocolors";

import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import type { PluginCatalogueEntry } from "../../plugins/catalogue/catalogue";
import { pluginLookAlike } from "../../plugins/catalogue/look-alike";
import { resolvePluginName } from "../../plugins/catalogue/resolve";
import { pluginTierOf } from "../../plugins/catalogue/tier";
import type { PluginSiteFacts } from "../../plugins/declaration/fits-site";
import {
  createContext,
  type CommandContext,
  type GlobalOptions,
} from "../context";
import { projectPath } from "../dry-run";
import { environmentFolder } from "../environment";
import { exitWithError } from "../errors";
import { packageInstallFailed } from "../errors/areas/commands";
import {
  pluginAddJsonNeedsPlan,
  pluginAddOnSite,
  pluginConfigNotEditable,
  pluginDeclarationInvalid,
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

import { buildScriptEdit } from "./plugins-add/build-script";
import {
  manualRegistrationLines,
  pluginRegistrationEdit,
} from "./plugins-add/config-registration";
import {
  checkPluginFits,
  newerFittingVersion,
  type PluginFitCheck,
} from "./plugins-add/fit-check";
import {
  findInstalledPackage,
  importEntry,
  type PackageManifest,
} from "./plugins-add/installed-package";
import {
  lineDiff,
  pluginAddPlan,
  pluginAddPlanText,
  type PluginAddPlan,
  type PluginAddPlanBuild,
  type PluginAddPlanConfig,
} from "./plugins-add/plan";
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
import { runInstall } from "./plugins-add/run-install";

export type PackageManager = "pnpm" | "yarn" | "npm";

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
}

interface ResolvedAddOptions extends AddCommandOptions {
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

/** What a run of `nextly plugins add` produced: the plan it showed. */
export interface AddOutcome {
  plan: PluginAddPlan;
}

/** Detect the project's package manager from its lockfile (defaults to npm). */
export function detectPackageManager(cwd: string): PackageManager {
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  return "npm";
}

/** Build the install argv for the given package manager and packages (pure — unit-tested). */
export function buildInstallArgs(
  pm: PackageManager,
  pkg: string | readonly string[],
  dev: boolean
): string[] {
  const devFlag = dev ? ["-D"] : [];
  const specs = typeof pkg === "string" ? [pkg] : [...pkg];
  switch (pm) {
    case "pnpm":
      return ["add", ...devFlag, ...specs];
    case "yarn":
      return ["add", ...devFlag, ...specs];
    case "npm":
      return ["install", ...devFlag, ...specs];
  }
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
interface ReadPackage {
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
  return {
    name,
    version: versionIn(manifest),
    manifest,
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
    target.wanted === undefined && name.startsWith("@nextlyhq/")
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
async function projectSite(
  site: PluginSiteFacts,
  cwd: string,
  notes: string[]
): Promise<PluginSiteFacts> {
  const installed = await siteNextlyVersion(cwd);
  const environment = environmentFolder();
  const elsewhere =
    environment !== undefined && resolve(environment) !== resolve(cwd);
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

/** The plan, and what the run needs of it to go on. */
interface Planned {
  plan: PluginAddPlan;
  read: ReadPackage;
}

/**
 * Reads, checks and plans, refusing before anything changes: the name, the
 * package, whether it is a plugin and fits, the options and the config.
 */
async function planAdd(
  given: string,
  cwd: string,
  options: ResolvedAddOptions,
  sources: AddSources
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
  const read = await readToCheck(target, added, cwd, options, registry);
  notes.push(...read.notes);
  const check = checkPluginFits({
    name: read.name,
    version: read.version,
    manifest: read.manifest,
    site,
    found: read.found,
  });
  const planOnly = options.plan === true || options.dryRun === true;
  const config = await configSection(read, site, cwd, options, planOnly, notes);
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
    build: await buildSection(read.name, cwd),
    alreadyAdded: added,
    newerVersion:
      added === undefined || read.found === undefined
        ? undefined
        : newerFittingVersion(read.found, added, site),
    notes,
  });
  return { plan, read };
}

// ── Applying it: the install and the steps after it ─────────────────────────

/** What the run learned from the installed package: how it is registered, with what, and the plugin that makes. */
interface Registered {
  registration: Registration;
  values: Record<string, string>;
  plugin: PluginShape;
}

/**
 * How the installed package is registered, the options it asks for, and the
 * plugin those make: read and checked before any file is touched.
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
  const values = await settleOptions(
    name,
    registration.options,
    options.option ?? [],
    canPrompt() ? askInTerminal : undefined
  );
  const plugin = await pluginFrom(name, exports, registration, values);
  return { registration, values, plugin };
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

/**
 * Loads the edited config as every command loads it, and puts the file back
 * as it was when that fails: a plugin the loader refuses, such as one asking
 * for another core version, would otherwise leave a site whose config no
 * longer loads, in development, at build and at start.
 */
async function keepOnlyIfItLoads(
  file: string,
  before: string,
  cwd: string,
  options: ResolvedAddOptions,
  context: CommandContext
): Promise<void> {
  try {
    await loadConfig({ configPath: options.config, cwd });
  } catch (error) {
    await writeFile(file, before);
    context.logger.warn(
      `${projectPath(cwd, file)} did not load with the plugin in it, so it was put back as it was.`
    );
    throw error;
  } finally {
    clearConfigCache();
  }
}

/** Registers the plugin in the config. */
async function register(
  name: string,
  registered: Registered,
  cwd: string,
  options: ResolvedAddOptions,
  context: CommandContext
): Promise<void> {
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
  const { parse } = await import("@babel/parser");
  const answer = pluginRegistrationEdit({
    file: projectPath(cwd, file),
    text,
    parser: parse,
    packageName: name,
    exportName: registration.exportName,
    localName: registration.localName,
    entry,
  });
  if (answer.kind === "manual") {
    throw pluginConfigNotEditable(answer.reason, answer.lines, plugin.name);
  }
  if (answer.kind === "listed") {
    context.logger.info(
      `${projectPath(cwd, file)} already lists ${answer.local}; it was left as it was.`
    );
    return;
  }
  // The file can list the plugin in a shape the edit does not read, such as
  // `const made = factory()` and then `made.plugin`; a second entry would be
  // a duplicate the config refuses. What the config registers decides it.
  if (await alreadyConfigured(plugin.name, cwd, options)) {
    context.logger.info(
      `${projectPath(cwd, file)} already registers ${plugin.name}; it was left as it was.`
    );
    return;
  }
  await writeFile(file, answer.after);
  // The loader keeps the config it read last; the next step must read this one.
  clearConfigCache();
  await keepOnlyIfItLoads(file, text, cwd, options, context);
  context.logger.success(
    `Registered ${plugin.name} in ${projectPath(cwd, file)}`
  );
}

/** Adds the plugin's install step to the build script. */
async function addBuildStep(
  pluginName: string,
  cwd: string,
  context: CommandContext
): Promise<void> {
  const file = join(cwd, "package.json");
  const text = await readFile(file, "utf8").catch(() => "");
  const answer = buildScriptEdit(text, pluginName);
  if (answer.kind === "installed") return;
  if (answer.kind === "manual") {
    // Not a refusal: the plugin works in development without it, and a
    // build that migrates some other way is the site's to finish.
    context.logger.warn(
      `${answer.reason}, so the build was not changed. Run "${answer.step}" where your build runs "nextly migrate", before the app is built: a production start refuses a plugin that was never installed.`
    );
    return;
  }
  await writeFile(file, answer.after);
  context.logger.success(`The build now installs ${pluginName}`);
}

/**
 * Applies the plugin's schema. A database `nextly migrate` has not prepared
 * yet is not a failure: the build migrates and installs it, as the step just
 * added says.
 */
async function applySchema(
  pluginName: string,
  options: ResolvedAddOptions,
  context: CommandContext
): Promise<void> {
  // The database is the one the environment files name, and those are read
  // from the folder the command started in. Run with `--cwd` for another
  // project, they could name a different project's database.
  const environment = environmentFolder();
  const project = resolve(options.cwd ?? process.cwd());
  if (environment !== undefined && resolve(environment) !== project) {
    context.logger.warn(
      `The environment files were read from ${environment}, not from ${project}, so the schema of ${pluginName} was not applied to a database they name. Your build applies it; to apply it now, run "nextly plugins install ${pluginName}" from ${project}.`
    );
    return;
  }
  const { isDatabaseNotMigrated, runPluginInstall } = await import(
    "./plugin-lifecycle-runner"
  );
  try {
    await runPluginInstall(
      pluginName,
      { config: options.config, cwd: options.cwd },
      context
    );
  } catch (error) {
    if (!isDatabaseNotMigrated(error)) throw error;
    context.logger.warn(
      `This database has not been migrated yet, so the schema of ${pluginName} was not applied. Your build applies it; to apply it now, run "nextly migrate", then "nextly plugins install ${pluginName}".`
    );
  }
}

/**
 * Installs every package the plan lists, at the versions it shows, with the
 * project's package manager. A plugin already added and installed is left as
 * it is: nothing is installed again.
 */
async function installStep(
  planned: Planned,
  cwd: string,
  options: ResolvedAddOptions,
  context: CommandContext
): Promise<void> {
  const { plan, read } = planned;
  if (read.install === undefined) return;
  if (
    plan.alreadyAdded !== null &&
    (await findInstalledPackage(cwd, read.name)) !== undefined
  ) {
    return;
  }
  const { logger } = context;
  const companions = plan.packages
    .filter(each => each.name !== read.name)
    // An exact version, or the range the declaration gives where none was
    // read: never the bare name, which would install whatever is newest.
    .map(each => `${each.name}@${each.version}`);
  const specs = [read.install, ...companions];
  const pm = detectPackageManager(cwd);
  const args = buildInstallArgs(pm, specs, options.dev ?? false);
  logger.info(`Installing ${pc.cyan(specs.join(" "))} with ${pc.yellow(pm)}…`);
  const code = await runInstall(pm, args, cwd);
  if (code !== 0) {
    // A failed install is a failed run, so it ends with the shared 1; the
    // package manager's own code is named in the message instead.
    exitWithError(logger, packageInstallFailed(pm, read.install, code));
  }
  logger.success(`Installed ${read.install}`);
}

/** Generates the types and applies the schema. */
async function finish(
  pluginName: string,
  options: ResolvedAddOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  const { runGenerateTypes } = await import("./generate-types");
  await runGenerateTypes(
    { cwd: options.cwd, config: options.config, quiet: options.quiet },
    context
  );
  await applySchema(pluginName, options, context);
  logger.newline();
  logger.success(`Added ${pluginName}.`);
  logger.info(
    `Start your dev server (${pc.yellow("next dev")}) or run your build to see it.`
  );
}

/**
 * Runs `nextly plugins add <given>`: refuses a saved site, reads, checks and
 * plans, prints the plan as text unless `--json` asked for the document, and,
 * without `--plan` or `--dry-run`, applies it.
 */
export async function runAdd(
  given: string,
  options: ResolvedAddOptions,
  context: CommandContext,
  sources: AddSources = {}
): Promise<AddOutcome> {
  const cwd = options.cwd ?? process.cwd();
  // First: a plugin is added in code, so a run aimed at a site reads nothing.
  if (options.site !== undefined) throw pluginAddOnSite(options.site);
  const planOnly = options.plan === true || options.dryRun === true;
  if (options.json === true && !planOnly) throw pluginAddJsonNeedsPlan(given);

  context.logger.header("Add a plugin");
  const planned = await planAdd(given, cwd, options, sources);
  if (options.json !== true) {
    process.stdout.write(`${pluginAddPlanText(planned.plan).join("\n")}\n`);
  }
  if (planOnly) return { plan: planned.plan };

  await installStep(planned, cwd, options, context);
  const name = planned.read.name;
  const registered = await planRegistration(name, cwd, options);
  const pluginName = registered.plugin.name;
  await register(name, registered, cwd, options, context);
  await addBuildStep(pluginName, cwd, context);
  await finish(pluginName, options, context);
  return { plan: planned.plan };
}

/**
 * The refusals that end a run with 2, refused until something named is fixed:
 * a name, a package or a site the command does not add. Anything else is 1.
 */
const REFUSALS: ReadonlySet<string> = new Set([
  "PLUGIN_ADD_ON_SITE",
  "PLUGIN_ADD_JSON_NEEDS_PLAN",
  "PLUGIN_DOES_NOT_FIT",
  "PLUGIN_NAME_UNREADABLE",
  "PLUGIN_NOT_A_NEXTLY_PLUGIN",
  "PLUGIN_NOT_ON_REGISTRY",
  "PLUGIN_SHORT_NAME_UNKNOWN",
]);

/** The exit code a run that failed with `error` ends with. */
function exitCodeOf(error: unknown): 1 | 2 {
  return error instanceof CliError && REFUSALS.has(error.code) ? 2 : 1;
}

/** The action of `nextly plugins add` and `nextly add`, loaded when it runs. */
export async function addAction(
  pkg: string,
  cmdOptions: AddCommandOptions,
  cmd: Command
) {
  const globalOpts: GlobalOptions = cmd.optsWithGlobals();
  const context = createContext(globalOpts);
  const mode = outputModeOf(cmdOptions, process.env);
  const resolved: ResolvedAddOptions = {
    ...cmdOptions,
    json: mode === "json",
    cwd: globalOpts.cwd,
    config: globalOpts.config,
    verbose: globalOpts.verbose,
    quiet: globalOpts.quiet,
  };
  if (mode === "text") {
    try {
      await runAdd(pkg, resolved, context);
    } catch (error) {
      exitWithError(context.logger, error, exitCodeOf(error));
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
        const { plan } = await runAdd(pkg, resolved, context);
        return { exitCode: 0, result: plan };
      } catch (error) {
        return { exitCode: exitCodeOf(error), result: null, errors: [error] };
      }
    },
    renderText: () => {},
  });
  // The document carries any error in the CLI's shape; the run ends with its code.
  await exitRun(exitCode);
}
