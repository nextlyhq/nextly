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
 *    version asks for that the older one did not.
 * 5. Once approved (`--yes`, or the question at a terminal), the add's apply
 *    runs it as one step: the install, the declaration checked, the config,
 *    the env vars and files, the types, the config loaded, the new version's
 *    migrations on the database, and the health check. A failure or a stop
 *    puts every project file back and installs again from the restored
 *    lockfile, so the site keeps the version it had.
 *
 * A graduation keeps the plugin's data by keeping the plugin: the Official
 * package must register the plugin under the name the site already has for
 * it, so its tables, rows and migrations stay its own; one that doesn't is
 * refused and everything put back.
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
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import * as clack from "@clack/prompts";
import type { Command } from "commander";
import gt from "semver/functions/gt.js";
import prerelease from "semver/functions/prerelease.js";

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
import {
  pluginFitsSite,
  type PluginSiteFacts,
} from "../../plugins/declaration/fits-site";
import type { PluginPackageDeclaration } from "../../plugins/declaration/format";
import { readPluginPackageDeclaration } from "../../plugins/declaration/read";
import type { CommandContext } from "../context";
import { projectPath } from "../dry-run";
import { exitWithError } from "../errors";
import type { CliErrorCode } from "../errors";
import {
  pluginAddNeedsConsent,
  pluginAddOnSite,
  pluginConfigNotEditable,
  pluginNameUnreadable,
  pluginNotAdded,
  pluginNotOnRegistry,
  pluginRegistryUnreachable,
  pluginShortNameUnknown,
  pluginUpdateFailed,
  pluginUpdateNeedsApproval,
  pluginUpdateNewAccess,
  updateTargetUnclear,
} from "../errors/areas/plugins";
import { CliError } from "../errors/cli-error";
import type { OutputMode } from "../render/output-mode";
import { runRendered } from "../render/run-rendered";
import { exitRun } from "../usage-data/exit";
import { environmentDialect } from "../utils/adapter";
import { findNextlyConfig } from "../utils/config-loader";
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
  shellWord,
  touchedPaths,
  type AddSources,
  type Planned,
  type ResolvedAddOptions,
} from "./add";
import { nameOf } from "./generate-widget/bindings";
import { readProgram } from "./generate-widget/config-edit";
import {
  accessWords,
  NO_DECLARATION_WORDS,
  targetText,
  type DeclaredAccess,
} from "./plugins-add/access";
import {
  readAccessRecords,
  type PluginAccessRecord,
} from "./plugins-add/access-record";
import {
  ApplyStopped,
  applyPlan,
  type ApplyOutcome,
  type StepDone,
} from "./plugins-add/apply";
import {
  isNextlyPluginManifest,
  newerFittingVersion,
} from "./plugins-add/fit-check";
import {
  findInstalledPackage,
  type PackageManifest,
} from "./plugins-add/installed-package";
import {
  lineDiff,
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
  versionsNewestFirst,
  type PluginRegistry,
  type RegistryPackage,
} from "./plugins-add/registry-read";
import { runInstall } from "./plugins-add/run-install";
import {
  detectPackageManager,
  type PackageManager,
} from "./upgrade-packages/package-manager";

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
  /** The options the newer version asks for, each as `<name>=<value>`. */
  option?: string[];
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

/** The package as the project has it: its manifest, installed and listed in package.json. */
async function addedPackage(
  cwd: string,
  name: string
): Promise<{ version: string; manifest: PackageManifest } | undefined> {
  const listed = await readFile(join(cwd, "package.json"), "utf8")
    .then(text => JSON.parse(text) as Record<string, unknown>)
    .catch((): Record<string, unknown> => ({}));
  const inManifest = ["dependencies", "devDependencies"].some(field => {
    const deps = listed[field];
    return typeof deps === "object" && deps !== null && name in deps;
  });
  if (!inManifest) return undefined;
  const installed = await findInstalledPackage(cwd, name);
  const version = installed?.manifest.version;
  return installed === undefined || typeof version !== "string"
    ? undefined
    : { version, manifest: installed.manifest };
}

/** Whether `version` is one a person on `from` would be offered: a prerelease only beside one. */
function sameTrack(version: string, from: string): boolean {
  return prerelease(from) !== null || prerelease(version) === null;
}

