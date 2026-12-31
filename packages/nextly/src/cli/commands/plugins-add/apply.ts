/**
 * The apply of `nextly plugins add`: the approved plan, made as one step, and
 * the way back when any part of it fails or the run is stopped.
 *
 * The order: a copy of every project file the plan may touch, then the
 * install, the declaration checked against the plugin's own definition, the
 * config, the env vars, the project files, the record of the access
 * approved, the build step, the types, the
 * config loaded with the plugin in it, and only then the database, and the
 * health check last. Every file step
 * comes before the first database change, so most failures need no database
 * work at all.
 *
 * When a step fails, or the run is stopped (Ctrl+C, a request to end, a
 * closed terminal), every file in the copy is put back as it was,
 * `package.json` and the lockfile included, and `node_modules` is installed
 * again from the restored lockfile. The result names the step and why. What
 * the database step changed is undone by that step, not here.
 *
 * @module cli/commands/plugins-add/apply
 */
import { relative } from "node:path";

import { NextlyError } from "../../../errors/nextly-error";
import type { PluginPackageDeclaration } from "../../../plugins/declaration/format";
import { readPluginPackageDeclaration } from "../../../plugins/declaration/read";
import { NO_PLUGIN_CONSENT } from "../../../plugins/plugin-consent";
import type { CommandContext } from "../../context";
import {
  pluginAddAccessDiffers,
  pluginAddConsentNameDiffers,
} from "../../errors/areas/plugins";
import { CliError } from "../../errors/cli-error";
import { forTerminal } from "../../errors/messages";
import { onCliErrorReported } from "../../errors/report";

import {
  accessDifferences,
  CONSENT_KINDS,
  consentLines,
  declarationIn,
  type DeclaredAccess,
} from "./access";
import {
  accessRecordOf,
  approvedByText,
  whoApproves,
  writeAccessRecord,
  type ApprovalWay,
  type ApproverSources,
} from "./access-record";
import { addEnvVars } from "./env-vars";
import { environmentReadElsewhere } from "./environment-elsewhere";
import {
  takeFileSnapshot,
  type FileSnapshot,
  type SnapshotPaths,
} from "./file-snapshot";
import type { HealthCheckItem } from "./health-check";
import { findInstalledPackage } from "./installed-package";
import {
  allOf,
  PLUGIN_ADD_APPLY_STEPS,
  type PluginAddApplied,
  type PluginAddApplyStep,
} from "./plan";
import { addProjectFiles } from "./project-files";

/** How a step that did not fail ended. */
export interface StepDone {
  outcome: "done" | "skipped" | "left-to-build";
  detail?: string;
  /** The health check's items, for the health step. */
  health?: HealthCheckItem[];
}

/** One step of the apply, and the work it does. */
export interface ApplyStep {
  step: PluginAddApplyStep;
  run(): Promise<StepDone>;
  /**
   * Whether a stop signal ends the step at once: a step that may wait at a
   * prompt, and starts nothing that must finish before the files are put
   * back. Any other step finishes, or stops what it started, first.
   */
  stopsAtOnce?: boolean;
}

/** A step that ended because the run was stopped while it ran. */
export class ApplyStopped extends Error {
  constructor() {
    super("The run was stopped.");
    this.name = "ApplyStopped";
  }
}

/** A step whose failure carries items to report beside its reason, as the health check's. */
export class HealthCheckFailed extends Error {
  constructor(
    message: string,
    readonly health: HealthCheckItem[]
  ) {
    super(message);
    this.name = "HealthCheckFailed";
  }
}

/**
 * A step's code that ended the process (`process.exit`), as the commands the
 * steps reuse do on a failure. Caught as the step's failure, so the way back
 * still runs; the run then ends with the same code.
 *
 * `reported` is the error that code printed before it exited (a reused command
 * prints its error and exits, so the exit alone says nothing of why): the
 * run's own summary and its `--json` document name it, not only the code.
 */
class StepEndedRun extends Error {
  constructor(
    readonly code: number,
    readonly reported?: CliError
  ) {
    super(
      reported === undefined
        ? `It ended with exit code ${code}.`
        : `${reported.what} ${reported.why}`
    );
    this.name = "StepEndedRun";
  }
}

/**
 * The errors a step printed and that became its failure, as `failureOf` redacted them: the
 * command prints each once, where the step printed it, and not again when the run ends on it.
 */
const printedByStep = new WeakSet<CliError>();

/** Whether `error` is one a step already printed, which the run ends on without printing again. */
export function wasPrintedByStep(error: unknown): boolean {
  return error instanceof CliError && printedByStep.has(error);
}

