/**
 * The sections of the plan built from the package read: companions, the
 * Community tier, the options, the config change, the build step and the
 * dependencies' build scripts, with the hooks `nextly plugins update` passes
 * and the plan a run goes on with.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import satisfies from "semver/functions/satisfies.js";

import { canPrompt } from "../../../domains/schema/migrate/can-prompt";
import { pluginTierOf } from "../../../plugins/catalogue/tier";
import type { PluginSiteFacts } from "../../../plugins/declaration/fits-site";
import { projectPath } from "../../dry-run";
import {
  pluginConfigNotEditable,
  pluginDeclarationInvalid,
  pluginRegistryNotHttps,
} from "../../errors/areas/plugins";
import { buildScriptEdit } from "../plugins-add/build-script";
import {
  manualRegistrationLines,
  pluginRegistrationEdit,
} from "../plugins-add/config-registration";
import type { PluginFitCheck } from "../plugins-add/fit-check";
import {
  findInstalledPackage,
  type PackageManifest,
} from "../plugins-add/installed-package";
import {
  lineDiff,
  type PluginAddPlan,
  type PluginAddPlanBuild,
  type PluginAddPlanConfig,
} from "../plugins-add/plan";
import {
  entryText,
  givenForRun,
  isRequired,
  missingOptionsRefusal,
  readDeclaration,
  type Registration,
} from "../plugins-add/registration";
import {
  newestInRange,
  publisherOf,
  sourceAsked,
  type PluginRegistry,
} from "../plugins-add/registry-read";
import {
  installScriptsOf,
  managerRunsBuildScript,
  type DependencyBuildScript,
} from "../plugins-add/run-install";
import { detectPackageManager } from "../upgrade-packages/package-manager";

import { configFileOf } from "./options";
import type { ResolvedAddOptions } from "./options";
import type { ReadPackage } from "./read-package";

/** `value`'s entries whose value is text, or none where it holds no such map. */
function textEntries(value: unknown): [string, string][] {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string"
  );
}

/**
 * The peers of the plugin the package manager installs of itself: those the
 * plugin requires and the project has in no version it takes, by the package
 * manager's own reading of a range, which leaves prereleases out. Yarn
 * installs none.
 */
async function peersInstalled(
  manifest: PackageManifest,
  cwd: string
): Promise<[string, string][]> {
  if (detectPackageManager(cwd).manager === "yarn") return [];
  const meta = (manifest.peerDependenciesMeta ?? {}) as Record<
    string,
    { optional?: unknown } | undefined
  >;
  const required = textEntries(manifest.peerDependencies).filter(
    ([name]) => meta[name]?.optional !== true
  );
  const installed = await Promise.all(
    required.map(([name]) => findInstalledPackage(cwd, name))
  );
  return required.filter(([, range], at) => {
    const version = installed[at]?.manifest.version;
    return typeof version !== "string" || !satisfies(version, range);
  });
}

/**
 * The plugin's own dependencies, but those its archive carries, which nothing
 * is asked for: the ones it names, or, where it says only that it carries
 * them, each of `dependencies` and none that is optional alone, as npm reads
 * it. One named as optional too is fetched as that entry says.
 */
function dependenciesFetched(manifest: PackageManifest): [string, string][] {
  const dependencies = textEntries(manifest.dependencies);
  const carried = manifest.bundleDependencies ?? manifest.bundledDependencies;
  const named: readonly unknown[] = Array.isArray(carried) ? carried : [];
  const names = carried === true ? dependencies.map(([name]) => name) : named;
  const fetched = new Map([
    ...dependencies,
    ...textEntries(manifest.optionalDependencies),
  ]);
  return [...fetched].filter(([name]) => !names.includes(name));
}

/**
 * Refuses the plan where the install would bring a package for which
 * credentials would travel over plain http (`PluginRegistry.inTheClear`): a
 * companion the declaration names, a dependency of the plugin's own, or a peer
 * the package manager adds. Each may come from another registry than the
 * plugin does, and the package manager reads the same settings and would send
 * them. Each is judged by what is asked for it (`sourceAsked`), and nothing is
 * where nothing is installed (`--skip-install`).
 */
export async function refuseInstallInTheClear(
  check: PluginFitCheck,
  read: ReadPackage,
  cwd: string,
  registry: PluginRegistry
): Promise<void> {
  if (read.install === undefined) return;
  const brought = [
    ...textEntries(
      check.reading.kind === "declared"
        ? check.reading.declaration.companions
        : undefined
    ),
    ...dependenciesFetched(read.manifest),
    ...(await peersInstalled(read.manifest, cwd)),
  ];
  for (const [name, spec] of brought) {
    const source = sourceAsked(name, spec);
    if (source !== undefined && registry.inTheClear(source)) {
      throw pluginRegistryNotHttps(name, registry.addressOf(source));
    }
  }
}

/** Each companion package the declaration names, at the version that would be installed. */
export async function companionsOf(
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
export async function communityOf(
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

/**
 * The value each option is shown with in the plan: as given, or `<name>`
 * where a required one is still to come. An optional one left out is not
 * shown, since nothing is written for it.
 */
function shownOptions(
  registration: Registration,
  given: readonly string[]
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const flag of given) {
    const at = flag.indexOf("=");
    if (at > 0) values[flag.slice(0, at).trim()] = flag.slice(at + 1).trim();
  }
  for (const [name, option] of Object.entries(registration.options)) {
    if (isRequired(option)) values[name] ??= `<${name}>`;
  }
  return values;
}

/**
 * The options a run would settle: checked now, so a value that can't be used
 * is refused before anything is installed. A required one left out is asked
 * for at a terminal, before anything is installed; with no one to ask, the
 * real run refuses it here, and the plan says it would, in the refusal's own
 * words. An optional one left out is named, with the flag that would give it.
 */
function checkOptions(
  name: string,
  registration: Registration,
  options: ResolvedAddOptions,
  planOnly: boolean,
  notes: string[]
): void {
  const given = options.option ?? [];
  const run = givenForRun(name, registration, given);
  const left = Object.keys(registration.options).filter(
    option => !(option in run.values) && !run.missing.includes(option)
  );
  if (left.length > 0) {
    notes.push(
      `Not written unless given, as the plugin can do without them: ${left
        .map(option => `${option} (\`--option ${option}=<value>\`)`)
        .join(", ")}.`
    );
  }
  if (run.missing.length === 0) return;
  if (canPrompt()) {
    notes.push(
      `It asks for ${run.missing.join(", ")} before anything is installed.`
    );
    return;
  }
  const refusal = missingOptionsRefusal(name, registration, given, run);
  if (!planOnly) throw refusal;
  notes.push(`A real run would refuse: ${refusal.what} ${refusal.next}`);
}

/** The config section: the entry and its diff, or why the file is left to the person. */
export async function configSection(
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
  checkOptions(read.name, registration, options, planOnly, notes);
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
export async function buildSection(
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
 * Each dependency the plugin's package names that has a build script, at the
 * version its range resolves to on the registry, and whether the project's
 * package manager runs it. Read only where the plugin itself was read from
 * the registry; a dependency the registry can't answer for is left out.
 */
export async function dependencyBuildScripts(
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
export function pinnedName(given: string, read: ReadPackage): string {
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