/** The package as the registry has it, or the refusal when it can't be read. */
async function registryPackage(
  registry: PluginRegistry,
  name: string
): Promise<RegistryPackage> {
  const answer = await registry.read(name);
  if (answer.kind === "missing") throw pluginNotOnRegistry(name);
  if (answer.kind === "unreachable") {
    throw pluginRegistryUnreachable(
      name,
      registry.addressOf(name),
      answer.reason
    );
  }
  return answer.found;
}

/**
 * The version to move to: the one asked for, or the newest newer version
 * that fits; with none, the newest newer version that doesn't fit, and why,
 * or nothing newer at all.
 */
function chooseVersion(
  found: RegistryPackage,
  from: string,
  wanted: string | undefined,
  site: PluginSiteFacts
):
  | { kind: "to"; version: string }
  | { kind: "none"; newer: { version: string; reasons: string[] } | null } {
  // A version asked for goes to the add's own reading of it, which refuses
  // one that is not published or does not fit.
  if (wanted !== undefined) return { kind: "to", version: wanted };
  const fits = newerFittingVersion(found, from, site);
  if (fits !== undefined) return { kind: "to", version: fits };
  const newest = versionsNewestFirst(found).find(
    each => gt(each, from) && sameTrack(each, from)
  );
  if (newest === undefined) return { kind: "none", newer: null };
  const fit = pluginFitsSite(
    readPluginPackageDeclaration(found.versions[newest] ?? {}),
    site
  );
  return {
    kind: "none",
    newer: {
      version: newest,
      reasons: fit.fits ? [] : fit.reasons.map(reason => reason.message),
    },
  };
}

/** The declaration a manifest carries, or nothing where it declares none. */
function declarationOf(
  manifest: PackageManifest
): PluginPackageDeclaration | undefined {
  const reading = readPluginPackageDeclaration(manifest);
  return reading.kind === "declared" ? reading.declaration : undefined;
}

// ── A graduation: the import moves to the Official package ─────────────────

/** The export a manifest's registration names, or nothing where it declares none. */
function exportNameOf(manifest: PackageManifest): string | undefined {
  const declared = readDeclaration(manifest);
  return declared.kind === "declared"
    ? declared.registration.exportName
    : undefined;
}

/** One replacement in a text: the range it takes the place of, and what goes there. */
interface TextEdit {
  start: number;
  end: number;
  text: string;
}

/** What moving an import names: the two packages, and the export each gives the plugin as. */
interface ImportMove {
  from: string;
  to: string;
  fromExport: string | undefined;
  toExport: string | undefined;
}

type ProgramImport = Extract<
  Exclude<ReturnType<typeof readProgram>, { unread: string }>["body"][number],
  { type: "ImportDeclaration" }
>;

/** Whether the export is renamed in the move: both are known, differ, and the old one is named. */
function renamesExport(move: ImportMove): move is ImportMove & {
  fromExport: string;
  toExport: string;
} {
  return (
    move.fromExport !== undefined &&
    move.toExport !== undefined &&
    move.fromExport !== move.toExport &&
    move.fromExport !== "default"
  );
}

/** The edits that move one import: its source, and the renamed export bound to the same local name. */
function importEdits(
  node: ProgramImport,
  text: string,
  move: ImportMove
): TextEdit[] {
  const quote = text[node.source.start ?? 0] === "'" ? "'" : '"';
  const source = {
    start: node.source.start ?? 0,
    end: node.source.end ?? 0,
    text: `${quote}${move.to}${quote}`,
  };
  if (!renamesExport(move)) return [source];
  const renamed = node.specifiers.flatMap(binding =>
    binding.type === "ImportSpecifier" &&
    nameOf(binding.imported) === move.fromExport
      ? [
          {
            start: binding.start ?? 0,
            end: binding.end ?? 0,
            text: `${move.toExport} as ${binding.local.name}`,
          },
        ]
      : []
  );
  return [source, ...renamed];
}

/**
 * The config with every value import from `from` moved to `to`, the export
 * renamed where the two packages name it differently and the local name
 * kept, so the `plugins` entry stays as it is. Nothing where the file
 * imports nothing from `from`, or can't be read.
 */