/**
 * `error` with its words as a terminal may show them (`forTerminal`): the run's summary and its
 * `--json` document repeat them, and a reused command's error can quote a database address or a
 * path from the configuration it read.
 */
function redacted(error: CliError): CliError {
  return new CliError(
    error.code,
    {
      what: forTerminal(error.what),
      why: forTerminal(error.why),
      next: forTerminal(error.next),
    },
    error
  );
}

/** The exit code of an interrupt: 128 + SIGINT. */
const STOPPED_EXIT = 130;

/** The signals that stop the run. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * What the apply holds while it runs, from the copy to the end of the way
 * back: a stop signal recorded rather than ending the process, and
 * `process.exit` made a failure of the step under way.
 *
 * The commands the steps reuse end the run on their own failures (type
 * generation, the database step), and a cancelled prompt ends it from a
 * timer, outside any step's call; either way the files must be put back
 * first. A call within a step's own code still stops that code (it throws);
 * a call from anywhere else, which then reaches the process as an uncaught
 * error, is taken as that step's failure and goes no further.
 */
interface ApplyGuard {
  /** Whether a stop signal came. */
  stopped(): boolean;
  /**
   * `work` raced against the run ending: `process.exit` rejects it with the
   * code; a stop signal rejects it too where `stopsAtOnce`, for a step that
   * waits on nothing that must finish first, such as a prompt.
   */
  during<T>(work: () => Promise<T>, stopsAtOnce: boolean): Promise<T>;
  release(): void;
}

/** Takes hold of the stop signals and `process.exit` for the apply. */
function holdRun(): ApplyGuard {
  let stopped = false;
  let endStep: ((error: Error) => void) | undefined;
  let stopsAtOnce = false;
  // The error the step under way printed last, which an exit after it ends the step with.
  let reported: CliError | undefined;
  const stopListening = onCliErrorReported(error => {
    reported = error;
  });
  const onSignal = (): void => {
    stopped = true;
    if (stopsAtOnce) endStep?.(new ApplyStopped());
  };
  // The property as it was, put back as it was, whatever stands there now.
  const exit = Object.getOwnPropertyDescriptor(process, "exit");
  const putBack = (): void => {
    process.off("uncaughtException", onUncaught);
    process.off("unhandledRejection", onUncaught);
    if (exit !== undefined) Object.defineProperty(process, "exit", exit);
  };
  // Any other uncaught error is handed back to Node, which ends the run with
  // it as it would have: thrown again once nothing here listens.
  const onUncaught = (error: unknown): void => {
    if (error instanceof StepEndedRun) return;
    putBack();
    setImmediate(() => {
      throw error;
    });
  };
  process.exit = (code?: string | number | null): never => {
    const ended = new StepEndedRun(
      Number(code ?? process.exitCode ?? 0),
      reported
    );
    endStep?.(ended);
    throw ended;
  };
  for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUncaught);
  return {
    stopped: () => stopped,
    async during<T>(work: () => Promise<T>, atOnce: boolean): Promise<T> {
      const ended = new Promise<never>((_, reject) => {
        endStep = reject;
      });
      stopsAtOnce = atOnce;
      // Each step starts with nothing printed: an error a step before it
      // printed is not this one's.
      reported = undefined;
      try {
        return await Promise.race([work(), ended]);
      } finally {
        endStep = undefined;
        stopsAtOnce = false;
      }
    },
    release() {
      for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
      stopListening();
      putBack();
    },
  };
}

/** A failure's reason, with what the person does when `node_modules` could not be installed again. */
export function reinstallFailedReason(reason: string): string {
  return `${reason} node_modules could not be installed again from the restored lockfile: run your package manager's install.`;
}

/** A failure's reason, in words. */
function reasonOf(error: unknown): string {
  if (error instanceof Error && "what" in error) {
    const { what, why } = error as Error & { what?: unknown; why?: unknown };
    return [what, why].filter(part => typeof part === "string").join(" ");
  }
  return error instanceof Error ? error.message : String(error);
}

export interface ApplyInput {
  cwd: string;
  /** Every file and folder the plan may touch, kept before any step runs. */
  touches: SnapshotPaths;
  /** The steps, in the order `PLUGIN_ADD_APPLY_STEPS` gives. */
  steps: readonly ApplyStep[];
  /**
   * Installs `node_modules` again from the restored lockfile, after a failure
   * past the install's start: `ran` when it finished, `failed` when it did
   * not, `not-needed` where the package manager never ran.
   */
  reinstall: () => Promise<"ran" | "failed" | "not-needed">;
  /** Each planned package as `node_modules` has it after the run. */
  installedPackages: () => Promise<PluginAddApplied["packages"]>;
}

