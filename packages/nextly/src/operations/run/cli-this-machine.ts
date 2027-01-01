/**
 * A built command's run on this machine's own database: the door, the app's configuration, the
 * connection where the gate settles who the run acts as, the site started on it, and the wait for
 * a background run. It reaches the whole of the site, so `./cli` imports it only for a run that
 * works on the site's data here.
 *
 * @module operations/run/cli-this-machine
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { detectIsCi } from "@nextlyhq/telemetry/ci";
import type { Command } from "commander";

import { withoutControls } from "../../cli/commands/login-site";
import { withBootedPlugins } from "../../cli/commands/plugin-hook-boot";
import { createContext, type GlobalOptions } from "../../cli/context";
import { databaseText } from "../../cli/database-target";
import {
  announceStart,
  runDatabaseTarget,
  runLineInColor,
} from "../../cli/environment";
import { connectionFailure } from "../../cli/errors/areas/database";
import {
  operationDoorNotAvailable,
  operationDoorRefused,
  operationLiveDatabaseRefused,
  operationOutsideProject,
  yesWithoutSite,
} from "../../cli/errors/areas/operations";
import {
  isGateRefusal,
  runGateAnswer,
  throwGateRefusals,
} from "../../cli/local-owner/setup-only";
import { projectOutsideRun } from "../../cli/project-folder";
import { targetLine } from "../../cli/render/environment-mark";
import { commandInput } from "../../cli/render/input-flags";
import {
  type DocumentActor,
  documentTargetOf,
  type RunOutcome,
} from "../../cli/render/json-document";
import { agentIn } from "../../cli/render/terminal";
import {
  detachedLines,
  interruptibleWait,
  progressLine,
} from "../../cli/render/wait";
import { INTERRUPTED_EXIT_CODE } from "../../cli/site-questions/ask-before-run";
import { answeredYes, INTERRUPTED } from "../../cli/site-questions/index";
import { answerAtTerminal } from "../../cli/site-questions/terminal-answer";
import { createCliAdapter, openDryRunAdapter } from "../../cli/utils/adapter";
import { databaseEnvOrThrow } from "../../cli/utils/command-prerequisites";
import { loadConfig } from "../../cli/utils/config-loader";
import { container } from "../../di/container";
import { getService } from "../../di/service-access";
import { mayRefuseOnThisMachine } from "../../domains/agent-access/policy/policy";
import { RunsRepository } from "../../domains/data/runs/runs-repository";
import {
  readThisDatabaseEnvironment,
  type ThisDatabaseEnvironment,
} from "../../domains/environments/this-database";
import type { JobRegistry } from "../../domains/jobs/job-registry";
import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import { getEventBus } from "../../events/event-bus";
import { JOBS_OPERATION_IDS } from "../core/jobs";
import type { Door, OperationDefinition, OperationPlan } from "../definition";
import { commandLineDoors } from "../doors";
import type { OperationList } from "../list";
import { passesRunHere } from "../long/drive";
import { type FollowEnd, followRun } from "../long/follow";
import type { OperationJob } from "../long/job";
import {
  longOperationOf,
  type OperationRunReads,
  type OperationRunsDependency,
} from "../long/runs";
import { mayWrite } from "../start-up-checks";

import { SITE_ACTIVITY_LOG } from "./activity";
import { localAndDeployApprovals, type ThisMachineDatabase } from "./approval";
import {
  type Asked,
  endedEarly,
  planLines,
  renderedOutcome,
  runTarget,
  type ShownPlan,
} from "./cli-outcome";
import { localCaller } from "./local-door";
import { LOCAL_SITE } from "./local-site";
import { type OperationRunOutcome, RUN_EXIT_CODES } from "./request";

/**
 * The door the run comes through, or the outcome that ends it before anything is read: a door
 * the command line can't reach yet, a live database outside a deploy pipeline, or a door the
 * operation does not run on.
 */