export function movedImport(
  input: ImportMove & {
    text: string;
    parser: Parameters<typeof readProgram>[1];
  }
): string | undefined {
  const program = readProgram(input.text, input.parser);
  if ("unread" in program) return undefined;
  const imports = program.body.filter(
    (node): node is ProgramImport =>
      node.type === "ImportDeclaration" &&
      node.source.value === input.from &&
      node.importKind !== "type"
  );
  if (imports.length === 0) return undefined;
  const edits = imports
    .flatMap(node => importEdits(node, input.text, input))
    .sort((a, b) => b.start - a.start);
  return edits.reduce(
    (text, edit) =>
      `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`,
    input.text
  );
}

/** The config file the run edits: the one `--config` names, or the project's. */
function configFileOf(cwd: string, options: ResolvedUpdateOptions) {
  return options.config === undefined
    ? findNextlyConfig(cwd)
    : resolve(cwd, options.config);
}

/** The import line a person writes in place of the Labs one, for a config the edit can't read. */
function movedImportLines(to: string, toExport: string | undefined): string[] {
  const binding =
    toExport === undefined || toExport === "default"
      ? "plugin"
      : `{ ${toExport} }`;
  return [`import ${binding} from "${to}";`];
}

/** What the run knows of a graduation: the Labs and Official packages and their exports. */
type Graduation = ImportMove;

/** The project's config as it is, and as the graduation's import move leaves it. */
async function movedConfig(
  graduation: Graduation,
  cwd: string,
  options: ResolvedUpdateOptions
): Promise<{
  file: string | undefined;
  text: string | undefined;
  after: string | undefined;
}> {
  const file = configFileOf(cwd, options);
  const text =
    file === undefined
      ? undefined
      : await readFile(file, "utf8").catch(() => undefined);
  const { parse } = await import("@babel/parser");
  const after =
    text === undefined
      ? undefined
      : movedImport({ text, parser: parse, ...graduation });
  return { file, text, after };
}

/** The config section of a graduation's plan: the import moving, as a diff, or the lines by hand. */
async function graduationConfig(
  graduation: Graduation,
  cwd: string,
  options: ResolvedUpdateOptions
): Promise<PluginUpdatePlan["config"]> {
  const { file, text, after } = await movedConfig(graduation, cwd, options);
  const shown = file === undefined ? null : projectPath(cwd, file);
  if (text === undefined || after === undefined) {
    return {
      file: shown,
      change: "by-hand",
      entry: null,
      diff: [],
      byHand: movedImportLines(graduation.to, graduation.toExport),
      reason: `${shown ?? "nextly.config.ts"} has no import from ${graduation.from} the edit can read`,
    };
  }
  return {
    file: shown,
    change: "move",
    entry: null,
    diff: lineDiff(text, after),
    byHand: [],
    reason: null,
  };
}

/** The arguments that take `name` out of the project with `pm`. */
function removeArgs(pm: PackageManager, name: string): string[] {
  return [pm === "npm" ? "uninstall" : "remove", name];
}

/** Takes the Labs package out of the project, once the Official one is in. */
async function takeOut(
  name: string,
  cwd: string,
  ran: { install: boolean }
): Promise<void> {
  const pm = detectPackageManager(cwd).manager;
  ran.install = true;
  const run = await runInstall(pm, removeArgs(pm, name), cwd);
  if (run.stopped) throw new ApplyStopped();
  if (run.code !== 0) {
    throw NextlyError.conflict({
      reason: "state",
      message: `${pm} could not take ${name} out (exit code ${run.code}).`,
    });
  }
}

/** A graduation's config step: the plugin's import moved to the Official package. */
async function moveImport(
  graduation: Graduation,
  cwd: string,
  options: ResolvedUpdateOptions
): Promise<StepDone> {
  const { file, after } = await movedConfig(graduation, cwd, options);
  if (file === undefined || after === undefined) {
    throw pluginConfigNotEditable(
      `No import from ${graduation.from} could be read`,
      movedImportLines(graduation.to, graduation.toExport),
      graduation.to
    );
  }
  await writeFile(file, after);
  return {
    outcome: "done",
    detail: `${projectPath(cwd, file)} imports the plugin from ${graduation.to}`,
  };
}

// ── What access is new ─────────────────────────────────────────────────────

/** The values of `after` that `before` does not have, by their words. */
function beyond<T>(
  after: readonly T[] | undefined,
  before: readonly T[] | undefined,
  words: (value: T) => string = String
): T[] {
  const had = new Set((before ?? []).map(words));
  return (after ?? []).filter(value => !had.has(words(value)));
}