/** What the apply did, and the exit code a failed or stopped run ends with. */
export interface ApplyOutcome {
  applied: Omit<PluginAddApplied, "differences" | "next" | "remove">;
  /** 0 when done, 1 on a failure, 130 when stopped, or the code a step ended the run with. */
  exitCode: number;
  /** What the failed step threw. */
  error?: unknown;
}

/** Why the apply stopped short: the step, the reason, the exit code and what it threw. */
interface Failure {
  step: PluginAddApplyStep;
  reason: string;
  exitCode: number;
  error?: unknown;
}

/** The failure `error` at `step` makes, a stop counted as one. */
function failureOf(
  step: PluginAddApplyStep,
  error: unknown,
  stopped: boolean
): Failure {
  const stop =
    stopped ||
    error instanceof ApplyStopped ||
    (error instanceof StepEndedRun && error.code === STOPPED_EXIT);
  if (stop) {
    return {
      step,
      reason: "The run was stopped.",
      exitCode: STOPPED_EXIT,
      error,
    };
  }
  const ended = error instanceof StepEndedRun && error.code !== 0;
  // A reused command that printed its error and exited fails the step with that error.
  const reported =
    error instanceof StepEndedRun && error.reported !== undefined
      ? redacted(error.reported)
      : undefined;
  if (reported !== undefined) printedByStep.add(reported);
  return {
    step,
    // With its code, so a reader of the result alone can look it up.
    reason: forTerminal(
      reported === undefined
        ? reasonOf(error)
        : `${reasonOf(reported)} (${reported.code})`
    ),
    exitCode: ended ? error.code : 1,
    error: reported ?? error,
  };
}

/** What the steps left: each step's outcome, the health check's items, and any failure. */
interface StepsRun {
  steps: PluginAddApplied["steps"];
  health: HealthCheckItem[];
  failure?: Failure;
}

/**
 * Runs one step, recording how it ended in `at` and its health items in
 * `run`; answers the failure it met, a stop during it included.
 */
async function runStep(
  work: ApplyStep,
  at: PluginAddApplied["steps"][number],
  run: StepsRun,
  guard: ApplyGuard
): Promise<Failure | undefined> {
  const stopped = () => guard.stopped();
  try {
    const done = await guard.during(
      () => work.run(),
      work.stopsAtOnce === true
    );
    at.outcome = done.outcome;
    at.detail = done.detail ?? null;
    run.health = done.health ?? run.health;
    if (stopped()) throw new ApplyStopped();
    return undefined;
  } catch (error) {
    if (error instanceof HealthCheckFailed) run.health = error.health;
    const failure = failureOf(work.step, error, stopped());
    at.outcome = "failed";
    at.detail = failure.exitCode === STOPPED_EXIT ? "stopped" : failure.reason;
    return failure;
  }
}

/** Runs each step in order until one fails or the run is stopped. */
async function runSteps(
  input: readonly ApplyStep[],
  guard: ApplyGuard
): Promise<StepsRun> {
  const run: StepsRun = {
    steps: PLUGIN_ADD_APPLY_STEPS.filter(step =>
      input.some(each => each.step === step)
    ).map(step => ({ step, outcome: "not-run", detail: null })),
    health: [],
  };
  for (const work of input) {
    const at = run.steps.find(each => each.step === work.step);
    if (at === undefined) continue;
    run.failure = guard.stopped()
      ? failureOf(work.step, undefined, true)
      : await runStep(work, at, run, guard);
    if (run.failure !== undefined) return run;
  }
  return run;
}

/**
 * Applies the plan: takes the copy, runs each step in order, and on a
 * failure or a stop puts every file back and installs again from the
 * restored lockfile when the install had run.
 */
export async function applyPlan(input: ApplyInput): Promise<ApplyOutcome> {
  const snapshot = await takeFileSnapshot(input.cwd, input.touches);
  // Held until the way back is done: an exit a step set off (a cancelled
  // prompt's timer) must not end the run while the files go back.
  const guard = holdRun();
  try {
    return await finish(input, snapshot, await runSteps(input.steps, guard));
  } finally {
    guard.release();
  }
}

