/**
 * `nextly plugins update <name>` (or `--all`): moves a plugin the project has
 * added to a newer version, through the same plan and the same apply as
 * `nextly plugins add`, with the same way back.
 *
 * 1. A run aimed at a saved site is refused first: plugins change in code.
 * 2. An Official plugin moves only with Nextly: the command says so, gives
 *    `nextly upgrade`, and changes nothing.
 * 3. The version the project has is read from its installed package. A Labs
 *    plugin the catalogue marks graduated moves to its Official package;
 *    any other plugin to the newest version that fits the site, or the
 *    version asked for (`<name>@<version>`). None newer that fits: nothing to
 *    do, and a newer one that doesn't fit is named with its reasons.
 * 4. The plan is the add's plan for the newer version (its fit checked
 *    before anything is installed), narrowed to what changes: the versions,
 *    the config where it moves, new env vars and files, new tables with
 *    their migrations and a backup first, commands, and the access the newer
 *    version asks for that the approved record (`nextly.plugins.json`) does
 *    not hold. New access is asked about again at a terminal; `--yes` does
 *    not approve it, and with no terminal or under `--json` the run is
 *    refused with nothing changed.
 * 5. Once approved, it is applied as one step with the add's way back: a
 *    copy of every file it may touch, the newer version installed and its
 *    access checked against what was approved, then the add's own apply
 *    (`nextly plugins add --skip-install`) in a process of its own, from the
 *    declaration check to the new version's migrations and the health check.
 *    A process keeps a plugin's code once loaded, and this one loaded the
 *    older version with the config, so only a new process runs the newer
 *    one. A failure or a stop anywhere puts every project file back and
 *    installs again from the restored lockfile, so the site keeps the
 *    version it had.
 *
 * A graduation keeps the plugin's data by keeping the plugin: the Official
 * package registers the plugin under the name the site already has for it,
 * so its tables, rows and migrations stay its own.
 *
 * @module cli/commands/plugins-update
 *
 * @example
 * ```bash
 * nextly plugins update @acme/notes              # the plan, then one question
 * nextly plugins update @acme/notes --plan --json
 * nextly plugins update @acme/notes@2.0.0 --yes
 * nextly plugins update --all
 * ```
 */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import * as clack from "@clack/prompts";
import type { Command } from "commander";

import {
  canPrompt,
  setNonInteractive,
} from "../../domains/schema/migrate/can-prompt";
import { NextlyError } from "../../errors/nextly-error";
import {
  PLUGIN_CATALOGUE,
  type PluginCatalogueEntry,
} from "../../plugins/catalogue/catalogue";
import { resolvePluginName } from "../../plugins/catalogue/resolve";
import { pluginTierOf } from "../../plugins/catalogue/tier";
import { getCoreVersion } from "../../plugins/core-version";
import type { PluginSiteFacts } from "../../plugins/declaration/fits-site";
import type { PluginPackageDeclaration } from "../../plugins/declaration/format";
import { readPluginPackageDeclaration } from "../../plugins/declaration/read";
import { DEFAULT_TIMEOUT_SECONDS } from "../../plugins/runtime/outbound-timeout";
import { shellWord } from "../../shared/lib/shell-word";
import type { CommandContext } from "../context";
import { exitWithError } from "../errors";
import type { CliErrorCode } from "../errors";
import {
  pluginAddNeedsConsent,
  pluginAddOnSite,
  pluginDeclarationInvalid,
  pluginNameUnreadable,
  pluginNotOnRegistry,
  pluginRegistryNotHttps,
  pluginRegistryUnreachable,
  pluginShortNameUnknown,
} from "../errors/areas/plugins";
import {
  pluginNotAdded,
  pluginUpdateFailed,
  pluginUpdateLabsStillRequired,
  pluginUpdateNeedsApproval,
  pluginUpdateNewAccess,
  updateTargetUnclear,
} from "../errors/areas/plugins-update";
import { CliError } from "../errors/cli-error";
import type { OutputMode } from "../render/output-mode";
import { runRendered } from "../render/run-rendered";
import { exitRun } from "../usage-data/exit";
import { environmentDialect } from "../utils/adapter";
import { answered } from "../utils/prompt-cancelled";

import {
  actionOptions,
  exitCodeOf,
  installedPackages,
  installStep,
  planAdd,
  projectSite,
  reinstall,
  repeatedFlags,
  touchedPaths,
  type AddSources,
  type Planned,
  type ResolvedAddOptions,
} from "./add";
import { accessDifferences, type DeclaredAccess } from "./plugins-add/access";
import {
  approvalWay,
  readAccessRecords,
  writeAccessRecord,
  type ApprovalWay,
  type PluginAccessRecord,
} from "./plugins-add/access-record";
import {
  ApplyStopped,
  applyPlan,
  checkInstalledAccess,
  reinstallFailedReason,
  type ApplyOutcome,
} from "./plugins-add/apply";
import {
  isNextlyPluginManifest,
  PLUGIN_KEYWORD,
} from "./plugins-add/fit-check";
import {
  findInstalledPackage,
  type PackageManifest,
} from "./plugins-add/installed-package";
import {
  OPTIONS_ON_STDIN,
  optionsDocument,
} from "./plugins-add/options-from-parent";
import {
  PLUGIN_ADD_APPLY_STEPS,
  pluginAddResultText,
  type PluginAddApplied,
  type PluginAddPlan,
  pluginUpdateChanges,
  pluginUpdatePlan,
  pluginUpdatePlanText,
  type PluginUpdatePlan,
} from "./plugins-add/plan";
import { pluginRecordFile } from "./plugins-add/project-files";
import { readDeclaration } from "./plugins-add/registration";
import {
  pluginRegistry,
  type PluginRegistry,
  type RegistryPackage,
} from "./plugins-add/registry-read";
import {
  chooseVersion,
  consumersOf,
  type Consumer,
} from "./plugins-update/choose-version";
import {
  configFileOf,
  exportNameOf,
  graduationConfig,
  moveImport,
  refuseLabsInNextConfig,
  takeOut,
  type Graduation,
} from "./plugins-update/graduation";
import {
  importedPackages,
  type ConfigImports,
} from "./plugins-update/import-walk";
import {
  listedOptionsIn,
  optionsToCheckWith,
} from "./plugins-update/listed-options";
import { inItsOwnProcess, type OwnRun } from "./plugins-update/own-process";
import { SECTIONS } from "./upgrade-packages/project-packages";