type DeclaredAccessOf = NonNullable<PluginPackageDeclaration["access"]>;

/**
 * The access `after` declares that the approved record does not hold, in
 * the plan's words: each value of each kind of access, and each admin
 * screen, beyond what was approved. With no record, or a record of a package
 * that declared nothing, everything `after` may access is new; a newer
 * version that stops declaring its access is new access too, as what it may
 * reach is no longer said.
 */
export function accessBeyond(
  approved: PluginAccessRecord["declared"] | undefined,
  after: PluginPackageDeclaration | undefined
): string[] {
  if (after === undefined) {
    return approved === null ? [] : [NO_DECLARATION_WORDS];
  }
  if (approved === undefined || approved === null) {
    return newWords(after);
  }
  const was = (approved.access ?? {}) as DeclaredAccessOf;
  const now = after.access ?? {};
  const access: DeclaredAccessOf = {
    content: {
      reads: beyond(now.content?.reads, was.content?.reads, targetText),
      writes: beyond(now.content?.writes, was.content?.writes, targetText),
    },
    publicAddresses: beyond(now.publicAddresses, was.publicAddresses),
    outbound: beyond(now.outbound, was.outbound),
    secrets: beyond(now.secrets, was.secrets),
    ...(now.rawSql === true && was.rawSql !== true ? { rawSql: true } : {}),
    ...(now.login === true && was.login !== true ? { login: true } : {}),
  };
  const pages = (after.admin?.pages ?? []).filter(
    page => !approved.adminPages.includes(page.path)
  );
  return newWords({ access, admin: { pages } });
}

/** The access words of `declaration`, none where it reaches nothing. */
function newWords(declaration: DeclaredAccess): string[] {
  const nothing = accessWords({});
  const words = accessWords(declaration);
  return words.length === nothing.length &&
    words.every((word, at) => word === nothing[at])
    ? []
    : words;
}

/**
 * Checks the installed package against the access approved, before anything
 * it declares is applied: what it may access beyond the record must be what
 * the plan showed as new, so a package that differs from the registry's
 * reading of it is refused, and the files put back.
 */
async function checkInstalledAccess(
  update: UpdatePlanned,
  cwd: string
): Promise<void> {
  const name = update.planned.read.name;
  const installed = await findInstalledPackage(cwd, name);
  const declaration =
    installed === undefined ? undefined : declarationOf(installed.manifest);
  const shown = new Set(update.plan.update.access.added);
  const unshown = accessBeyond(update.approved, declaration).filter(
    word => !shown.has(word)
  );
  if (unshown.length > 0) {
    throw NextlyError.conflict({
      reason: "state",
      message: `The installed ${name} asks for access the plan did not show: it ${unshown.join("; ")}. Nothing it declares was applied.`,
    });
  }
}

// ── Planning, approving and applying one plugin ────────────────────────────

/** The command that applies the update without a question, as the person ran it plus `--yes`. */
function updateCommand(target: string, options: ResolvedUpdateOptions): string {
  return [
    "nextly plugins update",
    shellWord(target),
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
  site: PluginSiteFacts,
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
  const chosen = chooseVersion(found, added.version, target.wanted, site);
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
  return { planned: { ...planned, plan }, plan, graduation: moved, approved };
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
  const site = await projectSite(
    await (sources.site ?? (() => installedSiteFacts(cwd)))(),
    cwd,
    []
  );
  const registry = sources.registry ?? pluginRegistry({ cwd });
  const to = await updateTo(
    target,
    added,
    site,
    registry,
    sources.catalogue ?? PLUGIN_CATALOGUE
  );
  if (to.kind === "done") return to;
  const planned = await planAdd(
    to.given,
    cwd,
    options,
    { ...sources, registry, site: () => Promise.resolve(site) },
    {
      update: true,
      applyCommand: pinned =>
        updateCommand(
          to.graduation === undefined ? pinned : target.package,
          options
        ),
    }
  );
  return {
    kind: "plan",
    planned: await updatePlanned(
      planned,
      added,
      target.package,
      to.graduation,
      cwd,
      options
    ),
  };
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

/** What a run of `nextly plugins add` in its own process answered: its exit code, and what it applied. */
interface AddRun {
  exitCode: number;
  applied: PluginAddApplied | undefined;
  problem: DocumentProblem | undefined;
}

/**
 * Runs `nextly plugins add <name> --skip-install --yes --json` in a process
 * of its own, on the package now installed: the add's own apply, from the
 * declaration checked against the plugin's definition to the health check.
 * In this process the plugin's older code was loaded with the config, and a
 * process keeps a module it has loaded, so only a new process runs the newer
 * version's code and migrations. Its progress goes to standard error; its
 * document is read back.
 */
function addInItsOwnProcess(
  name: string,
  cwd: string,
  options: ResolvedUpdateOptions
): Promise<AddRun> {
  const args = [
    ...process.execArgv,
    process.argv[1] ?? "",
    "plugins",
    "add",
    name,
    "--skip-install",
    "--yes",
    "--json",
    "--cwd",
    cwd,
    ...(options.config === undefined
      ? []
      : ["--config", resolve(cwd, options.config)]),
    ...(options.option ?? []).flatMap(value => ["--option", value]),
  ];
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    child.stdout.on("data", chunk => (output += String(chunk)));
    child.on("error", failed);
    child.on("close", code => {
      let document:
        | { result: PluginAddPlan | null; errors: DocumentProblem[] }
        | undefined;
      try {
        document = JSON.parse(output) as typeof document;
      } catch {
        document = undefined;
      }
      done({
        exitCode: code ?? 1,
        applied: document?.result?.applied,
        problem: document?.errors[0],
      });
    });
  });
}

