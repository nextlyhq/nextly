/**
 * `nextly agents setup`: sets up the coding tools in use in a project, as the installer's coding
 * tools step does for a new one.
 *
 * For each chosen tool it writes the tool's project MCP file, so the tool starts the project's own
 * `nextly mcp` (`npx --no nextly mcp`, never a version fetched at run time), and the tool's
 * permission rules where it honours them: allow rules for the commands that change nothing, ask
 * rules for the commands that change a live site and for the local server's risky tools, all taken
 * from the operation list's risk levels. A tool that honours no project rules gets nothing, and the
 * plan says why. It adds `@nextlyhq/plugin-mcp` as a development dependency at exactly the project's
 * version of `nextly`, with the project's package manager, and adds nothing where no tool is chosen.
 *
 * One question shows the whole plan first, every file and every entry and rule, with "yes"
 * pre-selected. Without a person to ask, `--yes` takes the plan as shown; `--dry-run` shows it and
 * changes nothing. In each file only Nextly's own entries change (`agents-setup/plan.ts`).
 *
 * `--refresh` brings what Nextly set up before up to date and adds nothing else; `nextly upgrade`
 * runs it with the new release once the packages have moved.
 *
 * @module cli/commands/agents-setup
 * @experimental
 */
import { isAbsolute, normalize, relative, resolve, sep } from "node:path";

import type { Command } from "commander";

import type { ContentView } from "../../operations/core/content/views";
import type { ListedOperation } from "../../operations/list";
import type { PackageManager } from "../../shared/lib/project-package-manager";
import type { EntryChange } from "../agents/mcp-files/file-edit";
import {
  applySetup,
  type Applied,
  type ApplyDeps,
} from "../agents-setup/apply";
import { driftLineFor } from "../agents-setup/drift";
import {
  byHandLines,
  fileStatus,
  offersRules,
  planLines,
  REFRESH_QUESTION,
  RULES_STATEMENT,
  SETUP_QUESTION,
} from "../agents-setup/lines";
import {
  planChangesAnything,
  planSetup,
  readRecordState,
  settledFiles,
  SETUP_PACKAGE,
  type PackageStep,
  type PlannedTool,
  type SetupPlan,
} from "../agents-setup/plan";
import { installedNextlyVersion } from "../agents-setup/project-nextly";
import { recordWith, type SetupRecord } from "../agents-setup/record";
import { ruleSetsOf, type RuleSets } from "../agents-setup/rule-sets";
import { ruleSpelling } from "../agents-setup/rule-spellings";
import {
  findTools,
  SETUP_TOOL_IDS,
  type SetupToolId,
} from "../agents-setup/tools";
import { createContext } from "../context";
import { dryRunLines } from "../dry-run";
import {
  agentsConfigOutsideProject,
  agentsNotAProject,
  agentsSetupNeedsApproval,
  agentsToolUnknown,
} from "../errors/areas/agents";
import { CliError } from "../errors/cli-error";
import { printCliError } from "../errors/report";
import { COMMAND_KINDS } from "../local-owner/setup-only";
import { outputModeOf, type OutputMode } from "../render/output-mode";
import { runRendered, type RunOutcome } from "../render/run-rendered";
import { agentIn } from "../render/terminal";
import { exitRun } from "../usage-data/exit";

import { shellWord } from "./add/options";

/** The command's words after `nextly`. */
const COMMAND = ["agents", "setup"] as const;

/** The operation the command will be on the list, as its `--json` names it. */
const OPERATION = { id: "agents.setup", version: 1 } as const;

/** The options `nextly agents setup` takes. */
export interface AgentsSetupOptions {
  /** `--tools <list>`: comma-separated IDs, or `none`. */
  tools?: string;
  /** False with `--no-rules`. */
  rules?: boolean;
  refresh?: boolean;
  yes?: boolean;
  json?: boolean;
  dryRun?: boolean;
}

/** One file in the report. */
export interface AgentsSetupFileReport {
  readonly file: string;
  readonly part: "mcp" | "rules";
  /** `create`, `edit`, `up to date`, or why it was left alone. */
  readonly status: string;
  readonly changes: readonly EntryChange[];
  /** What the person must know about the file; Grok Build's allowlist warning among them. */
  readonly notes: readonly string[];
  /** For a file Nextly can't edit, what to add by hand; null otherwise. */
  readonly byHand: readonly string[] | null;
  /** Whether this run wrote it. */
  readonly written: boolean;
}