export interface UpdateCommandOptions {
  /** Update every plugin the project has added. @default false */
  all?: boolean;
  /** Show the plan and change nothing, as `--plan` does. @default false */
  dryRun?: boolean;
  /** Show the plan and change nothing. @default false */
  plan?: boolean;
  /** Give the plan, and what was applied, as one JSON document. @default false */
  json?: boolean;
  /** A saved site the command was aimed at, which it refuses. */
  site?: string;
  /** Apply the plan without asking; needed with no terminal or with `--json`. @default false */
  yes?: boolean;
}

type ResolvedUpdateOptions = UpdateCommandOptions & ResolvedAddOptions;

/**
 * What the command reads the world through, so a test can stand in for the
 * registry, the site and the catalogue that marks a Labs plugin graduated.
 */
export interface UpdateSources extends AddSources {
  catalogue?: readonly PluginCatalogueEntry[];
}

/** The command every Official plugin moves with. */
const NEXTLY_UPGRADE_COMMAND = "nextly upgrade";

/**
 * What the update did with one plugin: an Official one moves with Nextly;
 * one at its newest fitting version is up to date, with a newer one that
 * doesn't fit named; any other has a plan, shown, applied or not.
 */
export type PluginUpdateEntry =
  | {
      package: string;
      outcome: "moves-with-nextly";
      /** The command that updates Nextly and its Official plugins together. */
      upgrade: string;
    }
  | {
      package: string;
      outcome: "up-to-date";
      version: string;
      /** The newest version that is newer and does not fit, and why. */
      newer: { version: string; reasons: string[] } | null;
    }
  | {
      package: string;
      /**
       * `planned`: shown only (`--plan`); `not-applied`: the person said No;
       * `refused`: nobody approved it; `applied` or `failed`: the apply ran.
       */
      outcome: "planned" | "not-applied" | "refused" | "applied" | "failed";
      plan: PluginUpdatePlan;
    };

/** @experimental The result of `nextly.plugins.update/1`: one entry a plugin, in the order updated. */
export interface PluginUpdateResult {
  plugins: PluginUpdateEntry[];
}

/** What a run produced, and the exit code it ends with, with the error that ended it. */
export interface UpdateOutcome {
  result: PluginUpdateResult;
  exitCode: number;
  error?: CliError;
}

/** The refusals of an update that end a run with 2, beside the add's own. */
const UPDATE_REFUSALS: ReadonlySet<string> = new Set([
  "PLUGIN_NOT_ADDED",
  "PLUGIN_UPDATE_TARGET_UNCLEAR",
  "PLUGIN_UPDATE_NEEDS_APPROVAL",
  "PLUGIN_UPDATE_NEW_ACCESS",
  "PLUGIN_UPDATE_NEXT_CONFIG_IMPORTS_LABS",
  "PLUGIN_UPDATE_LABS_STILL_REQUIRED",
  "PLUGIN_UPDATE_OPTION_NOT_SET",
]);

/** The exit code a run that ended with `error` ends with: 2 for a refusal, else 1. */
function updateExitCodeOf(error: unknown): 1 | 2 {
  return error instanceof CliError && UPDATE_REFUSALS.has(error.code)
    ? 2
    : exitCodeOf(error);
}

// ── What to update, and to what ────────────────────────────────────────────

/** A plugin named for the update: its package, and the version asked for. */
interface UpdateTarget {
  package: string;
  wanted?: string;
}

/** Reads the name given: a short name through the catalogue, or a package by its full name. */
function targetOf(given: string): UpdateTarget {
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
      return { package: resolved.entry.package, wanted: resolved.version };
    case "package":
      return { package: resolved.name, wanted: resolved.version };
    case "location":
      // A plugin is updated by the name it was added under.
      throw pluginNotAdded(given);
  }
}

/**
 * Every package the project's package.json lists, its dev and optional
 * dependencies included, as `nextly upgrade` finds them. An optional one
 * that is not installed is left out by the installed check after.
 */
async function listedPackages(cwd: string): Promise<string[]> {
  const manifest = await readFile(join(cwd, "package.json"), "utf8")
    .then(text => JSON.parse(text) as Record<string, unknown>)
    .catch((): Record<string, unknown> => ({}));
  return SECTIONS.flatMap(field => {
    const deps = manifest[field];
    return typeof deps === "object" && deps !== null ? Object.keys(deps) : [];
  });
}

/** The package as the project has it: its manifest, installed and listed in package.json. */
async function addedPackage(
  cwd: string,
  name: string
): Promise<{ version: string; manifest: PackageManifest } | undefined> {
  if (!(await listedPackages(cwd)).includes(name)) return undefined;
  const installed = await findInstalledPackage(cwd, name);
  const version = installed?.manifest.version;
  return installed === undefined || typeof version !== "string"
    ? undefined
    : { version, manifest: installed.manifest };
}