/**
 * What the update did, in the add's steps: the install and a graduation's
 * config move as this process made them, every other step as the add in its
 * own process ran it, and how that run ended.
 */
function mergedApplied(
  outcome: ApplyOutcome["applied"],
  run: AddRun | undefined,
  graduation: Graduation | undefined
): PluginAddApplied {
  const ours = new Set<string>(
    graduation === undefined ? ["install"] : ["install", "config"]
  );
  const theirs = run?.applied;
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
    steps: PLUGIN_ADD_APPLY_STEPS.flatMap(step =>
      steps
        .filter(each => each.step === step)
        .concat(
          steps.some(each => each.step === step)
            ? []
            : theirs.steps.filter(each => each.step === step)
        )
    ),
    failedStep: done ? null : (theirs.failedStep ?? outcome.failedStep),
    reason: done ? null : (theirs.reason ?? outcome.reason),
    health: theirs.health,
    differences: theirs.differences,
    next: theirs.next,
    remove: theirs.remove,
  };
}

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
  context: CommandContext
): Promise<{ entry: PluginUpdateEntry; exitCode: number; error?: CliError }> {
  const { planned, plan, graduation } = update;
  const ran = { install: false };
  let run: AddRun | undefined;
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
          await checkInstalledAccess(update, cwd);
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
          run = await addInItsOwnProcess(planned.read.name, cwd, options);
          if (run.exitCode === 130) throw new ApplyStopped();
          if (run.exitCode !== 0) {
            throw NextlyError.conflict({
              reason: "state",
              message:
                run.applied?.reason ??
                run.problem?.message ??
                `It ended with exit code ${run.exitCode}.`,
            });
          }
          return { outcome: "done" };
        },
      },
    ],
    reinstall: async () =>
      ran.install ? reinstall(cwd, context) : "not-needed",
    installedPackages: () => installedPackages(plan, cwd),
  });
  const applied = mergedApplied(outcome.applied, run, graduation);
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
          reinstalled: applied.reinstalled,
        });
  return {
    entry: { package: plan.update.from.package, outcome: "failed", plan: done },
    exitCode: outcome.exitCode === 130 ? 130 : updateExitCodeOf(failed),
    error: failed,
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
  let approval: boolean;
  try {
    // Access only the app's own config grants is never granted here: refused
    // before any question, with the line for the person to add.
    if (plan.consent.length > 0) {
      throw pluginAddNeedsConsent(plan.plugin.package, plan.consent);
    }
    approval = await approvedUpdate(plan, options);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return {
      entry: { package: from, outcome: "refused", plan },
      exitCode: updateExitCodeOf(error),
      error,
    };
  }
  if (!approval) {
    print(["Not applied. Nothing was changed."]);
    return {
      entry: { package: from, outcome: "not-applied", plan },
      exitCode: 0,
    };
  }
  const outcome = await applyUpdate(step.planned, cwd, options, context);
  if (
    outcome.entry.outcome === "applied" ||
    outcome.entry.outcome === "failed"
  ) {
    const applied = outcome.entry.plan.applied;
    if (applied !== undefined) print(pluginAddResultText(applied));
  }
  return outcome;
}

