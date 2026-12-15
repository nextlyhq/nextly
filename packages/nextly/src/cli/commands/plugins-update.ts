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
import {
  pluginFitsSite,
  type PluginSiteFacts,
} from "../../plugins/declaration/fits-site";
import type { PluginPackageDeclaration } from "../../plugins/declaration/format";
import { readPluginPackageDeclaration } from "../../plugins/declaration/read";
import {
  createContext,
  type CommandContext,
  type GlobalOptions,
} from "../context";
import { projectPath } from "../dry-run";
import { exitWithError } from "../errors";
import {
  pluginAddOnSite,
  pluginConfigNotEditable,
  pluginNameUnreadable,
  pluginNotAdded,
  pluginNotOnRegistry,
  pluginRegistryUnreachable,
  pluginShortNameUnknown,
  pluginUpdateFailed,
  pluginUpdateNeedsApproval,
  updateTargetUnclear,
} from "../errors/areas/plugins";
import { CliError } from "../errors/cli-error";
import { outputModeOf } from "../render/output-mode";
import { runRendered } from "../render/run-rendered";
import { exitRun } from "../usage-data/exit";
import { clearConfigCache, findNextlyConfig } from "../utils/config-loader";
import { answered } from "../utils/prompt-cancelled";

import {
  apply,
  exitCodeOf,
  installStep,
  planAdd,
  projectSite,
  shellWord,
  siteFactsOf,
  type AddSources,
  type Planned,
  type Registered,
  type ResolvedAddOptions,
} from "./add";
import { nameOf } from "./generate-widget/bindings";
import { readProgram } from "./generate-widget/config-edit";
import { ApplyStopped, type StepDone } from "./plugins-add/apply";
import { newerFittingVersion } from "./plugins-add/fit-check";
import {
  findInstalledPackage,
  type PackageManifest,
} from "./plugins-add/installed-package";
import {
  lineDiff,
  pluginAddResultText,
  pluginUpdateChanges,
  pluginUpdatePlan,
  pluginUpdatePlanText,
  type PluginUpdateChanges,
  type PluginUpdatePlan,
} from "./plugins-add/plan";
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
export const NEXTLY_UPGRADE_COMMAND = "nextly upgrade";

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
  | { kind: "to"; version: string | undefined }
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

/**
 * The config with every value import from `from` moved to `to`, the export
 * renamed where the two packages name it differently and the local name
 * kept, so the `plugins` entry stays as it is. Nothing where the file
 * imports nothing from `from`, or can't be read.
 */
export function movedImport(input: {
  text: string;
  parser: Parameters<typeof readProgram>[1];
  from: string;
  to: string;
  fromExport: string | undefined;
  toExport: string | undefined;
}): string | undefined {
  const program = readProgram(input.text, input.parser);
  if ("unread" in program) return undefined;
  const imports = program.body.filter(
    node =>
      node.type === "ImportDeclaration" &&
      node.source.value === input.from &&
      node.importKind !== "type"
  );
  if (imports.length === 0) return undefined;
  const edits: { start: number; end: number; text: string }[] = [];
  for (const node of imports) {
    if (node.type !== "ImportDeclaration") continue;
    const quote = input.text[node.source.start ?? 0] === "'" ? "'" : '"';
    edits.push({
      start: node.source.start ?? 0,
      end: node.source.end ?? 0,
      text: `${quote}${input.to}${quote}`,
    });
    const rename =
      input.fromExport !== undefined &&
      input.toExport !== undefined &&
      input.fromExport !== input.toExport &&
      input.fromExport !== "default";
    if (!rename) continue;
    for (const binding of node.specifiers) {
      if (
        binding.type !== "ImportSpecifier" ||
        nameOf(binding.imported) !== input.fromExport
      ) {
        continue;
      }
      edits.push({
        start: binding.start ?? 0,
        end: binding.end ?? 0,
        text:
          input.toExport === "default"
            ? `default as ${binding.local.name}`
            : `${input.toExport} as ${binding.local.name}`,
      });
    }
  }
  let text = input.text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    text = `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`;
  }
  return text;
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

