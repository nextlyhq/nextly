/**
 * The command line's runner for the commands built from the operation list: each run of a built
 * command goes through the one run path, as the person the command line's gate settled.
 *
 * A run, in order:
 * 1. the door, from where the run would reach: `--site`, or `NEXTLY_SITE` in the process
 *    environment, names a saved site, and the run goes to its command door instead
 *    (`cli/door-client/site-run`), with no database named, read or opened, so a live
 *    `DATABASE_URL` is never a way round a shut door; a database not on this machine is a live site,
 *    reached only through its command door or from its deploy pipeline, so outside one it is
 *    refused naming `--site` (exit 2), and inside one the deployment's door is not reachable yet
 *    (exit 1); otherwise the person's own machine. A door the operation does not run on is
 *    refused (exit 2). All of this before anything is read;
 * 2. the input, from the command's input flags (`cli/render/input-flags.ts`);
 * 3. the project's configuration, then the database: the command line's gate settles who the
 *    run acts as at that first connection, or ends the run with its refusal. Project work, which
 *    reaches no site data, skips this step and every database check of step 1: it runs as no one
 *    on the person's machine, with no configuration loaded and no database named or opened;
 * 4. the run path (`runOperation`, through the list's `run`) as that person, with the site's data
 *    reached through the Direct API booted on the same connection, checked as the person;
 * 5. the outcome written as the JSON document or as text (the operation's own `text` where it
 *    gives one), and the run ends with its exit code from the one table (`RUN_EXIT_CODES`).
 *
 * A long operation's run starts in the background (`started`). Unless given `--no-wait`, the
 * command line then waits for it, driving its passes from this process (`operations/long/drive`)
 * with its progress on standard error, and ends as the run does; `nextly jobs resume` waits the
 * same way. Ctrl+C stops the wait, never the run: the two commands that check and cancel it are
 * printed, and the command ends with 130.
 *
 * The operation's own code may ask a question at the person's terminal, through the prompts that
 * ask `canPrompt` first: off for `--non-interactive` and for a detected agent, so such a run stops
 * and names the flag instead. Under `--json` a question goes to standard error, with everything
 * else the run says on its way.
 *
 * Who the run acts as comes only from the gate's own answer (`runGateAnswer`): no one only where
 * the gate answered that the database has no administrator yet.
 *
 * Loaded only when a built command runs.
 *
 * @module operations/run/cli
 * @experimental
 */
import type { Command } from "commander";

import { heldLines } from "../../cli/approval-wait";
import { withoutControls } from "../../cli/commands/login-site";
import type { GlobalOptions } from "../../cli/context";
import { runTargetOf } from "../../cli/door-client/target";
import { DRY_RUN_DONE } from "../../cli/dry-run";
import { readFurtherEnvironment } from "../../cli/environment";
import { reportCliError } from "../../cli/errors/report";
import { projectOutsideRun } from "../../cli/project-folder";
import { commandInput } from "../../cli/render/input-flags";
import {
  documentTargetOf,
  type RunOutcome,
} from "../../cli/render/json-document";
import {
  runOperationCommand,
  type TextRun,
  type TextStyle,
} from "../../cli/render/run-operation";
import { startedLines } from "../../cli/render/wait";
import { exitRun } from "../../cli/usage-data/exit";
import type { OperationDefinition } from "../definition";
import { assembleOperationList, type OperationList } from "../list";

import { SITE_ACTIVITY_LOG } from "./activity";
import { LOCAL_AND_DEPLOY_APPROVALS } from "./approval";
import {
  endedEarly,
  planLines,
  renderedOutcome,
  type ShownPlan,
} from "./cli-outcome";
import { RUN_EXIT_CODES } from "./request";

/** What a built command's run is handed: the operation, and the command Commander parsed. */
type CommandRunner = (
  operation: OperationDefinition,
  command: Command
) => Promise<void>;

/**
 * The refusal of a run given a flag its command keeps for work it no longer does
 * (`retiredFlags`), before anything is read: the flag is taken only so the run can say what does
 * that work now, and the run changes nothing (exit 1). Undefined where no such flag was typed.
 */
async function retiredFlagGiven(
  operation: OperationDefinition,
  command: Command
): Promise<RunOutcome<unknown> | undefined> {
  const retired = operation.retiredFlags;
  if (retired === undefined) return undefined;
  const given = command.options.some(
    option =>
      retired.flags.includes(option.flags) &&
      command.getOptionValueSource(option.attributeName()) === "cli"
  );
  if (!given) return undefined;
  // A refusal that can't be made still ends the run here, with what stopped it.
  const error: unknown = await retired
    .refusal()
    .catch((failure: unknown) => failure);
  // Project work names no database; any other run names the one it would have used.
  return operation.permission.kind === "project"
    ? {
        exitCode: RUN_EXIT_CODES.invalid,
        result: null,
        errors: [error],
        target: documentTargetOf("local", undefined),
      }
    : endedEarly("local", RUN_EXIT_CODES.invalid, error);
}