/** What `nextly agents setup` reports, text or `--json`. */
export interface AgentsSetupReport {
  readonly dryRun: boolean;
  readonly refresh: boolean;
  readonly rules: boolean;
  /** Whether the plan was carried out. */
  readonly applied: boolean;
  readonly tools: readonly {
    readonly id: SetupToolId;
    readonly label: string;
    readonly by: string;
    readonly notes: readonly string[];
    readonly files: readonly AgentsSetupFileReport[];
  }[];
  readonly package: (PackageStep & { readonly added: boolean }) | null;
  readonly noRules: readonly { readonly label: string; readonly why: string }[];
  /** What the rules are and are not, where rules are part of the plan; null otherwise. */
  readonly statement: string | null;
  /** Files the plan wrote that the run left alone, and why. */
  readonly leftAlone: readonly {
    readonly file: string;
    readonly why: string;
  }[];
  /** Files a refresh left alone (not on Nextly's record, or gone), and why. */
  readonly skipped: readonly { readonly file: string; readonly why: string }[];
  /** Every file the run wrote, Nextly's record among them. */
  readonly written: readonly string[];
  readonly nextSteps: readonly string[];
  /**
   * Where a coding tool's `nextly` server, as the record leaves it, starts another version than
   * the project's: the line saying so, with the refresh that fixes it; null otherwise.
   */
  readonly drift: string | null;
}

/** What a run needs from outside, replaceable in a test. */
export interface AgentsSetupDeps extends ApplyDeps {
  readonly projectRoot: string;
  /** The coding tool running the command, by agent detection's name, or null. */
  readonly runningAgent: string | null;
  /** Whether a person can be asked: text, a terminal, no coding tool running it. */
  readonly canAsk: boolean;
  ask(question: string): Promise<boolean>;
  /** The plan's lines, shown before the question; text only. */
  show(lines: readonly string[]): void;
  /** The configuration file named with `--config`, as given; undefined where none was. */
  readonly config?: string;
  /** The folder named with `--cwd`, as given; undefined where none was, or it is the shell's own. */
  readonly cwd?: string;
  /** The project's package manager, whose spelling of Nextly's commands the run names. */
  readonly packageManager: PackageManager;
  /** The project's assembled operation list, core's then its plugins', from `config` (from the project folder). */
  operations(config: string | undefined): Promise<readonly ListedOperation[]>;
  /** The commands the project's collections and Singles have of their own, from the same `config`. */
  views(config: string | undefined): Promise<readonly ContentView[]>;
  /** The package step for the project's `nextly` at `version`. */
  packageStep(version: string): PackageStep;
  /** The words of every command still registered by hand, which no allow rule may reach. */
  handCommands(): readonly string[];
}

/** The tools `--tools` names, or a refusal naming the ones Nextly doesn't set up. */
function parseTools(value: string): SetupToolId[] {
  const names = value
    .split(",")
    .map(name => name.trim())
    .filter(name => name !== "");
  if (names.length === 1 && names[0] === "none") return [];
  const known: readonly string[] = SETUP_TOOL_IDS;
  const unknown = names.filter(name => !known.includes(name));
  if (unknown.length > 0 || names.length === 0) {
    throw agentsToolUnknown(
      unknown.length > 0 ? unknown : [value],
      SETUP_TOOL_IDS
    );
  }
  return SETUP_TOOL_IDS.filter(id => names.includes(id));
}

/** One tool's files in the report. */
function fileReports(
  tool: PlannedTool,
  plan: SetupPlan,
  sets: RuleSets,
  written: readonly string[]
): AgentsSetupFileReport[] {
  return tool.files.map(file => ({
    file: file.file,
    part: file.part,
    status: fileStatus(file),
    changes: file.edit.kind === "write" ? file.edit.changes : [],
    notes: file.notes,
    byHand:
      file.edit.kind === "unreadable"
        ? byHandLines(tool, file, sets, plan)
        : null,
    written: written.includes(file.file),
  }));
}

/** What a run did, or nothing for a run that carried out nothing. */
const NOTHING_APPLIED: Applied = { added: false, written: [], leftAlone: [] };

