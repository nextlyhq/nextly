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
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { detectIsCi } from "@nextlyhq/telemetry/ci";
import type { Command } from "commander";

import { withoutControls } from "../../cli/commands/login-site";
import { withBootedPlugins } from "../../cli/commands/plugin-hook-boot";
import { createContext, type GlobalOptions } from "../../cli/context";
import { databaseText } from "../../cli/database-target";
import {
  liveLine,
  reachSite,
  realSiteDoorDeps,
  runOnSite,
  savedEnvironmentNotice,
  siteRefusalExitCode,
  type SiteReport,
} from "../../cli/door-client/site-run";
import { runTargetOf } from "../../cli/door-client/target";
import { DRY_RUN_DONE } from "../../cli/dry-run";
import {
  announceStart,
  readFurtherEnvironment,
  runDatabaseTarget,
  runLineInColor,
} from "../../cli/environment";
import { connectionFailure } from "../../cli/errors/areas/database";
import {
  operationDoorNotAvailable,
  operationDoorRefused,
  operationLiveDatabaseRefused,
  operationOutsideProject,
} from "../../cli/errors/areas/operations";
import { reportCliError } from "../../cli/errors/report";
import {
  isGateRefusal,
  runGateAnswer,
  throwGateRefusals,
} from "../../cli/local-owner/setup-only";
import { targetLine } from "../../cli/render/environment-mark";
import { commandInput } from "../../cli/render/input-flags";
import type {
  DocumentActor,
  DocumentPlan,
  DocumentTarget,
  RunOutcome,
} from "../../cli/render/json-document";
import { documentTargetOf } from "../../cli/render/json-document";
import {
  runOperationCommand,
  type TextRun,
  type TextStyle,
} from "../../cli/render/run-operation";
import { exitRun } from "../../cli/usage-data/exit";
import { createCliAdapter, openDryRunAdapter } from "../../cli/utils/adapter";
import { databaseEnvOrThrow } from "../../cli/utils/command-prerequisites";
import { loadConfig } from "../../cli/utils/config-loader";
import {
  readThisDatabaseEnvironment,
  type ThisDatabaseEnvironment,
} from "../../domains/environments/this-database";
import { getEventBus } from "../../events/event-bus";
import type { Door, OperationDefinition, OperationPlan } from "../definition";
import { assembleOperationList, type OperationList } from "../list";
import { mayWrite } from "../start-up-checks";

import { SITE_ACTIVITY_LOG } from "./activity";
import { LOCAL_AND_DEPLOY_APPROVALS } from "./approval";
import { localCaller } from "./local-door";
import { LOCAL_SITE } from "./local-site";
import { RUN_EXIT_CODES, type OperationRunOutcome } from "./request";

/** What a built command's run is handed: the operation, and the command Commander parsed. */
type CommandRunner = (
  operation: OperationDefinition,
  command: Command
) => Promise<void>;

/** The doors `operation` runs on from the command line: never a chat app's. */
function cliDoorsOf(operation: OperationDefinition): Door[] {
  return operation.doors.filter(door => door !== "chat");
}

/** A run that ends before anything is read: its exit code and the refusal that ends it. */
function endedEarly(
  door: Door,
  exitCode: number,
  error: unknown
): RunOutcome<unknown> {
  return {
    exitCode,
    result: null,
    errors: [error],
    target: documentTargetOf(
      door,
      door === "site" ? undefined : runDatabaseTarget()
    ),
  };
}

/**
 * The door the run comes through, or the outcome that ends it before anything is read: a door
 * the command line can't reach yet, a live database outside a deploy pipeline, or a door the
 * operation does not run on.
 */
function doorOf(
  operation: OperationDefinition
): { door: Door } | { outcome: RunOutcome<unknown> } {
  const doors = cliDoorsOf(operation);
  const database = runDatabaseTarget();
  if (
    database !== undefined &&
    database.kind !== "none" &&
    database.place === "live"
  ) {
    if (!detectIsCi(process.env)) {
      return {
        outcome: endedEarly(
          "local",
          RUN_EXIT_CODES.refused,
          operationLiveDatabaseRefused(
            operation.command,
            databaseText(database),
            doors.includes("site")
          )
        ),
      };
    }
    return {
      outcome: endedEarly(
        "deploy",
        doors.includes("deploy")
          ? RUN_EXIT_CODES.invalid
          : RUN_EXIT_CODES.refused,
        doors.includes("deploy")
          ? operationDoorNotAvailable(operation.command)
          : operationDoorRefused(operation.command, "deploy", doors)
      ),
    };
  }
  if (!doors.includes("local")) {
    return {
      outcome: endedEarly(
        "local",
        RUN_EXIT_CODES.refused,
        operationDoorRefused(operation.command, "local", doors)
      ),
    };
  }
  return { door: "local" };
}