/** The package as the registry has it, or the refusal when it can't be read. */
async function registryPackage(
  registry: PluginRegistry,
  name: string
): Promise<RegistryPackage> {
  const answer = await registry.read(name);
  if (answer.kind === "missing") throw pluginNotOnRegistry(name);
  if (answer.kind === "not-https") {
    throw pluginRegistryNotHttps(name, registry.addressOf(name));
  }
  if (answer.kind === "unreachable") {
    throw pluginRegistryUnreachable(
      name,
      registry.addressOf(name),
      answer.reason
    );
  }
  return answer.found;
}

/** The declaration a manifest carries, or nothing where it declares none. */
function declarationOf(
  manifest: PackageManifest
): PluginPackageDeclaration | undefined {
  const reading = readPluginPackageDeclaration(manifest);
  return reading.kind === "declared" ? reading.declaration : undefined;
}

// ── What access is new ─────────────────────────────────────────────────────

/** The access a record approved, as a declaration names it; nothing where none was recorded. */
function approvedDeclaration(
  approved: PluginAccessRecord["declared"] | undefined
): DeclaredAccess | undefined {
  if (approved === undefined || approved === null) return undefined;
  return {
    // Written from the declaration the plan was made from, so it reads as one.
    access: (approved.access ??
      undefined) as PluginPackageDeclaration["access"],
    admin: { pages: approved.adminPages.map(path => ({ path })) },
  };
}

/** What `accessDifferences` says a declaration also may access, and no longer may. */
const ALSO = "it also ";
const NO_LONGER = "it no longer ";

/**
 * The access `after` declares that the approved record does not hold, in
 * the plan's words, as the add compares two declarations: with no record,
 * everything `after` may access is new. What it no longer may access is not
 * new access. The time limit is compared on its own, since the add names it
 * only where nothing else differs, as the fetch applies it (the default
 * where none is declared): a longer one is new, a shorter one not.
 * Any other difference the add can only show as the whole access is new.
 */
export function accessBeyond(
  approved: PluginAccessRecord["declared"] | undefined,
  after: DeclaredAccess | undefined
): string[] {
  const before = approvedDeclaration(approved);
  const differences = accessDifferences(before, after);
  const also = differences
    .filter(difference => difference.startsWith(ALSO))
    .map(difference => difference.slice(ALSO.length));
  const was = effectiveLimit(before);
  const now = effectiveLimit(after);
  // Where nothing was approved, only a limit the newer version declares is
  // named: the default that comes with a new host is part of calling it.
  const declaredNow = after?.access?.timeoutSeconds !== undefined;
  const longer =
    now !== undefined && (was === undefined ? declaredNow : now > was)
      ? [`may run for up to ${now} seconds`]
      : [];
  // The add's whole-access line, for a difference in no word it names.
  const otherwise = differences.filter(
    difference =>
      !difference.startsWith(ALSO) && !difference.startsWith(NO_LONGER)
  );
  const sameLimit =
    before?.access?.timeoutSeconds === after?.access?.timeoutSeconds;
  return [...also, ...longer, ...(sameLimit ? otherwise : [])];
}

/**
 * How long a plugin's outbound requests may run, as its fetch is given:
 * the limit it declares, or the default where it calls any host without
 * one; nothing for one that calls no host.
 */
function effectiveLimit(
  declared: DeclaredAccess | undefined
): number | undefined {
  const access = declared?.access;
  return (
    access?.timeoutSeconds ??
    ((access?.outbound?.length ?? 0) > 0 ? DEFAULT_TIMEOUT_SECONDS : undefined)
  );
}

/**
 * Refuses the installed package where its declaration can't be read: a
 * format this Nextly does not know, or one that does not parse. The add's
 * apply loads the config, and with it the package's code, before it reads
 * the declaration itself, so this is read here, from package.json, first.
 */
async function checkInstalledDeclaration(
  cwd: string,
  name: string
): Promise<void> {
  const installed = await findInstalledPackage(cwd, name);
  if (installed === undefined) return;
  const declared = readDeclaration(installed.manifest);
  if (declared.kind === "invalid") {
    throw pluginDeclarationInvalid(name, declared.problem);
  }
}

// ── Planning, approving and applying one plugin ────────────────────────────

/** The command that applies the update without a question, as the person ran it plus `--yes`. */
function updateCommand(target: string, options: ResolvedUpdateOptions): string {
  return [
    "nextly plugins update",
    shellWord(target, "plugin"),
    ...repeatedFlags(options),
    ...(options.json ? ["--json"] : []),
    "--yes",
  ].join(" ");
}

/** The plan of one plugin's update, and what applying it needs. */
interface UpdatePlanned {
  planned: Planned;
  plan: PluginUpdatePlan;
  graduation: Graduation | undefined;
  /** The access the record approved, null for a package that declared none, or undefined where none was recorded. */
  approved: PluginAccessRecord["declared"] | undefined;
  /** The options the newer version is checked with, as its entry in the config gives them. */
  options: string[];
}

/** What one plugin comes to before a plan: nothing to do, or the plan. */
type UpdateStep =
  | { kind: "done"; entry: PluginUpdateEntry }
  | { kind: "plan"; planned: UpdatePlanned };

/** Where one plugin's update goes: nowhere, or the package to plan, with a graduation's move. */
type UpdateTo =
  | { kind: "done"; entry: PluginUpdateEntry }
  | { kind: "to"; given: string; graduation?: Graduation };

/**
 * Where `target`, added at `added`, moves to: a Labs plugin the catalogue
 * marks graduated to its Official package, at the version of the site's
 * Nextly as `nextly plugins add` installs one; any other to the version
 * asked for or the newest newer one that fits, or nowhere.
 */