/** The report for `plan`, before or after `applied`. */
function reportOf(
  plan: SetupPlan,
  sets: RuleSets,
  flags: { dryRun: boolean },
  applied: Applied | undefined
): AgentsSetupReport {
  const done = applied ?? NOTHING_APPLIED;
  return {
    dryRun: flags.dryRun,
    refresh: plan.refresh,
    rules: plan.rules,
    applied: applied !== undefined,
    tools: plan.tools.map(tool => ({
      id: tool.id,
      label: tool.label,
      by: tool.by,
      notes: tool.notes,
      files: fileReports(tool, plan, sets, done.written),
    })),
    package:
      plan.package === undefined
        ? null
        : { ...plan.package, added: done.added },
    noRules: plan.noRules,
    statement: offersRules(plan) ? RULES_STATEMENT : null,
    leftAlone: done.leftAlone,
    skipped: plan.skipped.map(({ file, why }) => ({ file, why })),
    written: done.written,
    nextSteps: nextStepsOf(plan, done.written),
    drift: driftOf(plan, applied),
  };
}

/** The drift line for the record as the run leaves it: written by `applied`, or as the plan read it. */
function driftOf(plan: SetupPlan, applied: Applied | undefined): string | null {
  const record: SetupRecord =
    applied === undefined
      ? plan.record
      : recordWith(
          plan.record,
          settledFiles(plan, new Set(applied.written)),
          plan.config
        );
  return driftLineFor(record, plan.version) ?? null;
}

/** What the person does after the files are written. */
function nextStepsOf(
  plan: SetupPlan,
  writtenFiles: readonly string[]
): string[] {
  if (writtenFiles.length === 0) return [];
  const written = new Set(writtenFiles);
  const steps = [
    "Restart your coding tools, so each starts `nextly mcp` from this project.",
  ];
  if (written.has(".mcp.json")) {
    steps.push(
      "Claude Code asks once, in the project, before it starts a server from .mcp.json."
    );
  }
  if (plan.tools.some(tool => tool.id === "codex")) {
    steps.push("Trust this project in Codex, which reads .codex/ only then.");
  }
  if (offersRules(plan)) {
    steps.push(
      `Run Nextly's commands as \`${ruleSpelling(plan.manager)}\`, the spelling the rules match.`
    );
  }
  return steps;
}

/** A report with nothing planned: `line` says why. */
function nothingReport(
  flags: { dryRun: boolean; refresh: boolean; rules: boolean },
  noRules: AgentsSetupReport["noRules"],
  line: string
): AgentsSetupReport {
  return {
    dryRun: flags.dryRun,
    refresh: flags.refresh,
    rules: flags.rules,
    applied: false,
    tools: [],
    package: null,
    noRules,
    statement: null,
    leftAlone: [],
    skipped: [],
    written: [],
    nextSteps: [line],
    drift: null,
  };
}

/** The line for a run that finds no coding tool to set up. */
const NO_TOOL_FOUND =
  "No coding tool found in this project: Nextly looks for .claude/, CLAUDE.md, .mcp.json, .cursor/, .cursorrules and .codex/, and for the coding tool running the command. Name them with `--tools claude-code,cursor,codex`.";

/** The run's flags, each settled once. */
interface RunFlags {
  readonly dryRun: boolean;
  readonly refresh: boolean;
  readonly rules: boolean;
}

/** The line for a refresh that finds nothing Nextly set up. */
const NOTHING_TO_REFRESH =
  "No coding tool here was set up by Nextly, so there is nothing to bring up to date. Run `nextly agents setup` to set them up.";

/**
 * The report for a run with no tool to set up, or undefined where there is one: `--tools none`,
 * or no tool found in use and none named.
 */
function nothingToSetUp(
  flags: RunFlags,
  named: readonly SetupToolId[] | undefined,
  found: ReturnType<typeof findTools>
): AgentsSetupReport | undefined {
  const noRules = found.noRules.map(tool => ({
    label: tool.label,
    why: tool.why,
  }));
  if (named !== undefined && named.length === 0) {
    return nothingReport(
      flags,
      noRules,
      "No coding tool chosen, so nothing was written or added."
    );
  }
  return !flags.refresh && (named ?? found.setup).length === 0
    ? nothingReport(flags, noRules, NO_TOOL_FOUND)
    : undefined;
}