/** The outcome of the steps: done, or the files put back and `node_modules` installed again. */
async function finish(
  input: ApplyInput,
  snapshot: FileSnapshot,
  { steps, health, failure }: StepsRun
): Promise<ApplyOutcome> {
  if (failure === undefined) {
    return {
      applied: {
        status: "done",
        steps,
        failedStep: null,
        reason: null,
        packages: await input.installedPackages(),
        health,
        restored: [],
        reinstalled: false,
      },
      exitCode: 0,
    };
  }
  const first = await snapshot.restore();
  // After the restore, the lockfile says again what `node_modules` should
  // hold; only an install that ran can have changed it. The install may
  // write files again (npm writes a lockfile where there was none), so the
  // copy is put back once more after it.
  const reinstall = await input.reinstall();
  const again = await snapshot.restore();
  const restored = [...new Set([...first, ...again])].sort();
  return {
    applied: {
      status: failure.exitCode === STOPPED_EXIT ? "stopped" : "failed",
      steps,
      failedStep: failure.step,
      reason:
        reinstall === "failed"
          ? reinstallFailedReason(failure.reason)
          : failure.reason,
      packages: [],
      health,
      restored,
      reinstalled: reinstall === "ran",
    },
    exitCode: failure.exitCode,
    error: failure.error,
  };
}

/**
 * The database step: the plugin's schema and its install step, applied to
 * the database the environment names, as `nextly plugins install <name>`
 * applies them. The copy taken first, the site migration for what the plugin
 * contributes, and undoing them on a failure belong to this step and are not
 * made here yet.
 *
 * A database `nextly migrate` has not prepared yet, or environment files read
 * from another folder than the project's, leave it to the build, which runs
 * the step the build script now has.
 */
export async function runDatabaseStep(
  pluginName: string,
  options: { cwd?: string; config?: string },
  context: CommandContext
): Promise<StepDone> {
  const project = options.cwd ?? process.cwd();
  const environment = environmentReadElsewhere(project);
  if (environment !== undefined) {
    return {
      outcome: "left-to-build",
      detail: `the environment files were read from ${environment}, not this project, so its build applies it`,
    };
  }
  const { isDatabaseNotMigrated, runPluginInstall } = await import(
    "../plugin-lifecycle-runner"
  );
  try {
    await runPluginInstall(
      pluginName,
      { config: options.config, cwd: options.cwd },
      context
    );
    return { outcome: "done" };
  } catch (error) {
    if (!isDatabaseNotMigrated(error)) throw error;
    return {
      outcome: "left-to-build",
      detail: `this database has not been migrated yet; run "nextly migrate", then "nextly plugins install ${pluginName}", or let the build apply it`,
    };
  }
}

/**
 * The env step: each variable the plugin reads that has no value added to
 * the local env file and `.env.example`, without a value and without
 * overwriting a line. What it writes is in the copy the apply took, so a
 * later failure puts the files back.
 */
export async function runEnvStep(
  cwd: string,
  packageName: string,
  declared: PluginPackageDeclaration["env"]
): Promise<StepDone> {
  if (declared === undefined || declared.length === 0) {
    return { outcome: "skipped", detail: "it reads no env vars" };
  }
  const { added, kept, files, left } = await addEnvVars(
    cwd,
    packageName,
    declared
  );
  const parts = [
    ...(left === null
      ? []
      : [
          `left to you, as the plan says: ${allOf(left.names)} (${left.reason})`,
        ]),
    ...(added.length > 0 && files.length > 0
      ? [`added ${allOf(added)} to ${allOf(files)}, to fill in`]
      : []),
    ...(added.length > 0 && files.length === 0
      ? [
          `${allOf(added)} ${added.length === 1 ? "is" : "are"} in the env files already, to fill in`,
        ]
      : []),
    ...(kept.length > 0 ? [`${allOf(kept)} kept as set`] : []),
  ];
  return {
    outcome: files.length > 0 ? "done" : "skipped",
    detail: parts.join("; "),
  };
}

/**
 * The files step: each file the plugin declares copied from its installed
 * package, never over a file that is there, an existing file wrapped where
 * that is safe, and each file added recorded beside the config. What it
 * writes is in the copy the apply took, so a later failure removes it again.
 */
export async function runFilesStep(input: {
  cwd: string;
  packageName: string;
  declaration: Pick<PluginPackageDeclaration, "files" | "conflictingFiles">;
  recordFile: string;
}): Promise<StepDone> {
  const { declaration } = input;
  if ((declaration.files ?? []).length === 0) {
    return { outcome: "skipped", detail: "it adds no project files" };
  }
  const installed = await findInstalledPackage(input.cwd, input.packageName);
  if (installed === undefined) {
    throw NextlyError.conflict({
      reason: "state",
      message: `${input.packageName} is not installed, so its files can't be copied from it.`,
    });
  }
  const { parse } = await import("@babel/parser");
  const { added, wrapped, left } = await addProjectFiles({
    cwd: input.cwd,
    packageName: input.packageName,
    packageDir: installed.dir,
    declaration,
    parser: parse,
    recordFile: input.recordFile,
  });
  const yours = left.filter(each => each.change !== "conflict");
  const parts = [
    ...(added.length > 0 ? [`added ${allOf(added)}`] : []),
    ...(wrapped.length > 0 ? [`wrapped ${allOf(wrapped)}`] : []),
    ...(yours.length > 0
      ? [
          `left to you, as the plan says: ${allOf(yours.map(each => each.path))}`,
        ]
      : []),
  ];
  return {
    outcome: added.length + wrapped.length > 0 ? "done" : "skipped",
    detail: parts.length === 0 ? "nothing to add" : parts.join("; "),
  };
}