async function updateTo(
  target: UpdateTarget,
  added: { version: string; manifest: PackageManifest },
  site: PluginSiteFacts & { consumers: readonly Consumer[] },
  registry: PluginRegistry,
  catalogue: readonly PluginCatalogueEntry[]
): Promise<UpdateTo> {
  const graduatedTo = catalogue.find(
    entry => entry.package === target.package
  )?.graduatedTo;
  if (graduatedTo !== undefined) {
    return {
      kind: "to",
      given: graduatedTo,
      graduation: {
        from: target.package,
        to: graduatedTo,
        fromExport: exportNameOf(added.manifest),
        toExport: undefined,
      },
    };
  }
  const found = await registryPackage(registry, target.package);
  const chosen = chooseVersion({
    found,
    from: added.version,
    wanted: target.wanted,
    site,
    consumers: site.consumers,
  });
  if (chosen.kind === "to" && chosen.version !== added.version) {
    return { kind: "to", given: `${target.package}@${chosen.version}` };
  }
  return {
    kind: "done",
    entry: {
      package: target.package,
      outcome: "up-to-date",
      version: added.version,
      newer: chosen.kind === "none" ? chosen.newer : null,
    },
  };
}

/**
 * The update's plan from the add's plan of the newer version: what changes
 * from the version the site has, a graduation's config move, and the env
 * vars and files to apply, narrowed to the ones the update adds.
 */
async function updatePlanned(
  planned: Planned,
  added: { version: string; manifest: PackageManifest },
  from: string,
  graduation: Graduation | undefined,
  cwd: string,
  options: ResolvedUpdateOptions
): Promise<UpdatePlanned> {
  const after = declarationOf(planned.read.manifest);
  // What was approved for the plugin the site has, recorded beside the config.
  const approved = (
    await readAccessRecords(pluginRecordFile(cwd, configFileOf(cwd, options)))
  )[from]?.declared;
  const changes = pluginUpdateChanges({
    kind: graduation === undefined ? "version" : "graduation",
    from: { package: from, version: added.version },
    to: { package: planned.read.name, version: planned.read.version ?? null },
    before: declarationOf(added.manifest),
    after,
    newAccess: accessBeyond(approved, after),
  });
  const moved =
    graduation === undefined
      ? undefined
      : { ...graduation, toExport: exportNameOf(planned.read.manifest) };
  const plan = pluginUpdatePlan(
    moved === undefined
      ? planned.plan
      : {
          ...planned.plan,
          config: await graduationConfig(moved, cwd, options),
        },
    changes
  );
  return {
    planned: { ...planned, plan },
    plan,
    graduation: moved,
    approved,
    options: [],
  };
}

/**
 * Reads, checks and plans one plugin's update, refusing before anything
 * changes: an Official plugin and a plugin with nothing newer that fits end
 * here with nothing to do.
 */
async function planUpdate(
  target: UpdateTarget,
  cwd: string,
  options: ResolvedUpdateOptions,
  sources: UpdateSources
): Promise<UpdateStep> {
  if (pluginTierOf(target.package) === "official") {
    return {
      kind: "done",
      entry: {
        package: target.package,
        outcome: "moves-with-nextly",
        upgrade: NEXTLY_UPGRADE_COMMAND,
      },
    };
  }
  const added = await addedPackage(cwd, target.package);
  if (added === undefined) throw pluginNotAdded(target.package);
  const read = await (
    sources.site ?? (() => installedSiteFacts(cwd, configFileOf(cwd, options)))
  )();
  // The version is chosen against the site as the project has it; the add's
  // plan reads the same facts as read, so its own notes say what was left
  // unchecked, such as a database named by another folder's files.
  const site = await projectSite(read, cwd, []);
  const registry = sources.registry ?? pluginRegistry({ cwd });
  // The other plugins of the site that need this one, each with its range.
  const consumers = await consumersOf(cwd, site, target.package);
  const to = await updateTo(
    target,
    added,
    { ...site, consumers },
    registry,
    sources.catalogue ?? PLUGIN_CATALOGUE
  );
  if (to.kind === "done") return to;
  // A graduation takes the Labs package out, so a Next.js config that still
  // loads it is changed by the person first, before anything is read or
  // installed.
  if (to.graduation !== undefined) {
    // A plugin that can't run without the Labs package stops the move too:
    // the package is taken out, and that plugin's start would refuse.
    const needing = consumers.filter(each => each.kind === "requires");
    if (needing.length > 0) {
      throw pluginUpdateLabsStillRequired({
        from: to.graduation.from,
        to: to.graduation.to,
        by: needing.map(each => `${each.name} (${each.range})`),
      });
    }
    await refuseLabsInNextConfig(cwd, to.graduation);
  }
  // The newer version is checked with the options the plugin's entry in the
  // config gives, which the update keeps as it is.
  const file = configFileOf(cwd, options);
  const listed = await listedOptionsIn({
    file,
    packageName: target.package,
    exportName: exportNameOf(added.manifest),
  });
  let checkedWith: string[] = [];
  const planned = await planAdd(
    to.given,
    cwd,
    options,
    { ...sources, registry, site: () => Promise.resolve(read) },
    {
      update: true,
      applyCommand: pinned =>
        updateCommand(
          to.graduation === undefined ? pinned : target.package,
          options
        ),
      options: manifest => {
        checkedWith = optionsToCheckWith({
          listed,
          manifest,
          cwd,
          file,
          name: target.package,
        });
        return checkedWith;
      },
    }
  );
  return {
    kind: "plan",
    planned: {
      ...(await updatePlanned(
        planned,
        added,
        target.package,
        to.graduation,
        cwd,
        options
      )),
      options: checkedWith,
    },
  };
}