/** The plan for the chosen tools, with the rule sets it was made from. */
async function plannedRun(
  flags: RunFlags,
  chosen: readonly { readonly id: SetupToolId; readonly by: string }[],
  found: ReturnType<typeof findTools>,
  deps: AgentsSetupDeps
): Promise<{ readonly plan: SetupPlan; readonly sets: RuleSets }> {
  const recordState = readRecordState(deps.projectRoot);
  // The configuration named with `--config`, or else the one the record says the entries start
  // with, so a refresh keeps it; from the project folder, as the entries name it.
  const config =
    deps.config === undefined
      ? recordState.record.config
      : fromProject(deps.projectRoot, deps.config);
  // Only a file of the project's own, whichever named it: the entries name it from the root, and a
  // committed record never points this command, or the coding tools, outside the project.
  if (config !== undefined && leavesProject(config)) {
    throw agentsConfigOutsideProject(
      config,
      deps.config === undefined ? "record" : "flag"
    );
  }
  // The configuration first, as every command that loads it: an invalid one is refused alike.
  const sets = ruleSetsOf(
    await deps.operations(config),
    deps.handCommands(),
    await deps.views(config)
  );
  // The version each MCP entry pins, and the package must match.
  const version = installedNextlyVersion(deps.projectRoot);
  if (version === undefined) throw agentsNotAProject(deps.projectRoot);
  const packageStep = flags.refresh ? undefined : deps.packageStep(version);
  const plan = planSetup(
    {
      projectRoot: deps.projectRoot,
      version,
      ...(config === undefined ? {} : { config }),
      manager: deps.packageManager,
      tools: chosen,
      noRules: found.noRules,
      rules: flags.rules,
      refresh: flags.refresh,
      sets,
      ...(packageStep === undefined ? {} : { package: packageStep }),
    },
    recordState
  );
  return { plan, sets };
}

/** Whether `file`, a path from the project folder, leads outside it: absolute, or up past it. */
function leavesProject(file: string): boolean {
  return isAbsolute(file) || normalize(file).split(/[\\/]/)[0] === "..";
}

/**
 * `file`, given as `--config` takes it (from the project folder, or absolute), as a path from the
 * project folder with `/` between its parts: how the entries name it, wherever the project is.
 */
function fromProject(projectRoot: string, file: string): string {
  const root = resolve(projectRoot);
  return relative(root, resolve(root, file)).split(sep).join("/");
}

/**
 * Whether the plan shown may be carried out: `--yes`, or the person's answer. With nobody to ask
 * (`--json`, no terminal, a coding tool running it) and no `--yes`, the refusal, which the run
 * ends with beside the plan, so the plan can be read before it is applied with `--yes`.
 */
async function approved(
  options: AgentsSetupOptions,
  flags: RunFlags,
  mode: OutputMode,
  deps: AgentsSetupDeps
): Promise<boolean | CliError> {
  if (options.yes === true) return true;
  const words = retypedWithYes(options, flags.refresh, deps);
  if (mode === "json") return agentsSetupNeedsApproval("json", words);
  if (!deps.canAsk) return agentsSetupNeedsApproval("terminal", words);
  return deps.ask(flags.refresh ? REFRESH_QUESTION : SETUP_QUESTION);
}

/** Runs `nextly agents setup` with `options`, answering its outcome. */
export async function runAgentsSetup(
  options: AgentsSetupOptions,
  mode: OutputMode,
  deps: AgentsSetupDeps
): Promise<RunOutcome<AgentsSetupReport>> {
  const flags: RunFlags = {
    dryRun: options.dryRun === true,
    refresh: options.refresh === true,
    rules: options.rules !== false,
  };
  // Before anything is read: a name Nextly doesn't know is refused as typed.
  const named =
    options.tools === undefined ? undefined : parseTools(options.tools);
  const found = findTools(deps.projectRoot, deps.runningAgent);
  const nothing = nothingToSetUp(flags, named, found);
  if (nothing !== undefined) return { exitCode: 0, result: nothing };
  const chosen =
    named?.map(id => ({ id, by: "named with --tools" })) ?? found.setup;
  const { plan, sets } = await plannedRun(flags, chosen, found, deps);
  if (mode === "text") deps.show(planLines(plan, sets));
  if (flags.refresh && plan.tools.length === 0 && !planChangesAnything(plan)) {
    return {
      exitCode: 0,
      result: {
        ...reportOf(plan, sets, flags, undefined),
        nextSteps: [NOTHING_TO_REFRESH],
      },
    };
  }
  if (flags.dryRun || !planChangesAnything(plan)) {
    return { exitCode: 0, result: reportOf(plan, sets, flags, undefined) };
  }
  const answer = await approved(options, flags, mode, deps);
  if (answer instanceof CliError) {
    return {
      exitCode: 2,
      result: reportOf(plan, sets, flags, undefined),
      errors: [answer],
    };
  }
  if (!answer) {
    return {
      exitCode: 0,
      result: reportOf(plan, sets, flags, undefined),
      declined: true,
    };
  }
  const applied = await applySetup(plan, deps.projectRoot, deps);
  return { exitCode: 0, result: reportOf(plan, sets, flags, applied) };
}