/**
 * Refuses a record file that leads out of the project, or into `.git` or
 * `node_modules`, before anything is written to it: the files writer's own
 * check of the record, run with no files to add, so the access step holds
 * the record to the same rule whether or not the plugin adds any.
 */
async function checkRecordDestination(
  cwd: string,
  recordFile: string
): Promise<void> {
  const { parse } = await import("@babel/parser");
  await addProjectFiles({
    cwd,
    packageName: "",
    packageDir: cwd,
    declaration: {},
    parser: parse,
    recordFile,
  });
}

/**
 * The access step: what the plugin was approved to access, for the version
 * installed, and who approved it, recorded beside the config in the record
 * file the files step keeps. The file is in the copy the apply took, so a
 * later failure puts it back as it was.
 */
export async function runAccessStep(input: {
  cwd: string;
  /** The config `--config` names, read for the database the person is looked up in. */
  config?: string;
  packageName: string;
  /**
   * The declaration as the installed package has it, checked against the
   * plan's by the declaration step; undefined for a package without one.
   */
  declaration: DeclaredAccess | undefined;
  /** How the plan was approved. */
  how: ApprovalWay;
  /** The record file, from `pluginRecordFile`. */
  recordFile: string;
  /** Where who approved is read from: this machine's, unless a test stands in. */
  sources?: ApproverSources;
}): Promise<StepDone> {
  await checkRecordDestination(input.cwd, input.recordFile);
  const installed = await findInstalledPackage(input.cwd, input.packageName);
  const version = installed?.manifest.version;
  const by = await whoApproves(
    { cwd: input.cwd, config: input.config },
    input.sources
  );
  await writeAccessRecord(
    input.recordFile,
    input.packageName,
    accessRecordOf(
      typeof version === "string" ? version : null,
      input.declaration,
      { ...by, how: input.how }
    )
  );
  return {
    outcome: "done",
    detail: `recorded in ${relative(input.cwd, input.recordFile)}, approved by ${approvedByText(by)} (${input.how})`,
  };
}

/**
 * Refuses the installed package where its declaration names other access
 * than the one the plan was read from and the person approved: an override,
 * a workspace link or another registry can install another package.json.
 * Read from that package.json on disk, before anything imports the plugin,
 * so none of its code runs, at import or in its factory, for access nobody
 * approved. A package that is not installed, or whose declaration cannot be
 * read, is refused by the registration's own reader, which also runs before
 * any import, in its own words.
 */
export async function checkInstalledAccess(input: {
  cwd: string;
  packageName: string;
  planned: DeclaredAccess | undefined;
}): Promise<void> {
  const found = await findInstalledPackage(input.cwd, input.packageName);
  if (found === undefined) return;
  const reading = readPluginPackageDeclaration(found.manifest);
  if (reading.kind === "invalid" || reading.kind === "newer-format") return;
  const differences = accessDifferences(input.planned, declarationIn(reading));
  if (differences.length > 0) {
    throw pluginAddAccessDiffers(input.packageName, differences);
  }
}

/**
 * Refuses the installed package where it asks for access only the app's
 * config grants under a plugin name other than its package's, the name the
 * plan's consent line lists. The name is the one the plugin's own definition
 * gives it, so this runs once the plugin is read, after `checkInstalledAccess`.
 */
export function checkConsentName(input: {
  packageName: string;
  /** The name the plugin's own definition gives it, as the config's loader lists it. */
  pluginName: string;
  installed: DeclaredAccess | undefined;
}): void {
  const asked = CONSENT_KINDS.filter(
    kind => input.installed?.access?.[kind] === true
  );
  if (asked.length > 0 && input.pluginName !== input.packageName) {
    // The lines the plan named, or would have, for the package's name alone.
    throw pluginAddConsentNameDiffers(
      input.packageName,
      input.pluginName,
      consentLines(asked, input.packageName, NO_PLUGIN_CONSENT)
    );
  }
}