/**
 * Whether the person at a terminal approves the access the newer version
 * asks for beyond the record, and the update with it; with no one to ask,
 * the run is refused.
 */
async function approvedNewAccess(
  update: PluginUpdatePlan["update"],
  ask: boolean,
  options: ResolvedUpdateOptions
): Promise<boolean> {
  if (!ask) {
    throw pluginUpdateNewAccess(
      update.from.package,
      update.to.version ?? "",
      update.access.added,
      options.json === true ? "json" : "no-terminal"
    );
  }
  const answer = await answered(
    await clack.confirm({
      message: `Approve the new access and apply this update? ${update.to.package} ${update.to.version ?? ""} would now ${update.access.added.join("; ")}.`,
      initialValue: false,
    })
  );
  return answer === true;
}

/**
 * Whether the person approves the update: `--yes` does; at a terminal it is
 * asked once, with No the default for a Community package; with no terminal,
 * or under `--json`, nothing is asked and the run is refused.
 */
async function approvedUpdate(
  plan: PluginUpdatePlan,
  options: ResolvedUpdateOptions
): Promise<boolean> {
  const { update } = plan;
  const ask = options.json !== true && canPrompt();
  // Access the record does not hold is asked about again, `--yes` or not:
  // only a person at a terminal approves it.
  if (update.access.added.length > 0) {
    return approvedNewAccess(update, ask, options);
  }
  if (options.yes === true) return true;
  if (!ask) {
    throw pluginUpdateNeedsApproval(
      update.from.package,
      plan.applyCommand ?? updateCommand(update.from.package, options),
      options.json === true ? "json" : "no-terminal"
    );
  }
  const answer = await answered(
    await clack.confirm({
      message: "Apply this update?",
      initialValue: plan.tier !== "community",
    })
  );
  return answer === true;
}

/** The flags a run in its own process repeats: the project and the config. */
function projectFlags(options: ResolvedUpdateOptions): string[] {
  const cwd = resolve(options.cwd ?? process.cwd());
  return [
    "--cwd",
    cwd,
    ...(options.config === undefined
      ? []
      : ["--config", resolve(cwd, options.config)]),
  ];
}

/**
 * Runs `nextly plugins add <name> --skip-install --yes --json` in a process
 * of its own, on the package now installed: the add's own apply, from the
 * declaration checked against the plugin's definition to the health check,
 * with the newer version's code and migrations.
 */
function addInItsOwnProcess(
  name: string,
  options: ResolvedUpdateOptions,
  pluginOptions: readonly string[]
): Promise<OwnRun<PluginAddPlan>> {
  return inItsOwnProcess(
    [
      "plugins",
      "add",
      name,
      "--skip-install",
      "--yes",
      "--json",
      ...projectFlags(options),
    ],
    true,
    // The options go on its standard input, never its command line, which
    // any process on the machine can read.
    {
      input: optionsDocument(pluginOptions),
      env: { [OPTIONS_ON_STDIN]: "1" },
    }
  );
}

/** Whether `node_modules` was installed again after a failure: ran, could not be, or was not needed. */
type PackagesBack = "ran" | "failed" | "not-needed";

/** Every step in the add's order: this process's where it ran one, else the add's. */
function inStepOrder(
  ours: PluginAddApplied["steps"],
  theirs: PluginAddApplied["steps"]
): PluginAddApplied["steps"] {
  return PLUGIN_ADD_APPLY_STEPS.flatMap(step => {
    const here = ours.filter(each => each.step === step);
    return here.length > 0 ? here : theirs.filter(each => each.step === step);
  });
}

/**
 * Why the update failed: the add's reason where it gave one, with what to do
 * where `node_modules` could not be installed again; else this process's.
 */
function failedReason(
  ours: string | null,
  theirs: string | null,
  packagesBack: PackagesBack
): string | null {
  if (theirs === null) return ours;
  return packagesBack === "failed" ? reinstallFailedReason(theirs) : theirs;
}

/**
 * What the update did, in the add's steps: the install and a graduation's
 * config move as this process made them, every other step as the add in its
 * own process ran it, and how that run ended. Its reason is the add's, with
 * what to do where this process could not install `node_modules` again.
 */
function mergedApplied(
  outcome: ApplyOutcome["applied"],
  run: OwnRun<PluginAddPlan> | undefined,
  graduation: Graduation | undefined,
  packagesBack: PackagesBack
): PluginAddApplied {
  const ours = new Set<string>(
    graduation === undefined ? ["install"] : ["install", "config"]
  );
  const theirs = run?.result?.applied;
  const steps = outcome.steps.map(each =>
    ours.has(each.step) || theirs === undefined
      ? each
      : (theirs.steps.find(step => step.step === each.step) ?? each)
  );
  if (theirs === undefined || outcome.failedStep === "install") {
    return { ...outcome, steps, differences: [], next: [], remove: null };
  }
  const done = outcome.status === "done";
  return {
    ...outcome,
    steps: inStepOrder(steps, theirs.steps),
    failedStep: done ? null : (theirs.failedStep ?? outcome.failedStep),
    reason: done
      ? null
      : failedReason(outcome.reason, theirs.reason, packagesBack),
    health: theirs.health,
    differences: theirs.differences,
    next: theirs.next,
    remove: theirs.remove,
  };
}

/**
 * Records how the person approved the update in the access record the add's
 * apply wrote for `name`, which ran with `--yes` in a process of its own.
 */