function doorOf(
  operation: OperationDefinition
): { door: Door } | { outcome: RunOutcome<unknown> } {
  const doors = commandLineDoors(operation);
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

/**
 * The refusal of a run given `--cwd` naming another folder than the one it was run in, before
 * anything is read: the database settings were read in the folder it was run in, so the
 * project's configuration would be read with another folder's database.
 */
function outsideProject(
  operation: OperationDefinition,
  cwd: string | undefined
): RunOutcome<unknown> | undefined {
  const outside = projectOutsideRun(cwd);
  if (outside === undefined) return undefined;
  return {
    exitCode: RUN_EXIT_CODES.invalid,
    result: null,
    errors: [
      operationOutsideProject(
        operation.command,
        outside.project,
        outside.ranIn
      ),
    ],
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
 * The background run a run of `operation` leaves the command line to wait for: a long
 * operation's started run unless `--no-wait` was given, and the run `jobs resume` resumed on this
 * machine, which nothing else may be running. None for any other outcome. `jobs resume` is the one
 * operation whose run follows a run it did not start, so it is named here by its ID.
 */
function runToFollow(
  operation: Pick<OperationDefinition, "id">,
  outcome: OperationRunOutcome,
  door: Door,
  noWait: boolean
): OperationJob | undefined {
  if (outcome.job === undefined) return undefined;
  if (outcome.status === "started") return noWait ? undefined : outcome.job;
  const resumedHere =
    operation.id === JOBS_OPERATION_IDS.resume &&
    outcome.status === "done" &&
    door === "local";
  return resumedHere ? outcome.job : undefined;
}

/**
 * Follows `job` from this process until it ends, it stops, or the person presses Ctrl+C, its
 * passes run here on `adapter` by the site's own job registry, and its progress written to
 * standard error. Ctrl+C prints the two commands that check and cancel the run, and cancels
 * nothing.
 */
async function followHere(
  adapter: DrizzleAdapter,
  runs: OperationRunsDependency,
  job: OperationJob
): Promise<FollowEnd> {
  const wait = interruptibleWait();
  try {
    const followed = await followRun(
      {
        record: runs.record,
        runPass: passesRunHere(
          adapter,
          container.get<JobRegistry>("jobRegistry")
        ),
      },
      job.id,
      longOperationOf(runs.operations, job.operation),
      {
        signal: wait.signal,
        onRun: run => process.stderr.write(`${progressLine(run)}\n`),
      }
    ).catch((error: unknown) => {
      // The run is recorded for the jobs runner whatever stopped this wait, so its ID is printed
      // with how to check and cancel it before the failure is reported.
      process.stderr.write(`${detachedLines(job.id).join("\n")}\n`);
      throw error;
    });
    if (followed.kind === "detached") {
      process.stderr.write(`${detachedLines(followed.job.id).join("\n")}\n`);
    }
    return followed;
  } finally {
    wait.release();
  }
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
  // Set once the person stopped waiting for a run (Ctrl+C), whose step may still be under way.
  let detached = false;
  try {
    // Once connected, the environment the database is stamped with, on the run's line too.
    const here = await readThisDatabaseEnvironment(
      adapter,
      createContext(globals).logger
    );
    const line = databaseEnvironmentLine(here, runLineInColor());
    if (line !== undefined) announceStart(line);
    // What the approval rules weigh of this database and this run: the stamp read from the
    // database itself (one that couldn't be read is unknown, never taken for none), and this one
    // run's leave to run on production's database.
    const database: ThisMachineDatabase = {
      stamp: here.stampUnreadable ? "unreadable" : here.environment,
      productionDatabase:
        command.opts<{ productionDatabase?: boolean }>().productionDatabase ===
        true,
    };
    const gate = runGateAnswer();
    const caller = localCaller(adapter, gate, loaded.config);
    const actor: DocumentActor = {
      person: gate.kind === "person" ? gate.person.name : null,
    };
    const byAgent = (await agentIn(process.env)) !== null;
    const request = {
      operation: operation.id,
      input,
      door,
      caller,
      dryRun,
      // A terminal, which a script and a pipe don't have, and no coding tool that says it runs the
      // command. Who sits at the terminal is not to be told.
      atTerminal: canPrompt() && !byAgent,
      byAgent,
    };
    // Who may follow a background run is decided from the run's kind, read here on the same
    // connection, before the site's services start.
    const reads: OperationRunReads = {
      record: new RunsRepository(adapter),
      operations: operations.operations,
    };
    // The input, the door and the person's permission, before the site's services start:
    // a full start may write (in development it syncs the schema), and a run refused here
    // must change nothing.
    const refused = await operations.check(request, reads);
    const noWait = command.opts<{ wait?: boolean }>().wait === false;
    let answered: "yes" | "no" | "interrupted" | undefined;
    /** Shows the plan and asks what it asks, at this terminal, on standard error. */
    const confirm = async (plan: OperationPlan): Promise<boolean> => {
      for (const line of planLines(plan)) {
        process.stderr.write(`${withoutControls(line)}\n`);
      }
      const answer = await answerAtTerminal(
        `${withoutControls(plan.asks ?? "")} [y/N]`
      );
      answered =
        answer === INTERRUPTED
          ? "interrupted"
          : answeredYes("yes-or-no", answer, "")
            ? "yes"
            : "no";
      return answered === "yes";
    };
    const ask = async (): Promise<Asked> => {
      // The site's one run record, once its services have started.
      const runs: OperationRunsDependency = {
        record: getService("dataRuns"),
        operations: operations.operations,
      };
      const outcome = await operations.run(request, {
        // The approval rules weigh the stamp read from the database itself,
        // and this one run's leave to run on production's database.
        approval: localAndDeployApprovals(database),
        site: LOCAL_SITE,
        activity: SITE_ACTIVITY_LOG,
        runs,
        ...(request.atTerminal ? { confirm } : {}),
      });
      const job = runToFollow(operation, outcome, door, noWait);
      return job === undefined
        ? { outcome }
        : { outcome, followed: await followHere(adapter, runs, job) };
    };
    // A run that changes nothing, and a run those checks refuse, start plan-only: neither
    // changes anything, and the refused run still reaches the run path, which refuses it the
    // same way and records it in the Activity log. So does a run the database's stamp may refuse,
    // asked here, before the site starts: a full start would sync the schema and follow up the
    // workflows on that database before the run path's refusal. Allowed, the run makes its own
    // writes on the schema as stored.
    const stampMayRefuse =
      door === "local" &&
      mayRefuseOnThisMachine({
        databaseStamp: database.stamp,
        productionDatabase: database.productionDatabase,
        operation,
      });
    const planOnly = readOnly || refused !== undefined || stampMayRefuse;
    const asked = await bootedFor(
      operation,
      loaded,
      adapter,
      globals,
      planOnly,
      ask
    );
    detached = asked.followed?.kind === "detached";
    if (asked.outcome.plan !== undefined) keepPlan(asked.outcome.plan);
    const rendered = renderedOutcome(
      asked,
      runTarget(door),
      actor,
      operation,
      here
    );
    if (answered === "no") return { ...rendered, declined: true };
    // Ctrl-C at the question is no answer: the run ends as an interrupted one, which is no failure.
    return answered === "interrupted"
      ? { ...rendered, exitCode: INTERRUPTED_EXIT_CODE, errors: [] }
      : rendered;
  } finally {
    const closed = adapter.disconnect().catch(() => {});
    // A run left to the jobs runner on Ctrl+C may still be mid-step, its write holding a
    // connection in a transaction that closing the pool would wait for. The command ends
    // without waiting: the process exits next, the database rolls the abandoned transaction
    // back, and the run's saved step is where a runner, or `nextly jobs resume`, takes it up.
    if (!detached) await closed;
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
 * `ask`, with the site booted on `adapter` as the app configures it, and torn down after, once
 * the event handlers the run set off have finished or had their time. A `planOnly` start (a dry
 * run's, a refused run's) serves the schema as stored and writes none of its own.
 */
async function bootedFor<T>(
  operation: OperationDefinition,
  loaded: Awaited<ReturnType<typeof loadConfig>>,
  adapter: DrizzleAdapter,
  globals: GlobalOptions,
  planOnly: boolean,
  ask: () => Promise<T>
): Promise<T> {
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

/**
 * Runs `operation` for the parsed `command` on this machine's database, and answers how it ended:
 * refused before anything is read where the folder, the door or a flag doesn't fit, else the run
 * itself (`siteOutcome`). Never throws: anything thrown is a run that could not run.
 */
export async function thisMachineOutcome(
  list: () => Promise<OperationList>,
  operation: OperationDefinition,
  command: Command,
  keepPlan: (plan: ShownPlan) => void
): Promise<RunOutcome<unknown>> {
  const globals = command.optsWithGlobals<GlobalOptions>();
  const outside = outsideProject(operation, globals.cwd);
  if (outside !== undefined) return outside;
  const found = doorOf(operation);
  if ("outcome" in found) return found.outcome;
  const { door } = found;
  if (command.opts<{ yes?: boolean }>().yes === true) {
    // `--yes` answers only a live site's question; on this machine it would be taken and ignored.
    return endedEarly(
      door,
      RUN_EXIT_CODES.refused,
      yesWithoutSite(operation.command)
    );
  }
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