/** `folder` as the file system names it, through any link; as given where it can't be read. */
function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return resolve(folder);
  }
}

/**
 * The refusal of a run given `--cwd` naming another folder than the one it was run in, before
 * anything is read: the database settings were read in the folder it was run in, so the
 * project's configuration would be read with another folder's database.
 */
function outsideProject(
  operation: OperationDefinition,
  cwd: string | undefined
): RunOutcome<unknown> | undefined {
  if (cwd === undefined) return undefined;
  const ranIn = realFolder(process.cwd());
  const project = realFolder(cwd);
  if (project === ranIn) return undefined;
  return {
    exitCode: RUN_EXIT_CODES.invalid,
    result: null,
    errors: [operationOutsideProject(operation.command, project, ranIn)],
    target: documentTargetOf("local", undefined),
  };
}

/**
 * The run's database, opened as a run of its kind opens it: a run that changes nothing (a dry
 * run, a plain read) read-only, creating nothing (no SQLite file or folder, no PostgreSQL schema),
 * and refused as not there where it is not; any other run's as every command opens it.
 */
async function openFor(
  database: ReturnType<typeof databaseEnvOrThrow>,
  readOnly: boolean
): Promise<DrizzleAdapter> {
  const connection = {
    dialect: database.dialect,
    databaseUrl: database.databaseUrl,
  };
  if (!readOnly) {
    return (await createCliAdapter(connection)) as unknown as DrizzleAdapter;
  }
  const opened = await openDryRunAdapter(connection);
  if ("missing" in opened) {
    throw connectionFailure(database.dialect, opened.missing);
  }
  return opened as unknown as DrizzleAdapter;
}

/**
 * What a run shows of its plan, in its text and its document: the plan the run path made here, or
 * the one a saved site's door answered with, which carries no more than this.
 */
type ShownPlan = Pick<
  OperationPlan,
  "id" | "fingerprint" | "level" | "steps" | "triggers"
>;

/** A plan as the JSON document carries it. */
function documentPlanOf(plan: ShownPlan): DocumentPlan {
  return {
    id: plan.id,
    fingerprint: plan.fingerprint,
    level: plan.level,
    steps: plan.steps,
  };
}

/** The run path's outcome as the command line writes it, with what the run knows of the site's environment. */
function renderedOutcome(
  outcome: OperationRunOutcome,
  target: DocumentTarget,
  actor: DocumentActor,
  site?: ThisDatabaseEnvironment
): RunOutcome<unknown> {
  return {
    exitCode: outcome.exitCode,
    result: outcome.status === "done" ? outcome.result : null,
    errors: outcome.error === undefined ? [] : [outcome.error],
    target,
    actor,
    ...(site === undefined
      ? {}
      : { environment: site.environment, held: site.held }),
    ...(outcome.plan === undefined
      ? {}
      : { plan: documentPlanOf(outcome.plan) }),
    ...(outcome.approval === undefined
      ? {}
      : { approval: { ...outcome.approval } }),
  };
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
  const globals = command.optsWithGlobals<GlobalOptions & { site?: string }>();
  // Project work reaches no site data, so it takes none of what reaching it needs: no database
  // setting, no configuration, no connection, no gate, no boot.
  if (operation.permission.kind === "project") {
    return projectOutcome(list, operation, command, keepPlan, globals.cwd);
  }
  // A saved site is reached through its door alone: no database setting is read for it.
  const target = runTargetOf(command);
  if (target.kind === "site") {
    return savedSiteOutcome(
      operation,
      command,
      target.name,
      globals.cwd ?? process.cwd(),
      keepPlan
    );
  }
  const outside = outsideProject(operation, globals.cwd);
  if (outside !== undefined) return outside;
  const found = doorOf(operation);
  if ("outcome" in found) return found.outcome;
  const { door } = found;
  try {
    return await siteOutcome(list, operation, command, door, keepPlan);
  } catch (error) {
    return {
      // The gate refuses until something named is fixed: exit 2, as it ends any other run.
      exitCode: isGateRefusal(error)
        ? RUN_EXIT_CODES.refused
        : RUN_EXIT_CODES.failed,
      result: null,
      errors: [error],
      target: runTarget(door),
    };
  }
}

/** The run's target as the document names it: `door`, and the database this run reads. */
function runTarget(door: Door): DocumentTarget {
  return documentTargetOf(door, runDatabaseTarget());
}

/**
 * Runs `operation`, which works on the site's data, for the parsed `command` through `door`: its
 * input, the app's configuration, the database opened as a run of its kind opens it (where the
 * gate settles who the run acts as), and the run path as that person, with the site started on
 * the same connection. Throws what ends the run before the run path answers, for
 * `commandOutcome` to write as the run's outcome.
 */