async function recordApprovalWay(
  file: string,
  name: string,
  how: ApprovalWay
): Promise<void> {
  const record = (await readAccessRecords(file))[name];
  if (record === undefined) return;
  await writeAccessRecord(file, name, {
    ...record,
    approvedBy: { ...record.approvedBy, how },
  });
}

/** How the failure's error words where `node_modules` stands. */
const PACKAGES_BACK: Readonly<
  Record<PackagesBack, "reinstalled" | "not-reinstalled" | "not-needed">
> = {
  ran: "reinstalled",
  failed: "not-reinstalled",
  "not-needed": "not-needed",
};

/**
 * Applies an approved update as one step, with the add's way back: the copy
 * of every file it may touch, the newer version installed (a graduation's
 * Labs package taken out) and its access checked against what was approved,
 * a graduation's import moved, then the add's own apply in a process of its
 * own. A failure or a stop anywhere puts every file back and installs again
 * from the restored lockfile.
 */
async function applyUpdate(
  update: UpdatePlanned,
  cwd: string,
  options: ResolvedUpdateOptions,
  context: CommandContext,
  how: ApprovalWay
): Promise<{
  entry: PluginUpdateEntry;
  exitCode: number;
  error?: CliError;
  /** What the person does by hand where a stopped run could not put node_modules back. */
  recovery?: string[];
}> {
  const { planned, plan, graduation } = update;
  const ran = { install: false };
  let run: OwnRun<PluginAddPlan> | undefined;
  // Set by the way back, inside the apply; read once it has ended.
  let packagesBack = "not-needed" as PackagesBack;
  const outcome = await applyPlan({
    cwd,
    touches: await touchedPaths(cwd, options, plan),
    steps: [
      {
        step: "install",
        run: async () => {
          const done = await installStep(
            planned,
            cwd,
            options,
            context,
            ran,
            true
          );
          if (graduation !== undefined)
            await takeOut(graduation.from, cwd, ran);
          // The installed package must declare the access the plan showed,
          // checked from its package.json before any of its code is loaded.
          await checkInstalledAccess({
            cwd,
            packageName: planned.read.name,
            planned: declarationOf(planned.read.manifest),
          });
          await checkInstalledDeclaration(cwd, planned.read.name);
          return done;
        },
      },
      ...(graduation === undefined
        ? []
        : [
            {
              step: "config" as const,
              run: () => moveImport(graduation, cwd, options),
            },
          ]),
      {
        step: "declaration",
        run: async () => {
          run = await addInItsOwnProcess(
            planned.read.name,
            options,
            update.options
          );
          if (run.stopped || run.exitCode === 130) throw new ApplyStopped();
          if (run.exitCode !== 0) {
            throw NextlyError.conflict({
              reason: "state",
              message:
                run.result?.applied?.reason ??
                run.problem?.message ??
                `It ended with exit code ${run.exitCode}.`,
            });
          }
          // The add's apply ran with --yes; the record says how the person
          // approved this update.
          await recordApprovalWay(
            pluginRecordFile(cwd, configFileOf(cwd, options)),
            planned.read.name,
            how
          );
          return { outcome: "done" };
        },
      },
    ],
    reinstall: async () => {
      packagesBack = ran.install ? await reinstall(cwd, context) : "not-needed";
      return packagesBack;
    },
    installedPackages: () => installedPackages(plan, cwd),
  });
  const applied = mergedApplied(outcome.applied, run, graduation, packagesBack);
  const done = { ...plan, applied };
  if (applied.status === "done") {
    return {
      entry: {
        package: plan.update.from.package,
        outcome: "applied",
        plan: done,
      },
      exitCode: 0,
    };
  }
  // A refusal in the CLI's shape keeps its own code, after the result said
  // what was put back; any other failure is the update's.
  const failed =
    outcome.error instanceof CliError
      ? outcome.error
      : pluginUpdateFailed({
          name: plan.update.from.package,
          from: plan.update.from.version,
          step: applied.failedStep ?? "install",
          reason: applied.reason ?? "it did not finish",
          restored: applied.restored,
          packages: PACKAGES_BACK[packagesBack],
        });
  const stopped = outcome.exitCode === 130;
  return {
    entry: { package: plan.update.from.package, outcome: "failed", plan: done },
    exitCode: stopped ? 130 : updateExitCodeOf(failed),
    error: failed,
    // A stopped run prints no error, so the step it leaves the person, where
    // node_modules could not be installed again, is said on its own.
    ...(stopped && packagesBack === "failed"
      ? { recovery: [reinstallFailedReason("").trim()] }
      : {}),
  };
}

/** The lines a person reads for a plugin that needs no plan. */
function doneLines(entry: PluginUpdateEntry): string[] {
  switch (entry.outcome) {
    case "moves-with-nextly":
      return [
        `${entry.package} is an Official plugin: it moves with Nextly, never on its own.`,
        `To update Nextly and its Official plugins together, run: ${entry.upgrade}`,
        "Nothing was changed.",
      ];
    case "up-to-date":
      return [
        `${entry.package} ${entry.version} is the newest version that fits this site. Nothing was changed.`,
        ...(entry.newer === null
          ? []
          : [
              `${entry.newer.version} is newer, and doesn't fit this site${
                entry.newer.reasons.length === 0
                  ? "."
                  : `: ${entry.newer.reasons.join(" ")}`
              }`,
            ]),
      ];
    default:
      return [];
  }
}

/**
 * What the update comes to before anything changes: approved or not, or the
 * refusal that ends it. Access only the app's own config grants is never
 * granted here: refused before any question, with the line to add.
 */