/**
 * Runs `operation` for the parsed `command` on the person's machine, through `list`'s run path,
 * and answers how it ended, handing its whole plan, where it has one, to `keepPlan` for its text:
 * the document carries only part of it. Never throws: anything thrown is a run that could not
 * run (exit 1).
 */
async function commandOutcome(
  list: () => Promise<OperationList>,
  operation: OperationDefinition,
  command: Command,
  keepPlan: (plan: ShownPlan) => void
): Promise<RunOutcome<unknown>> {
  // First: a flag kept only to say where its work went ends the run before anything is read.
  return (
    (await retiredFlagGiven(operation, command)) ??
    runOutcome(list, operation, command, keepPlan)
  );
}

/**
 * `commandOutcome` once no retired flag was given: the run, by where it reaches. Each of the two
 * ways to a site's data is loaded here, where a run takes it, so project work (`nextly info`,
 * `nextly sites list`) starts without the site's code.
 */
async function runOutcome(
  list: () => Promise<OperationList>,
  operation: OperationDefinition,
  command: Command,
  keepPlan: (plan: ShownPlan) => void
): Promise<RunOutcome<unknown>> {
  const globals = command.optsWithGlobals<GlobalOptions & { site?: string }>();
  // Project work reaches no site data, so it takes none of what reaching it needs: no database
  // setting, no configuration, no connection, no gate, no boot.
  if (operation.permission.kind === "project") {
    return projectOutcome(list, operation, command, keepPlan, globals);
  }
  // A saved site is reached through its door alone: no database setting is read for it.
  const target = runTargetOf(command);
  if (target.kind === "site") {
    const { savedSiteOutcome } = await import("./cli-saved-site");
    return savedSiteOutcome(
      operation,
      command,
      target.name,
      globals.cwd ?? process.cwd(),
      keepPlan
    );
  }
  const { thisMachineOutcome } = await import("./cli-this-machine");
  return thisMachineOutcome(list, operation, command, keepPlan);
}

/**
 * `run`, in the project folder `cwd` names (`--cwd`), and back in the folder the run started in
 * after: project work reads and writes files of the project it is pointed at, such as its
 * saved-sites file, and reads its environment files as every command entering another folder
 * does (`readFurtherEnvironment`), so the configuration it evaluates and the database it names are
 * that project's. A folder that can't be entered throws, before anything is read.
 */
async function inProject<T>(
  cwd: string | undefined,
  run: () => Promise<T>
): Promise<T> {
  const startedIn = process.cwd();
  // Whether `--cwd` names another folder than the one the run started in is
  // asked of `projectOutsideRun`, the one answer to it, through any link.
  if (cwd === undefined || projectOutsideRun(cwd) === undefined) return run();
  readFurtherEnvironment(cwd);
  process.chdir(cwd);
  try {
    return await run();
  } finally {
    process.chdir(startedIn);
  }
}

/**
 * Runs the project operation `operation` for the parsed `command` on the person's machine: the
 * work changes only files on this machine and reads or changes no site data, so nothing of the
 * site is reached for it. No database setting is read and none is opened, so a database named
 * elsewhere, or none at all, never refuses it; no configuration is loaded, so it runs outside any
 * project; and no gate is met, since the gate asks who acts on the site's data. It asks as no one:
 * the run path holds a project operation to the person's own machine and gives it no handle to
 * the site. It runs in the folder `--cwd` names (`inProject`), and is handed the configuration
 * file `--config` names, where one is named. Never throws: anything thrown is a
 * run that could not run (exit 1).
 */
async function projectOutcome(
  list: () => Promise<OperationList>,
  operation: OperationDefinition,
  command: Command,
  keepPlan: (plan: ShownPlan) => void,
  globals: Pick<GlobalOptions, "cwd" | "config">
): Promise<RunOutcome<unknown>> {
  const target = documentTargetOf("local", undefined);
  try {
    const input = commandInput(command);
    const operations = await list();
    const dryRun = command.opts<{ dryRun?: boolean }>().dryRun === true;
    const run = (
      planOnly: boolean,
      boundTo?: { planId: string; fingerprint: string }
    ) =>
      inProject(globals.cwd, () =>
        operations.run(
          {
            operation: operation.id,
            input,
            door: "local",
            caller: { kind: "none" },
            dryRun: planOnly,
            ...(boundTo === undefined ? {} : { boundTo }),
            // `--config`, read against the folder `--cwd` names, as every command reads it.
            ...(globals.config === undefined
              ? {}
              : { configPath: globals.config }),
          },
          { approval: LOCAL_AND_DEPLOY_APPROVALS, activity: SITE_ACTIVITY_LOG }
        )
      );
    // An operation that asks before it writes is asked about from a dry run of the same input,
    // which writes nothing; a dry run asked for is never asked about (`cli-local-question`). The
    // run that follows is bound to that plan, so it writes only what the answer was about.
    let answeredFor: { planId: string; fingerprint: string } | undefined;
    if (operation.localQuestion !== undefined && !dryRun) {
      const planned = await run(true);
      if (planned.plan === undefined || planned.status !== "planned") {
        return renderedOutcome(
          { outcome: planned },
          target,
          { person: null },
          operation
        );
      }
      const { askedBeforeProjectRun } = await import("./cli-local-question");
      const asked = await askedBeforeProjectRun(
        operation,
        command,
        planned.plan
      );
      if (!asked.go) {
        keepPlan(planned.plan);
        return {
          exitCode: asked.exitCode,
          result: null,
          errors: asked.error === undefined ? [] : [asked.error],
          target,
        };
      }
      answeredFor = {
        planId: planned.plan.id,
        fingerprint: planned.plan.fingerprint,
      };
    }
    const outcome = await run(dryRun, answeredFor);
    if (outcome.plan !== undefined) keepPlan(outcome.plan);
    return renderedOutcome({ outcome }, target, { person: null }, operation);
  } catch (error) {
    return {
      exitCode: RUN_EXIT_CODES.failed,
      result: null,
      errors: [error],
      target,
    };
  }
}