async function siteOutcome(
  list: () => Promise<OperationList>,
  operation: OperationDefinition,
  command: Command,
  door: Door,
  keepPlan: (plan: ShownPlan) => void
): Promise<RunOutcome<unknown>> {
  const globals = command.optsWithGlobals<GlobalOptions & { site?: string }>();
  // Read before anything else is: input that can't be taken ends the run here.
  const input = commandInput(command);
  const operations = await list();
  const loaded = await loadConfig({
    configPath: globals.config,
    cwd: globals.cwd,
    // A run reads the app's entities: with no configuration file it refuses rather than act
    // on none.
    missing: "refuse",
  });
  const database = databaseEnvOrThrow();
  // The gate's refusal comes back here, to be written in the run's own outcome.
  throwGateRefusals();
  const dryRun = command.opts<{ dryRun?: boolean }>().dryRun === true;
  // A run that changes nothing, a dry run or a plain read, opens the database read-only and
  // starts the site as stored: a full start may write (in development it syncs the schema).
  const readOnly = dryRun || !mayWrite(operation);
  // The gate settles who the run acts as at this first connection, or ends the run.
  const adapter = await openFor(database, readOnly);
  try {
    // Once connected, the environment the database is stamped with, on the run's line too.
    const here = await readThisDatabaseEnvironment(
      adapter,
      createContext(globals).logger
    );
    const line = databaseEnvironmentLine(here, runLineInColor());
    if (line !== undefined) announceStart(line);
    const gate = runGateAnswer();
    const caller = localCaller(adapter, gate, loaded.config);
    const actor: DocumentActor = {
      person: gate.kind === "person" ? gate.person.name : null,
    };
    const request = {
      operation: operation.id,
      input,
      door,
      caller,
      dryRun,
    };
    // The input, the door and the person's permission, before the site's services start:
    // a full start may write (in development it syncs the schema), and a run refused here
    // must change nothing.
    const refused = await operations.check(request);
    const ask = () =>
      operations.run(request, {
        approval: LOCAL_AND_DEPLOY_APPROVALS,
        site: LOCAL_SITE,
        activity: SITE_ACTIVITY_LOG,
      });
    // A run that changes nothing, and a run those checks refuse, start plan-only: neither
    // changes anything, and the refused run still reaches the run path, which refuses it the
    // same way and records it in the Activity log.
    const planOnly = readOnly || refused !== undefined;
    const outcome = await bootedFor(
      operation,
      loaded,
      adapter,
      globals,
      planOnly,
      ask
    );
    if (outcome.plan !== undefined) keepPlan(outcome.plan);
    return renderedOutcome(outcome, runTarget(door), actor, here);
  } finally {
    await adapter.disconnect().catch(() => {});
  }
}

/**
 * The line naming the environment of the database a run on this machine connected to, after the
 * line naming the database itself: `● STAGING · this database's environment stamp`, `HELD` after
 * the environment where a site started from this run's settings would be held. Nothing where
 * neither is known: the run names no environment it can't read.
 */