async function decided(
  plan: PluginUpdatePlan,
  options: ResolvedUpdateOptions
): Promise<boolean | CliError> {
  try {
    if (plan.consent.length > 0) {
      throw pluginAddNeedsConsent(plan.plugin.package, plan.consent);
    }
    return await approvedUpdate(plan, options);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return error;
  }
}

/**
 * How an approved update was approved: at a terminal where a question was
 * asked (new access always asks, and so does a run without `--yes`), else
 * as the add words `--yes`.
 */
function approvedHow(
  plan: PluginUpdatePlan,
  options: ResolvedUpdateOptions
): ApprovalWay {
  return plan.update.access.added.length > 0 || options.yes !== true
    ? "answered at the terminal"
    : approvalWay(true, canPrompt());
}

/**
 * Updates one plugin: plans, prints the plan, and, without `--plan` or
 * `--dry-run`, applies it once approved.
 */
async function updateOne(
  target: UpdateTarget,
  cwd: string,
  options: ResolvedUpdateOptions,
  context: CommandContext,
  sources: UpdateSources,
  print: (lines: string[]) => void
): Promise<{ entry: PluginUpdateEntry; exitCode: number; error?: CliError }> {
  const step = await planUpdate(target, cwd, options, sources);
  if (step.kind === "done") {
    print(doneLines(step.entry));
    return { entry: step.entry, exitCode: 0 };
  }
  const { plan } = step.planned;
  const from = plan.update.from.package;
  print(pluginUpdatePlanText(plan));
  if (options.plan === true || options.dryRun === true) {
    return { entry: { package: from, outcome: "planned", plan }, exitCode: 0 };
  }
  const approval = await decided(plan, options);
  if (approval instanceof CliError) {
    return {
      entry: { package: from, outcome: "refused", plan },
      exitCode: updateExitCodeOf(approval),
      error: approval,
    };
  }
  if (!approval) {
    print(["Not applied. Nothing was changed."]);
    return {
      entry: { package: from, outcome: "not-applied", plan },
      exitCode: 0,
    };
  }
  const outcome = await applyUpdate(
    step.planned,
    cwd,
    options,
    context,
    approvedHow(plan, options)
  );
  if (
    outcome.entry.outcome === "applied" ||
    outcome.entry.outcome === "failed"
  ) {
    const applied = outcome.entry.plan.applied;
    if (applied !== undefined) print(pluginAddResultText(applied));
  }
  print(outcome.recovery ?? []);
  return outcome;
}

/**
 * The site as the update reads it: this Nextly, the database the environment
 * names, and each Nextly plugin the project's package.json lists, at the
 * version installed. A package that only names `nextly` as a peer (such as
 * the admin) counts where the config imports it; one that declares itself a
 * plugin counts wherever it is imported from, a file of the project's own
 * included. Read from package files and the config's text, never by loading
 * the config: a process keeps the code of a plugin it has loaded, so a
 * plugin loaded before its newer version is installed would stay the older
 * one for every step after the install, its migrations included. A config
 * that can't be read leaves every listed plugin in.
 */
async function installedSiteFacts(
  cwd: string,
  configFile: string | undefined
): Promise<PluginSiteFacts> {
  const plugins: Record<string, string> = {};
  const imports = await importedPackages(configFile);
  for (const name of await listedPackages(cwd)) {
    const manifest = (await findInstalledPackage(cwd, name))?.manifest;
    const version = manifest?.version;
    if (
      manifest !== undefined &&
      typeof version === "string" &&
      countsAsAdded(name, manifest, imports)
    ) {
      plugins[name] = version;
    }
  }
  const named = environmentDialect(process.env);
  return {
    nextlyVersion: getCoreVersion(),
    database: "dialect" in named ? named.dialect : undefined,
    plugins,
  };
}

/**
 * Whether an installed package counts as a plugin the site has added: one
 * the config imports, reading through its own files, that is a Nextly
 * plugin. Where a file of its own could not be read, a package that
 * declares itself a plugin counts too; where the config itself can't be
 * read, any Nextly plugin does.
 */
function countsAsAdded(
  name: string,
  manifest: PackageManifest,
  imports: ConfigImports | undefined
): boolean {
  const plugin = declaresPlugin(manifest) || isNextlyPluginManifest(manifest);
  if (imports === undefined || imports.packages.has(name)) return plugin;
  return !imports.complete && declaresPlugin(manifest);
}

/** Whether a package says it is a plugin: the plugin keyword, or a `nextly` declaration. */
function declaresPlugin(manifest: PackageManifest): boolean {
  const keywords = manifest.keywords;
  return (
    (Array.isArray(keywords) && keywords.includes(PLUGIN_KEYWORD)) ||
    readPluginPackageDeclaration(manifest).kind !== "none"
  );
}

/** The lines a run prints as text, and none under `--json`. */
function printerFor(options: ResolvedUpdateOptions) {
  return (lines: string[]) => {
    if (options.json !== true && lines.length > 0) {
      process.stdout.write(`${lines.join("\n")}\n`);
    }
  };
}

/**
 * Runs `nextly plugins update <given>`: refuses a saved site, then plans the
 * plugin's update and, once approved, applies it.
 */
export async function runUpdate(
  given: string,
  options: ResolvedUpdateOptions,
  context: CommandContext,
  sources: UpdateSources = {}
): Promise<UpdateOutcome> {
  const cwd = resolve(options.cwd ?? process.cwd());
  // First: a plugin changes in code, so a run aimed at a site reads nothing.
  if (options.site !== undefined) throw pluginAddOnSite(options.site, "update");
  if (options.json === true) setNonInteractive(true);
  context.logger.header("Update a plugin");
  const outcome = await updateOne(
    targetOf(given),
    cwd,
    options,
    context,
    sources,
    printerFor(options)
  );
  return {
    result: { plugins: [outcome.entry] },
    exitCode: outcome.exitCode,
    ...(outcome.error === undefined ? {} : { error: outcome.error }),
  };
}

