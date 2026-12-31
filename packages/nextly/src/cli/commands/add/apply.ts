/**
 * Applying a plan as one step, and the way back: the registration read
 * from the installed package, the install, the config, the build step, the
 * types, the files it may touch, and what to do next.
 */

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import * as clack from "@clack/prompts";
import pc from "picocolors";

import { canPrompt } from "../../../domains/schema/migrate/can-prompt";
import { BLOCK_MANIFEST_FILENAME } from "../../../plugins/codegen/block-manifest";
import {
  COMPONENT_IMPORT_MAP_FILENAME,
  COMPONENT_PATHS_FILENAME,
} from "../../../plugins/codegen/component-import-map";
import {
  comparePluginPackageDeclaration,
  type PluginDeclarationDifference,
} from "../../../plugins/declaration/compare";
import type { PluginPackageDeclaration } from "../../../plugins/declaration/format";
import { readPluginPackageDeclaration } from "../../../plugins/declaration/read";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import {
  generatedTypesFile,
  generatedZodDir,
} from "../../../shared/lib/generated-output-paths";
import {
  DEFAULT_DB_CONFIG,
  DEFAULT_TYPESCRIPT_CONFIG,
} from "../../../shared/types/config";
import type { CommandContext } from "../../context";
import { projectPath } from "../../dry-run";
import { packageInstallFailed } from "../../errors/areas/commands";
import {
  pluginConfigNotEditable,
  pluginDeclarationDisagrees,
  pluginDeclarationInvalid,
  pluginPackageNotInstalled,
} from "../../errors/areas/plugins";
import { clearConfigCache, loadConfig } from "../../utils/config-loader";
import { answered } from "../../utils/prompt-cancelled";
import { declarationIn } from "../plugins-add/access";
import type { ApprovalWay } from "../plugins-add/access-record";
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
  type StepDone,
} from "../plugins-add/apply";
import { buildScriptEdit } from "../plugins-add/build-script";
import {
  manualRegistrationLines,
  pluginRegistrationEdit,
} from "../plugins-add/config-registration";
import type { SnapshotPaths } from "../plugins-add/file-snapshot";
import { runHealthCheck } from "../plugins-add/health-check";
import {
  findInstalledPackage,
  importEntry,
} from "../plugins-add/installed-package";
import {
  CREATE_MIGRATION_STEP,
  migrationOwed,
} from "../plugins-add/migration-owed";
import {
  differencesFromPlan,
  envAndFileNextSteps,
  type PluginAddApplied,
  type PluginAddPlan,
} from "../plugins-add/plan";
import { pluginRecordFile } from "../plugins-add/project-files";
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
} from "../plugins-add/registration";
import { installRuns, runInstall } from "../plugins-add/run-install";
import {
  detectPackageManager,
  forgetInstallState,
  installArgs,
  yarnKindIn,
} from "../upgrade-packages/package-manager";

import { configFileOf } from "./options";
import type { ResolvedAddOptions } from "./options";
import type { Planned } from "./plan-sections";

/** Asks for an option the plugin needs at the terminal, checking it as it is typed. */
const askInTerminal: AskOption = async (name, option) =>
  answered(
    await clack.text({
      message: `${option.description} (${name})`,
      validate: value => optionProblem(name, option, value ?? ""),
    })
  );

/**
 * The run's options with every required one the plan's declaration asks for
 * and the run left out, asked for at the terminal now, after the plan is
 * approved and before anything is installed, so leaving at the question
 * changes nothing. Each answer is checked as it is typed, and the whole set as
 * the install will settle it. With no one to ask, or under `--json`, the
 * options are as given: the plan refused a required one left out already.
 */