/** What the run knows of a graduation: the two packages and their exports. */
interface Graduation {
  from: string;
  to: string;
  fromExport: string | undefined;
  toExport: string | undefined;
}

/** The config section of a graduation's plan: the import moving, as a diff, or the lines by hand. */
async function graduationConfig(
  graduation: Graduation,
  cwd: string,
  options: ResolvedUpdateOptions
): Promise<PluginUpdatePlan["config"]> {
  const file = configFileOf(cwd, options);
  const shown = file === undefined ? null : projectPath(cwd, file);
  const text =
    file === undefined
      ? undefined
      : await readFile(file, "utf8").catch(() => undefined);
  const { parse } = await import("@babel/parser");
  const after =
    text === undefined
      ? undefined
      : movedImport({ text, parser: parse, ...graduation });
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

/**
 * The steps a graduation runs in place of the add's: the install takes the
 * Labs package out once the Official one is in; the config moves the import,
 * after checking that the Official plugin is the one the site has under the
 * same name, so its data stays its own.
 */
function graduationSteps(
  graduation: Graduation,
  planned: Planned,
  known: PluginSiteFacts,
  cwd: string,
  options: ResolvedUpdateOptions,
  context: CommandContext
) {
  return {
    install: async (ran: { install: boolean }): Promise<StepDone> => {
      const installed = await installStep(
        planned,
        cwd,
        options,
        context,
        ran,
        true
      );
      const pm = detectPackageManager(cwd).manager;
      ran.install = true;
      const run = await runInstall(pm, removeArgs(pm, graduation.from), cwd);
      if (run.stopped) throw new ApplyStopped();
      if (run.code !== 0) {
        throw NextlyError.conflict({
          reason: "state",
          message: `${pm} could not take ${graduation.from} out (exit code ${run.code}).`,
        });
      }
      return {
        outcome: "done",
        detail: `${installed.detail ?? planned.read.name}; took ${graduation.from} out`,
      };
    },
    config: async (registered: Registered): Promise<StepDone> => {
      const name = registered.plugin.name;
      if (known.plugins[name] === undefined) {
        throw NextlyError.conflict({
          reason: "state",
          message: `${graduation.to} registers the plugin ${name}, which this site does not have, so the data ${graduation.from} keeps would not be its own. Stay on ${graduation.from} and tell the plugin's team.`,
        });
      }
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
      if (file === undefined || after === undefined) {
        throw pluginConfigNotEditable(
          `No import from ${graduation.from} could be read`,
          movedImportLines(graduation.to, graduation.toExport),
          name
        );
      }
      await writeFile(file, after);
      // The loader keeps the config it read last; the next step must read this one.
      clearConfigCache();
      return {
        outcome: "done",
        detail: `${projectPath(cwd, file)} imports ${name} from ${graduation.to}`,
      };
    },
  };
}

// ── Planning, approving and applying one plugin ────────────────────────────

/** The command that applies the update without a question, as the person ran it plus `--yes`. */
function updateCommand(target: string, options: ResolvedUpdateOptions): string {
  const cwd =
    options.cwd !== undefined && resolve(options.cwd) !== process.cwd()
      ? [`--cwd ${shellWord(options.cwd)}`]
      : [];
  const config =
    options.config === undefined
      ? []
      : [`--config ${shellWord(options.config)}`];
  return [
    "nextly plugins update",
    shellWord(target),
    ...cwd,
    ...config,
    ...(options.option ?? []).map(value => `--option ${shellWord(value)}`),
    ...(options.json ? ["--json"] : []),
    "--yes",
  ].join(" ");
}

/** The plan of one plugin's update, and what applying it needs. */
interface UpdatePlanned {
  planned: Planned;
  plan: PluginUpdatePlan;
  graduation: Graduation | undefined;
  declared: Partial<PluginPackageDeclaration>;
  site: PluginSiteFacts;
}

/** What one plugin comes to before a plan: nothing to do, or the plan. */
type UpdateStep =
  | { kind: "done"; entry: PluginUpdateEntry }
  | { kind: "plan"; planned: UpdatePlanned };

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
    sources.site === undefined
      ? await siteFactsOf(cwd, options)
      : await sources.site(),
    cwd,
    []
  );
  const registry = sources.registry ?? pluginRegistry({ cwd });
  const graduatedTo = (sources.catalogue ?? PLUGIN_CATALOGUE).find(
    entry => entry.package === target.package
  )?.graduatedTo;
  let given: string;
  let graduation: Graduation | undefined;
  if (graduatedTo !== undefined) {
    // An Official package goes in at the version of the site's Nextly, as
    // `nextly plugins add` installs it.
    given = graduatedTo;
    graduation = {
      from: target.package,
      to: graduatedTo,
      fromExport: exportNameOf(added.manifest),
      toExport: undefined,
    };
  } else {
    const found = await registryPackage(registry, target.package);
    const chosen = chooseVersion(found, added.version, target.wanted, site);
    if (chosen.kind === "none") {
      return {
        kind: "done",
        entry: {
          package: target.package,
          outcome: "up-to-date",
          version: added.version,
          newer: chosen.newer,
        },
      };
    }
    if (chosen.version === added.version) {
      return {
        kind: "done",
        entry: {
          package: target.package,
          outcome: "up-to-date",
          version: added.version,
          newer: null,
        },
      };
    }
    given = `${target.package}@${chosen.version ?? ""}`;
  }
  const planned = await planAdd(
    given,
    cwd,
    options,
    { ...sources, registry, site: () => Promise.resolve(site) },
    {
      update: true,
      applyCommand: pinned =>
        updateCommand(
          graduation === undefined ? pinned : target.package,
          options
        ),
    }
  );
  const before = declarationOf(added.manifest);
  const after = declarationOf(planned.read.manifest);
  const changes: PluginUpdateChanges = pluginUpdateChanges({
    kind: graduation === undefined ? "version" : "graduation",
    from: { package: target.package, version: added.version },
    to: { package: planned.read.name, version: planned.read.version ?? null },
    before,
    after,
  });
  if (graduation !== undefined) {
    graduation.toExport = exportNameOf(planned.read.manifest);
  }
  const plan = pluginUpdatePlan(
    graduation === undefined
      ? planned.plan
      : {
          ...planned.plan,
          config: await graduationConfig(graduation, cwd, options),
        },
    changes
  );
  // The env vars and files applied are the ones the update adds, as the plan shows.
  const declared: Partial<PluginPackageDeclaration> = {
    ...after,
    env: (after?.env ?? []).filter(each => changes.env.includes(each.name)),
    files: (after?.files ?? []).filter(each => changes.files.includes(each.to)),
  };
  return {
    kind: "plan",
    planned: {
      planned: { ...planned, plan },
      plan,
      graduation,
      declared,
      site,
    },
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
  if (options.yes === true) return true;
  if (options.json === true || !canPrompt()) {
    throw pluginUpdateNeedsApproval(
      plan.update.from.package,
      plan.applyCommand ?? updateCommand(plan.update.from.package, options),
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

/** Applies an approved update through the add's apply, and answers the entry and any failure. */
async function applyUpdate(
  update: UpdatePlanned,
  cwd: string,
  options: ResolvedUpdateOptions,
  context: CommandContext
): Promise<{ entry: PluginUpdateEntry; exitCode: number; error?: CliError }> {
  const { planned, plan, graduation, declared, site } = update;
  const { applied, exitCode, error } = await apply(
    planned,
    cwd,
    options,
    context,
    {
      update: true,
      declared,
      ...(graduation === undefined
        ? {}
        : graduationSteps(graduation, planned, site, cwd, options, context)),
    }
  );
  const done = { ...plan, applied };
  if (applied.status === "done") {
    return {
      entry: {
        package: plan.update.from.package,
        outcome: "applied",
        plan: done,
      },
      exitCode,
    };
  }
  // An error in the CLI's shape keeps its own code, after the result said
  // what was put back; any other failure is the update's.
  const failed =
    error instanceof CliError
      ? error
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
    exitCode: exitCode === 130 ? 130 : updateExitCodeOf(failed),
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

/** Every plugin the project has added, by package, in the order the config registers them. */
async function addedPlugins(
  cwd: string,
  options: ResolvedUpdateOptions,
  sources: UpdateSources
): Promise<UpdateTarget[]> {
  const site =
    sources.site === undefined
      ? await siteFactsOf(cwd, options)
      : await sources.site();
  const targets: UpdateTarget[] = [];
  for (const name of Object.keys(site.plugins)) {
    if ((await addedPackage(cwd, name)) !== undefined) {
      targets.push({ package: name });
    }
  }
  return targets;
}

/**
 * Runs `nextly plugins update <given>`, or every added plugin's with `--all`:
 * refuses a saved site, then updates each in turn, stopping at the first
 * that fails or is refused.
 */
export async function runUpdate(
  given: string | undefined,
  options: ResolvedUpdateOptions,
  context: CommandContext,
  sources: UpdateSources = {}
): Promise<UpdateOutcome> {
  const cwd = resolve(options.cwd ?? process.cwd());
  // First: a plugin changes in code, so a run aimed at a site reads nothing.
  if (options.site !== undefined) throw pluginAddOnSite(options.site, "update");
  if (options.json === true) setNonInteractive(true);
  context.logger.header("Update a plugin");
  const print = (lines: string[]) => {
    if (options.json !== true && lines.length > 0) {
      process.stdout.write(`${lines.join("\n")}\n`);
    }
  };
  const targets =
    options.all === true
      ? await addedPlugins(cwd, options, sources)
      : given === undefined
        ? []
        : [targetOf(given)];
  const plugins: PluginUpdateEntry[] = [];
  for (const target of targets) {
    const outcome = await updateOne(
      target,
      cwd,
      options,
      context,
      sources,
      print
    );
    plugins.push(outcome.entry);
    if (outcome.exitCode !== 0) {
      return {
        result: { plugins },
        exitCode: outcome.exitCode,
        error: outcome.error,
      };
    }
  }
  if (options.all === true && targets.length === 0) {
    print(["This project has added no plugins. Nothing was changed."]);
  }
  return { result: { plugins }, exitCode: 0 };
}

/** The action of `nextly plugins update`, loaded when it runs. */
export async function updateAction(
  name: string | undefined,
  cmdOptions: UpdateCommandOptions,
  cmd: Command
) {
  const globalOpts: GlobalOptions = cmd.optsWithGlobals();
  const context = createContext(globalOpts);
  const mode = outputModeOf(cmdOptions, process.env);
  const resolved: ResolvedUpdateOptions = {
    ...cmdOptions,
    json: mode === "json",
    cwd: globalOpts.cwd,
    config: globalOpts.config,
    verbose: globalOpts.verbose,
    quiet: globalOpts.quiet,
  };
  if ((name === undefined) === (resolved.all !== true)) {
    exitWithError(context.logger, updateTargetUnclear(name), 2);
  }
  if (mode === "text") {
    let outcome: UpdateOutcome | undefined;
    try {
      outcome = await runUpdate(name, resolved, context);
    } catch (error) {
      exitWithError(context.logger, error, updateExitCodeOf(error));
    }
    // A run stopped part-way has said so and put its files back; it ends as
    // interrupted. Any other error is printed in the CLI's shape.
    if (outcome?.error !== undefined && outcome.exitCode !== 130) {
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
        const { result, exitCode, error } = await runUpdate(
          name,
          resolved,
          context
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