/** Updates one plugin by its package name, as `runUpdateAll` asks for each. */
export type UpdateOneRun = (name: string) => Promise<UpdateOutcome>;

/**
 * Runs `nextly plugins update --all`: refuses a saved site, then updates each
 * plugin the project has added through `runOne`, in turn, stopping at the
 * first that fails or is refused.
 */
export async function runUpdateAll(
  options: ResolvedUpdateOptions,
  context: CommandContext,
  runOne: UpdateOneRun,
  sources: Pick<UpdateSources, "site"> = {}
): Promise<UpdateOutcome> {
  const cwd = resolve(options.cwd ?? process.cwd());
  if (options.site !== undefined) throw pluginAddOnSite(options.site, "update");
  const site = await (
    sources.site ?? (() => installedSiteFacts(cwd, configFileOf(cwd, options)))
  )();
  const names = Object.keys(site.plugins);
  if (names.length === 0) {
    context.logger.header("Update a plugin");
    printerFor(options)([
      "This project has added no plugins. Nothing was changed.",
    ]);
  }
  const plugins: PluginUpdateEntry[] = [];
  for (const name of names) {
    const outcome = await runOne(name);
    plugins.push(...outcome.result.plugins);
    if (outcome.exitCode !== 0) {
      return { ...outcome, result: { plugins } };
    }
  }
  return { result: { plugins }, exitCode: 0 };
}

/**
 * Updates each plugin of `--all` in a process of its own, as `nextly plugins
 * update <name>` with the same flags, so each starts where no plugin's code
 * is loaded yet. As text the run shares the terminal, its question included;
 * under `--json` its document is read back for its entries and its error.
 */
export function updateInItsOwnProcess(
  options: ResolvedUpdateOptions,
  mode: OutputMode
): UpdateOneRun {
  const json = mode === "json";
  // A run that may ask nothing here asks nothing there: `--non-interactive`
  // is this process's own, and a run that shares the terminal would ask.
  const noQuestions = canPrompt() ? [] : ["--non-interactive"];
  const flags = [
    ...projectFlags(options),
    ...(options.yes === true ? ["--yes"] : []),
    ...(options.plan === true ? ["--plan"] : []),
    ...(options.dryRun === true ? ["--dry-run"] : []),
    ...(options.quiet === true ? ["--quiet"] : []),
    ...(json ? ["--json"] : []),
  ];
  return async name => {
    // Each update puts its own work back when stopped, and nothing here
    // would after it, so it is waited for however long that takes.
    const run = await inItsOwnProcess<PluginUpdateResult>(
      [...noQuestions, "plugins", "update", name, ...flags],
      json,
      { patient: true }
    );
    const { problem } = run;
    return {
      result: run.result ?? { plugins: [] },
      // A stopped run ends the rest as stopped, however it ended itself.
      exitCode: run.stopped ? 130 : run.exitCode,
      ...(problem === undefined
        ? {}
        : {
            error: new CliError(problem.code as CliErrorCode, {
              what: problem.message,
              why: problem.cause ?? "",
              next: problem.next ?? "",
            }),
          }),
    };
  };
}

/** Runs the command as asked: one plugin in this process, or each of `--all` in its own. */
function runAsked(
  name: string | undefined,
  options: ResolvedUpdateOptions,
  context: CommandContext,
  mode: OutputMode
): Promise<UpdateOutcome> {
  // A name and --all together, or neither, is refused inside the run, so
  // under --json the refusal is the run's one document.
  if ((name === undefined) === (options.all !== true)) {
    return Promise.reject(updateTargetUnclear(name));
  }
  return name === undefined
    ? runUpdateAll(options, context, updateInItsOwnProcess(options, mode))
    : runUpdate(name, options, context);
}

/** The action of `nextly plugins update`, loaded when it runs. */
export async function updateAction(
  name: string | undefined,
  cmdOptions: UpdateCommandOptions,
  cmd: Command
) {
  const { context, mode, resolved } = actionOptions(cmdOptions, cmd);
  if (mode === "text") {
    let outcome: UpdateOutcome | undefined;
    try {
      outcome = await runAsked(name, resolved, context, mode);
    } catch (error) {
      exitWithError(context.logger, error, updateExitCodeOf(error));
    }
    // A run stopped part-way has said so and put its files back; it ends as
    // interrupted. Any other error is printed in the CLI's shape, but not
    // twice: an update run in its own process printed its own.
    if (
      outcome?.error !== undefined &&
      outcome.exitCode !== 130 &&
      name !== undefined
    ) {
      exitWithError(
        context.logger,
        outcome.error,
        updateExitCodeOf(outcome.error)
      );
    }
    if (outcome !== undefined && outcome.exitCode !== 0) {
      await exitRun(outcome.exitCode);
    }
    return;
  }
  const exitCode = await runRendered<PluginUpdateResult>({
    operation: { id: "plugins.update", version: 1 },
    command: ["plugins", "update"],
    mode,
    run: async () => {
      try {
        const { result, exitCode, error } = await runAsked(
          name,
          resolved,
          context,
          mode
        );
        return {
          exitCode,
          result,
          ...(error === undefined ? {} : { errors: [error] }),
        };
      } catch (error) {
        return {
          exitCode: updateExitCodeOf(error),
          result: null,
          errors: [error],
        };
      }
    },
    renderText: () => {},
  });
  await exitRun(exitCode);
}