/**
 * The site as the update reads it: this Nextly, the database the environment
 * names, and each Nextly plugin the project's package.json lists, at the
 * version installed. Read from package files alone, never by loading the
 * config: a process keeps the code of a plugin it has loaded, so a plugin
 * loaded before its newer version is installed would stay the older one for
 * every step after the install, its migrations included.
 */
async function installedSiteFacts(cwd: string): Promise<PluginSiteFacts> {
  const manifest = await readFile(join(cwd, "package.json"), "utf8")
    .then(text => JSON.parse(text) as Record<string, unknown>)
    .catch((): Record<string, unknown> => ({}));
  const names = ["dependencies", "devDependencies"].flatMap(field => {
    const deps = manifest[field];
    return typeof deps === "object" && deps !== null ? Object.keys(deps) : [];
  });
  const plugins: Record<string, string> = {};
  for (const name of names) {
    const installed = await findInstalledPackage(cwd, name);
    const version = installed?.manifest.version;
    if (
      installed !== undefined &&
      typeof version === "string" &&
      isNextlyPluginManifest(installed.manifest)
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
  const site = await (sources.site ?? (() => installedSiteFacts(cwd)))();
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

/** A problem as a `--json` document carries it. */
interface DocumentProblem {
  code: string;
  message: string;
  cause: string | null;
  next: string | null;
}

/**
 * Updates each plugin of `--all` in a process of its own, as `nextly plugins
 * update <name>` with the same flags: a plugin whose code one update loaded
 * stays that code for the rest of its process, so the next plugin's update
 * starts where nothing is loaded yet. As text the run shares the terminal,
 * its question included; under `--json` its document is read back for its
 * entries and its error.
 */
function updateInItsOwnProcess(
  options: ResolvedUpdateOptions,
  mode: OutputMode
): UpdateOneRun {
  const cwd = resolve(options.cwd ?? process.cwd());
  const flags = [
    "--cwd",
    cwd,
    ...(options.config === undefined
      ? []
      : ["--config", resolve(cwd, options.config)]),
    ...(options.option ?? []).flatMap(value => ["--option", value]),
    ...(options.yes === true ? ["--yes"] : []),
    ...(options.plan === true ? ["--plan"] : []),
    ...(options.dryRun === true ? ["--dry-run"] : []),
    ...(options.quiet === true ? ["--quiet"] : []),
    ...(mode === "json" ? ["--json"] : []),
  ];
  return name =>
    new Promise((done, failed) => {
      const child = spawn(
        process.execPath,
        [
          ...process.execArgv,
          process.argv[1] ?? "",
          "plugins",
          "update",
          name,
          ...flags,
        ],
        {
          stdio: mode === "json" ? ["ignore", "pipe", "inherit"] : "inherit",
        }
      );
      let output = "";
      child.stdout?.on("data", chunk => (output += String(chunk)));
      child.on("error", failed);
      child.on("close", code => {
        const exitCode = code ?? 1;
        if (mode !== "json") {
          done({ result: { plugins: [] }, exitCode });
          return;
        }
        try {
          const document = JSON.parse(output) as {
            result: PluginUpdateResult | null;
            errors: DocumentProblem[];
          };
          const [problem] = document.errors;
          done({
            result: document.result ?? { plugins: [] },
            exitCode,
            ...(problem === undefined
              ? {}
              : {
                  error: new CliError(problem.code as CliErrorCode, {
                    what: problem.message,
                    why: problem.cause ?? "",
                    next: problem.next ?? "",
                  }),
                }),
          });
        } catch (error) {
          // A run that wrote no document ended before it could say why.
          failed(
            NextlyError.internal({
              logContext: {
                what: "plugins update --all",
                plugin: name,
                exitCode,
                reason: error instanceof Error ? error.message : String(error),
              },
            })
          );
        }
      });
    });
}

/** Runs the command as asked: one plugin in this process, or each of `--all` in its own. */
function runAsked(
  name: string | undefined,
  options: ResolvedUpdateOptions,
  context: CommandContext,
  mode: OutputMode
): Promise<UpdateOutcome> {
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
  if ((name === undefined) === (resolved.all !== true)) {
    exitWithError(context.logger, updateTargetUnclear(name), 2);
  }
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