/** The result as text, where the operation gives no text of its own: indented JSON, one line each. */
function resultLines(result: unknown): string[] {
  if (result === null || result === undefined) return [];
  return JSON.stringify(result, null, 2).split("\n");
}

/**
 * A done run's result as a person reads it: the operation's own text (`text`), or, where it gives
 * none, the result as indented JSON.
 */
function doneLines(
  operation: Pick<OperationDefinition, "text">,
  result: unknown,
  style: TextStyle,
  run: TextRun
): readonly string[] {
  if (operation.text === undefined) return resultLines(result);
  if (result === null || result === undefined) return [];
  return operation.text(result, { color: style.color, again: run.again });
}

/**
 * The text of a run's outcome: its errors on standard error in the CLI's error shape, each
 * naming what to fix; then a dry run's plan, a held run's approval request, or a done run's
 * result.
 */
function outcomeText(
  operation: Pick<OperationDefinition, "text">,
  globals: GlobalOptions,
  dryRun: boolean,
  planOf: () => ShownPlan | undefined
): (
  outcome: RunOutcome<unknown>,
  style: TextStyle,
  run: TextRun
) => readonly string[] {
  return (outcome, style, run) => {
    for (const error of outcome.errors ?? []) {
      reportCliError(error, {
        verbose: globals.verbose === true,
        noColor: !style.color,
      });
    }
    const plan = planOf();
    if (outcome.approval !== undefined) {
      // Followed until it was decided: what it ended as was written as it happened.
      if (outcome.approval.state !== "waiting") return [];
      return [
        ...heldLines(outcome.approval),
        ...(plan === undefined ? [] : planLines(plan)),
      ];
    }
    if (outcome.exitCode !== 0) return [];
    if (dryRun) {
      return [DRY_RUN_DONE, ...(plan === undefined ? [] : planLines(plan))];
    }
    if (
      outcome.job !== undefined &&
      outcome.job.state !== "done" &&
      outcome.result === null
    ) {
      // Started and not waited for (`--no-wait`): how to follow it, since there is no result yet.
      // A run that ended with no result is done, and is told as done.
      return startedLines(outcome.job.id, outcome.target?.site?.name);
    }
    return doneLines(operation, outcome.result, style, run);
  };
}

/**
 * Resolves once everything written to standard output so far has been handed on: writes are
 * flushed in order, so an empty write's callback comes after every earlier one's.
 */
function standardOutputWritten(): Promise<void> {
  return new Promise(resolve => {
    process.stdout.write("", () => resolve());
  });
}

/**
 * The runner for the commands built from `operations`: the list is assembled, and checked, on the
 * first run, never while the program is declared.
 *
 * @experimental
 */
export function operationCommandRunner(
  operations: readonly OperationDefinition[]
): CommandRunner {
  let assembled: Promise<OperationList> | undefined;
  const list = () =>
    (assembled ??= assembleOperationList({ core: operations }));
  return async (operation, command) => {
    const globals = command.optsWithGlobals<GlobalOptions>();
    let plan: ShownPlan | undefined;
    const text = outcomeText(
      operation,
      globals,
      command.opts<{ dryRun?: boolean }>().dryRun === true,
      () => plan
    );
    // A run on a saved site writes what the site sent: in no color, and with every control
    // character a space, so nothing the site sends can rewrite what the person reads.
    const onSite =
      operation.permission.kind !== "project" &&
      runTargetOf(command).kind === "site";
    const exitCode = await runOperationCommand({
      operation,
      command,
      run: () =>
        commandOutcome(list, operation, command, made => {
          plan = made;
        }),
      text: onSite
        ? (outcome, style, run) =>
            text(outcome, style, run).map(line => withoutControls(line))
        : text,
      ...(onSite
        ? {
            terminal: {
              stdoutIsTerminal: process.stdout.isTTY === true,
              colorSupported: false,
            },
          }
        : {}),
    });
    // Every line written, a piped one included, before the process ends.
    await standardOutputWritten();
    // Ended here, through the run's one way out, which sends its usage data first: a booted site
    // or an open pool can hold the process.
    await exitRun(exitCode);
  };
}