function databaseEnvironmentLine(
  here: ThisDatabaseEnvironment,
  color: boolean
): string | undefined {
  if (here.environment === null && here.held !== true) return undefined;
  const rest =
    here.environment === null
      ? "· this database carries no environment stamp"
      : "· this database's environment stamp";
  return targetLine(rest, here, { color, unknown: "" });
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
  if (cwd === undefined || realFolder(cwd) === realFolder(startedIn)) {
    return run();
  }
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
 * the site. It runs in the folder `--cwd` names (`inProject`). Never throws: anything thrown is a
 * run that could not run (exit 1).
 */
async function projectOutcome(
  list: () => Promise<OperationList>,
  operation: OperationDefinition,
  command: Command,
  keepPlan: (plan: ShownPlan) => void,
  cwd: string | undefined
): Promise<RunOutcome<unknown>> {
  const target = documentTargetOf("local", undefined);
  try {
    const input = commandInput(command);
    const operations = await list();
    const outcome = await inProject(cwd, () =>
      operations.run(
        {
          operation: operation.id,
          input,
          door: "local",
          caller: { kind: "none" },
          dryRun: command.opts<{ dryRun?: boolean }>().dryRun === true,
        },
        { approval: LOCAL_AND_DEPLOY_APPROVALS, activity: SITE_ACTIVITY_LOG }
      )
    );
    if (outcome.plan !== undefined) keepPlan(outcome.plan);
    return renderedOutcome(outcome, target, { person: null });
  } catch (error) {
    return {
      exitCode: RUN_EXIT_CODES.failed,
      result: null,
      errors: [error],
      target,
    };
  }
}

/**
 * Runs `operation` for the parsed `command` on the saved site `name`, through its command door
 * (`cli/door-client/site-run`), the project in `projectFolder` naming it. Nothing of this machine's
 * database is named, read or opened, whatever `DATABASE_URL` says. Before the operation is sent,
 * the run's target line names the site and who the run acts as there. Never throws: a refusal ends
 * the run with 2 where something named must be fixed or allowed first, and anything else with 1.
 */
async function savedSiteOutcome(
  operation: OperationDefinition,
  command: Command,
  name: string,
  projectFolder: string,
  keepPlan: (plan: ShownPlan) => void
): Promise<RunOutcome<unknown>> {
  const doors = cliDoorsOf(operation);
  if (!doors.includes("site")) {
    // Named by `NEXTLY_SITE`: `--site` on such a command is refused before its action runs.
    return endedEarly(
      "site",
      RUN_EXIT_CODES.refused,
      operationDoorRefused(operation.command, "site", doors)
    );
  }
  const target: DocumentTarget = {
    door: "site",
    // Every saved site is reached as a live one.
    site: { name, role: "live" },
  };
  let actor: DocumentActor = { person: null };
  // What the site says of itself, once it has said it: the run's own document carries it.
  let report: Pick<SiteReport, "environment" | "held"> = {
    environment: null,
    held: null,
  };
  try {
    const input = commandInput(command);
    const deps = realSiteDoorDeps(projectFolder);
    const site = await reachSite(name, deps, operation);
    actor = {
      person: site.caller.person,
      ...(site.caller.agent === null ? {} : { agent: site.caller.agent }),
    };
    report = site.report;
    // Before anything is sent for the run, on standard error, so `--json` stays one document.
    announceStart(liveLine(site, runLineInColor()));
    // The site's own environment wins over the one the project saved it with: both are named.
    for (const line of savedEnvironmentNotice(site)) announceStart(line);
    const answer = await runOnSite(
      site,
      {
        operation: operation.id,
        input,
        dryRun: command.opts<{ dryRun?: boolean }>().dryRun === true,
      },
      deps.fetch
    );
    if (answer.plan !== undefined) keepPlan(answer.plan);
    return {
      exitCode: answer.exitCode,
      result: answer.status === "done" ? (answer.result ?? null) : null,
      errors: [],
      target,
      actor,
      environment: report.environment,
      held: report.held,
      ...(answer.plan === undefined
        ? {}
        : { plan: documentPlanOf(answer.plan) }),
      ...(answer.approval === undefined
        ? {}
        : { approval: { ...answer.approval } }),
    };
  } catch (error) {
    return {
      exitCode: siteRefusalExitCode(error),
      result: null,
      errors: [error],
      target,
      actor,
      environment: report.environment,
      held: report.held,
    };
  }
}

/**
 * `ask`, with the site booted on `adapter` as the app configures it, and torn down after, once
 * the event handlers the run set off have finished or had their time. A `planOnly` start (a dry
 * run's, a refused run's) serves the schema as stored and writes none of its own.
 */
async function bootedFor(
  operation: OperationDefinition,
  loaded: Awaited<ReturnType<typeof loadConfig>>,
  adapter: DrizzleAdapter,
  globals: GlobalOptions,
  planOnly: boolean,
  ask: () => Promise<OperationRunOutcome>
): Promise<OperationRunOutcome> {
  const cause = Symbol(operation.id);
  const { value } = await withBootedPlugins(
    {
      appConfig: loaded.appConfig,
      pluginConsent: loaded.pluginConsent,
      adapter,
      logger: createContext(globals).logger,
      projectRoot: loaded.projectRoot,
      // A run that changes nothing changes nothing at its start either: it serves the schema as
      // stored.
      mode: planOnly ? "plan-only" : "full",
      running: {
        name: `\`nextly ${operation.command.join(" ")}\``,
        logContext: { operation: operation.id },
      },
    },
    cause,
    () => getEventBus().runCaused(cause, ask)
  );
  return value;
}

/** The lines a plan shows as text: its ID and level, what it would do and what it sets off. */
function planLines(plan: ShownPlan): string[] {
  const triggers = plan.triggers.map(
    trigger =>
      `  Sets off: ${trigger.kind}${trigger.count === undefined ? "" : ` (${trigger.count})`}${trigger.detail === undefined ? "" : `: ${trigger.detail}`}`
  );
  return [
    `Plan ${plan.id} · level ${plan.level}`,
    ...plan.steps.map(step => `  - ${step}`),
    ...triggers,
  ];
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
      return [
        `Waiting for approval: ${outcome.approval.link} (request ${outcome.approval.id}, until ${outcome.approval.expiresAt}).`,
        ...(plan === undefined ? [] : planLines(plan)),
      ];
    }
    if (outcome.exitCode !== 0) return [];
    if (dryRun) {
      return [DRY_RUN_DONE, ...(plan === undefined ? [] : planLines(plan))];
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