/**
 * The command as typed, with `--yes`, for the refusal's next step: the folder named with `--cwd`
 * and the configuration file named with `--config` included, so the run it names, from the same
 * shell, sets up the same project from the same configuration as the plan shown.
 */
function retypedWithYes(
  options: AgentsSetupOptions,
  refresh: boolean,
  { cwd, config }: Pick<AgentsSetupDeps, "cwd" | "config">
): string {
  const project = [
    ...flagWords("--cwd", cwd),
    ...flagWords("--config", config),
  ];
  if (refresh) {
    return ["nextly agents setup --refresh", ...project, "--yes"].join(" ");
  }
  return [
    "nextly agents setup",
    ...(options.tools === undefined ? [] : [`--tools ${options.tools}`]),
    ...(options.rules === false ? ["--no-rules"] : []),
    ...project,
    ...(options.json === true ? ["--json"] : []),
    "--yes",
  ].join(" ");
}

/** `flag` and its value as one shell word, which a shell reads back exactly; none without a value. */
function flagWords(flag: string, value: string | undefined): string[] {
  return value === undefined ? [] : [flag, shellWord(value)];
}

/** A dry run's closing lines: each file it would write, and the package it would add first. */
function dryRunOutcome(report: AgentsSetupReport): string[] {
  return dryRunLines({
    changes: report.tools.flatMap(tool =>
      tool.files
        .filter(file => file.status === "create" || file.status === "edit")
        .map(file => ({
          action: file.status === "create" ? "write" : "edit",
          target: file.file,
        }))
    ),
    ...(report.package !== null && report.package.state !== "present"
      ? {
          notes: [
            `A real run would add ${report.package.name} first: ${report.package.install}`,
          ],
        }
      : {}),
  });
}

/** What a run that carried out its plan did. */
function appliedOutcome(report: AgentsSetupReport): string[] {
  return [
    ...(report.package?.added === true
      ? [
          `Added ${report.package.name} ${report.package.version} as a development dependency.`,
        ]
      : []),
    ...(report.written.length > 0
      ? [`Written: ${report.written.join(", ")}.`]
      : []),
    ...report.leftAlone.map(
      alone => `Left alone: ${alone.file}: ${alone.why}.`
    ),
    ...report.nextSteps,
  ];
}

/** The report as text, after the plan the run showed, ending with the drift line where there is one. */
export function outcomeLines(outcome: RunOutcome<AgentsSetupReport>): string[] {
  const report = outcome.result;
  // A refusal says itself, after the plan the run showed.
  if (report === null || (outcome.errors ?? []).length > 0) return [];
  return [
    ...reportLines(report, outcome.declined === true),
    ...(report.drift === null ? [] : [report.drift]),
  ];
}

/** What the report says, by how the run ended. */
function reportLines(report: AgentsSetupReport, declined: boolean): string[] {
  if (report.tools.length === 0) {
    return [
      ...report.noRules.map(
        tool => `${tool.label}: nothing written: ${tool.why}.`
      ),
      ...report.nextSteps,
    ];
  }
  if (report.dryRun) return dryRunOutcome(report);
  if (declined) return ["Nothing was changed."];
  if (report.applied) return appliedOutcome(report);
  return [
    report.refresh
      ? "Nothing to change: Nextly's entries are up to date."
      : "Nothing to change: the coding tools are set up already.",
  ];
}

/** The codes that refuse a run before anything changed. */
const REFUSED_BEFORE_ANY_CHANGE: ReadonlySet<string> = new Set([
  "AGENTS_SETUP_NEEDS_APPROVAL",
  "AGENTS_TOOL_UNKNOWN",
  "AGENTS_NOT_A_PROJECT",
  "AGENTS_CONFIG_OUTSIDE_PROJECT",
]);