export async function askOptionsFirst(
  planned: Planned,
  options: ResolvedAddOptions
): Promise<ResolvedAddOptions> {
  if (!canPrompt() || options.json === true) return options;
  const declared = readDeclaration(planned.read.manifest);
  if (declared.kind !== "declared") return options;
  const values = await settleOptions(
    planned.read.name,
    declared.registration,
    options.option ?? [],
    askInTerminal
  );
  return {
    ...options,
    option: Object.entries(values).map(([name, value]) => `${name}=${value}`),
  };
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
 * Whether `difference` is only that the definition provides a capability its
 * manifest does not say, where the manifest leaves `provides` out altogether.
 * Plugin versions published before manifests named `provides` say nothing of
 * it, so the install lets that silence through; a manifest that does name
 * `provides` is held to the definition both ways, and the plugin's own
 * declaration test holds every version to it.
 */
function providesUnsaid(
  difference: PluginDeclarationDifference,
  declaration: PluginPackageDeclaration
): boolean {
  return difference.kind === "provides" && declaration.provides === undefined;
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
  // Asked at a terminal only: under `--json` nothing is asked. A run that
  // asked before the install (`askOptionsFirst`) has every required one by
  // now; this asks only for one the installed package's declaration adds.
  const ask = canPrompt() && options.json !== true ? askInTerminal : undefined;
  const values = await settleOptions(
    name,
    registration,
    options.option ?? [],
    ask
  );
  const plugin = await pluginFrom(name, exports, registration, values);
  const reading = readPluginPackageDeclaration(found.manifest);
  if (reading.kind === "declared") {
    const differences = comparePluginPackageDeclaration(
      reading.declaration,
      plugin as PluginDefinition
    ).filter(
      difference =>
        !reachesLessThanDeclared(difference) &&
        !providesUnsaid(difference, reading.declaration)
    );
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
): Promise<PluginDefinition> {
  clearConfigCache();
  try {
    const { config } = await loadConfig({ configPath: options.config, cwd });
    const listed = (config.plugins ?? []).find(
      each => each.name === pluginName
    );
    if (listed === undefined) {
      throw pluginConfigNotEditable(
        `The config loads, and does not register ${pluginName}`,
        [],
        pluginName
      );
    }
    return listed;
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
  const { runGenerateTypes } = await import("../generate-types");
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

/**
 * What to do next once the plugin is added, in order: the env vars and files
 * still the person's, then start the site. Where the build refuses until a
 * migration file holds the change (`migrationOwed`), that file before a build:
 * a development start makes the tables itself. A plugin the config holds
 * switched off shows nothing yet: what is left once it is on comes instead.
 */
async function nextSteps(
  plan: PluginAddPlan,
  options: ResolvedAddOptions,
  context: CommandContext,
  switchedOff: string | undefined
): Promise<string[]> {
  const owed = await migrationOwed(options, context.logger);
  const see = owed
    ? "Start your dev server (next dev) to see it."
    : "Start your dev server (next dev) or run your build to see it.";
  return [
    ...envAndFileNextSteps(plan),
    switchedOff ?? see,
    ...(owed ? [CREATE_MIGRATION_STEP] : []),
  ];
}

/** What is left of a plugin added switched off, by whether an install of it finished before. */
function switchedOffStep(
  pluginName: string,
  health: PluginAddApplied["health"]
): string {
  const installed = health.some(
    each => each.check === "recorded-installed" && each.outcome === "passed"
  );
  return installed
    ? "It is switched off here. Switch it on in nextly.config.ts, then start your dev server (next dev) to see it."
    : `It is switched off here. Once it is on, finish with "nextly plugins install ${pluginName}".`;
}

/**
 * How the plugin is removed again: its database part with `nextly plugins
 * uninstall`, then its entry, its build step and its package.
 */
function removeCommand(pluginName: string, packageName: string, cwd: string) {
  const pm = detectPackageManager(cwd).manager;
  return `nextly plugins uninstall ${pluginName}, then take it out of nextly.config.ts and the build script, and run "${pm} remove ${packageName}"`;
}

/**
 * Applies the plan as one step (`applyPlan`), with the steps in their order,
 * and answers what was done, its differences from the plan, what to do next
 * and how to remove it again.
 */
export async function apply(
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
  let switchedOff = false;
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
      {
        step: "load",
        run: async () => {
          const listed = await loadsWithPlugin(pluginName(), cwd, options);
          switchedOff = listed.enabled === false;
          return {
            outcome: "done",
            detail: `the config loads with ${pluginName()}`,
          };
        },
      },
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
    next: done
      ? await nextSteps(
          planned.plan,
          options,
          context,
          switchedOff
            ? switchedOffStep(pluginName(), outcome.applied.health)
            : undefined
        )
      : [],
    remove: done ? removeCommand(pluginName(), name, cwd) : null,
  };
  return { applied, exitCode: outcome.exitCode, error: outcome.error };
}
