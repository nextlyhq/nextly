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

// The parts of the command live in `./add/`, one module per area: the
// options, reading the package, the plan's sections and applying the plan.
// This file keeps the run itself (plan, ask, apply) and the action, and
// re-exports the names other files import from it.

import { resolve } from "node:path";

import * as clack from "@clack/prompts";
import type { Command } from "commander";

import {
  canPrompt,
  setNonInteractive,
} from "../../domains/schema/migrate/can-prompt";
import { pluginLookAlike } from "../../plugins/catalogue/look-alike";
import { pluginTierOf } from "../../plugins/catalogue/tier";
import type { PluginSiteFacts } from "../../plugins/declaration/fits-site";
import type { PluginPackageDeclaration } from "../../plugins/declaration/format";
import { setUpBefore } from "../agents-setup/plan";
import {
  createContext,
  type CommandContext,
  type GlobalOptions,
} from "../context";
import { endingStatusOf, exitWithError } from "../errors";
import {
  pluginAddFailed,
  pluginAddNeedsApproval,
  pluginAddNeedsConsent,
  pluginAddOnSite,
  pluginHasInstallScript,
} from "../errors/areas/plugins";
import { CliError } from "../errors/cli-error";
import { outputModeOf } from "../render/output-mode";
import { runRendered } from "../render/run-rendered";
import { exitRun } from "../usage-data/exit";
import { answered } from "../utils/prompt-cancelled";

import { apply, askOptionsFirst } from "./add/apply";
import type { ResolvedAddOptions, AddCommandOptions } from "./add/options";
import { applyCommand } from "./add/options";
import type { AddHooks, Planned } from "./add/plan-sections";
import {
  configSection,
  communityOf,
  companionsOf,
  buildSection,
  dependencyBuildScripts,
  refuseInstallInTheClear,
  pinnedName,
} from "./add/plan-sections";
import {
  targetOf,
  projectSite,
  siteFactsOf,
  readToCheck,
} from "./add/read-package";
import { appConsentFor } from "./plugins-add/access";
import { approvalWay } from "./plugins-add/access-record";
import { wasPrintedByStep } from "./plugins-add/apply";
import { plannedEnvVars } from "./plugins-add/env-vars";
import { checkPluginFits, newerFittingVersion } from "./plugins-add/fit-check";
import { optionsFromParent } from "./plugins-add/options-from-parent";
import {
  pluginAddApprovalQuestion,
  pluginAddPlan,
  pluginAddPlanText,
  pluginAddResultText,
  type PluginAddPlan,
} from "./plugins-add/plan";
import { plannedFiles } from "./plugins-add/project-files";
import {
  pluginRegistry,
  type PluginRegistry,
} from "./plugins-add/registry-read";
import {
  dependencyBuildScriptNote,
  installScriptsOf,
} from "./plugins-add/run-install";
import { detectPackageManager } from "./upgrade-packages/package-manager";

export { shellWord, repeatedFlags } from "./add/options";

export type { AddCommandOptions, ResolvedAddOptions } from "./add/options";

export { projectSite } from "./add/read-package";

export type { AddHooks, Planned } from "./add/plan-sections";

export {
  installStep,
  reinstall,
  touchedPaths,
  installedPackages,
} from "./add/apply";

/** The plan's line where Nextly set up the coding tools: the refresh that follows the apply. */
const CODING_TOOLS_REFRESH_NOTE =
  "Once it is added, the coding tools Nextly set up are brought up to date (`nextly agents setup --refresh`), so the plugin's commands get their permission rules: an allow rule for each that changes nothing, an ask rule for each that changes a live site.";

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
  // Coding tools Nextly set up get the plugin's commands' rules once it is added: said in the plan
  // the person approves, as the refresh that adds them follows the apply.
  if (setUpBefore(cwd)) notes.push(CODING_TOOLS_REFRESH_NOTE);
  // The env vars and project files as the project has them now.
  const declared: Partial<PluginPackageDeclaration> =
    check.reading.kind === "declared" ? check.reading.declaration : {};
  const { parse } = await import("@babel/parser");
  await refuseInstallInTheClear(check, read, cwd, registry);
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
  // A required option left out is asked for now, before the install, so a
  // run left at the question has changed nothing.
  const settled = await askOptionsFirst(planned, options);
  const { applied, exitCode, error } = await apply(
    planned,
    cwd,
    settled,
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
  return {
    plan: await withCodingToolsRefreshed(plan, cwd, options, print, context),
    exitCode,
  };
}

/**
 * `plan`, where its apply is done, with the coding tools' entries Nextly wrote brought up to date
 * with the plugin in the config, so its commands get their rules: one that writes never sits under
 * an older read's allow rule. Says what changed through `print`; the document carries how it ended.
 */
async function withCodingToolsRefreshed(
  plan: PluginAddPlan,
  cwd: string,
  options: ResolvedAddOptions,
  print: (lines: string[]) => void,
  context: CommandContext
): Promise<PluginAddPlan> {
  if (plan.applied?.status !== "done") return plan;
  const { refreshCodingTools, nodeRunner } = await import(
    "./upgrade-coding-tools"
  );
  const codingTools = await refreshCodingTools(
    {
      projectDir: cwd,
      dryRun: false,
      after: "plugin",
      ...(options.config === undefined ? {} : { configPath: options.config }),
    },
    {
      runNode: nodeRunner(),
      log: line => print([line]),
      warn: line => context.logger.warn(line),
    }
  );
  return { ...plan, codingTools };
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