/** The exit code a run that ended with `error` ends with: 2 for a refusal before anything changed. */
function exitStatusOf(error: unknown): 1 | 2 {
  return error instanceof CliError && REFUSED_BEFORE_ANY_CHANGE.has(error.code)
    ? 2
    : 1;
}

/** The one question at the terminal, with "yes" pre-selected. */
export async function askAtTerminal(question: string): Promise<boolean> {
  const clack = await import("@clack/prompts");
  const { answered } = await import("../utils/prompt-cancelled");
  return answered(
    await clack.confirm({ message: question, initialValue: true })
  );
}

/** The operations and own commands of the project in `projectRoot`, or core's alone outside one. */
async function projectCommandsIn(
  projectRoot: string,
  config: string | undefined
) {
  const { loadProjectConfig, projectOperations } = await import(
    "../../operations/core/discover/catalogue"
  );
  const project = await loadProjectConfig(projectRoot, config);
  return projectOperations({
    plugins: project?.plugins ?? [],
    entities: project?.entities ?? [],
  });
}

/** The real outside world: the terminal, the project's configuration, the package manager. */
async function realDeps(
  projectRoot: string,
  given: { readonly cwd?: string; readonly config?: string },
  mode: OutputMode,
  logger: { info(line: string): void }
): Promise<AgentsSetupDeps> {
  const runningAgent = await agentIn(process.env);
  const { canPrompt } = await import("../../domains/schema/migrate/can-prompt");
  const { findMcpPackage, mcpInstallFor, runMcpInstall } = await import(
    "./mcp-package"
  );
  const { detectPackageManager } = await import(
    "../../shared/lib/project-package-manager"
  );
  /** What the project adds to core's commands, its configuration loaded once for both. */
  const made = new Map<
    string | undefined,
    ReturnType<typeof projectCommandsIn>
  >();
  const commandsOf = (config: string | undefined) => {
    const known = made.get(config) ?? projectCommandsIn(projectRoot, config);
    made.set(config, known);
    return known;
  };
  return {
    projectRoot,
    ...(given.config === undefined ? {} : { config: given.config }),
    ...(given.cwd === undefined || projectRoot === process.cwd()
      ? {}
      : { cwd: given.cwd }),
    packageManager: detectPackageManager(projectRoot).manager,
    runningAgent,
    canAsk: mode === "text" && canPrompt() && runningAgent === null,
    ask: askAtTerminal,
    show: lines => {
      for (const line of lines) logger.info(line);
    },
    operations: async config => (await commandsOf(config)).operations,
    views: async config => (await commandsOf(config)).views,
    handCommands: () => Object.keys(COMMAND_KINDS),
    packageStep: version => {
      const found = findMcpPackage(projectRoot, version);
      const install = mcpInstallFor(projectRoot, version);
      return {
        name: SETUP_PACKAGE,
        version,
        state:
          found.kind === "found"
            ? "present"
            : found.kind === "missing"
              ? "missing"
              : "other-version",
        ...(found.kind === "other-version" ? { found: found.version } : {}),
        install: install.text,
      };
    },
    install: step =>
      runMcpInstall(
        mcpInstallFor(projectRoot, step.version),
        `no coding tool's file was written, and ${step.name} may be installed in part. Run \`nextly agents setup\` again.`
      ),
  };
}

/** The action of `nextly agents setup`, loaded when it runs. */
export async function agentsSetupAction(
  options: AgentsSetupOptions,
  command: Command
): Promise<void> {
  const globals = command.optsWithGlobals<{ cwd?: string; config?: string }>();
  const context = createContext(globals);
  const mode = outputModeOf(options, process.env);
  const exitCode = await runRendered<AgentsSetupReport>({
    operation: OPERATION,
    command: COMMAND,
    mode,
    run: async () => {
      try {
        const deps = await realDeps(context.cwd, globals, mode, context.logger);
        return await runAgentsSetup(options, mode, deps);
      } catch (error) {
        return { exitCode: exitStatusOf(error), result: null, errors: [error] };
      }
    },
    renderText: outcome => {
      for (const line of outcomeLines(outcome)) context.logger.info(line);
      for (const error of outcome.errors ?? [])
        printCliError(context.logger, error);
    },
  });
  await exitRun(exitCode);
}
