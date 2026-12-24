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
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { detectIsCi } from "@nextlyhq/telemetry/ci";
import type { Command } from "commander";

import {
  followsHeldRun,
  heldLines,
  operationItemText,
} from "../../cli/approval-wait";
import { followHeldRun } from "../../cli/approval-wait/follow-on-site";
import { withoutControls, type SiteFetch } from "../../cli/commands/login-site";
import { withBootedPlugins } from "../../cli/commands/plugin-hook-boot";
import { createContext, type GlobalOptions } from "../../cli/context";
import { databaseText } from "../../cli/database-target";
import {
  liveLine,
  personTokenFor,
  reachSite,
  realSiteDoorDeps,
  runOnSite,
  savedEnvironmentNotice,
  siteRefusalExitCode,
  type ReachedSite,
  type SiteDoorDeps,
  type SiteReport,
  type SiteRunAnswer,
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
  backgroundRunCancelled,
  backgroundRunFailed,
  backgroundRunStopped,
  operationDoorNotAvailable,
  operationDoorRefused,
  productionDatabaseOnSite,
  operationLiveDatabaseRefused,
  operationOutsideProject,
  yesWithoutSite,
} from "../../cli/errors/areas/operations";
import { reportCliError } from "../../cli/errors/report";
import {
  isGateRefusal,
  runConsentRefusal,
  runGateAnswer,
  throwGateRefusals,
} from "../../cli/local-owner/setup-only";
import { projectOutsideRun } from "../../cli/project-folder";
import { targetLine } from "../../cli/render/environment-mark";
import { commandInput } from "../../cli/render/input-flags";
import type {
  DocumentActor,
  DocumentApproval,
  DocumentJob,
  DocumentPlan,
  DocumentTarget,
  RunOutcome,
} from "../../cli/render/json-document";
import { documentTargetOf } from "../../cli/render/json-document";
import { outputModeOf } from "../../cli/render/output-mode";
import {
  runOperationCommand,
  type TextRun,
  type TextStyle,
} from "../../cli/render/run-operation";
import { agentIn } from "../../cli/render/terminal";
import {
  detachedLines,
  DETACHED_EXIT_CODE,
  interruptibleWait,
  progressLine,
} from "../../cli/render/wait";
import {
  askBeforeRun,
  type AskDeps,
  type AskedBeforeRun,
} from "../../cli/site-questions/ask-before-run";
import { answerAtTerminal } from "../../cli/site-questions/terminal-answer";
import { exitRun } from "../../cli/usage-data/exit";
import { createCliAdapter, openDryRunAdapter } from "../../cli/utils/adapter";
import { databaseEnvOrThrow } from "../../cli/utils/command-prerequisites";
import { loadConfig } from "../../cli/utils/config-loader";
import { installRegistryResolver } from "../../cli/utils/registry-resolver";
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
import { assembleOperationList, type OperationList } from "../list";
import { passesRunHere } from "../long/drive";
import { followRun, type FollowEnd } from "../long/follow";
import { progressFraction, type OperationJob } from "../long/job";
import {
  longOperationOf,
  type OperationRunReads,
  type OperationRunsDependency,
} from "../long/runs";
import { mayWrite } from "../start-up-checks";

import { SITE_ACTIVITY_LOG } from "./activity";
import {
  LOCAL_AND_DEPLOY_APPROVALS,
  localAndDeployApprovals,
  type ThisMachineDatabase,
} from "./approval";
import { localCaller } from "./local-door";
import { LOCAL_SITE } from "./local-site";
import {
  RUN_EXIT_CODES,
  type OperationRunOutcome,
  type RunCaller,
} from "./request";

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
  // A clean-up runs wherever its database settings reach, a live database included, in a deploy
  // pipeline or not, through this machine's door, which takes its own consent: never refused
  // here for where the database is.
  if (operation.permission.kind === "cleanup") {
    return cleanupDoorOf(operation, doors);
  }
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
 * A clean-up's door, wherever its database is: this machine's, or the refusal of a clean-up that
 * does not run there.
 */
function cleanupDoorOf(
  operation: OperationDefinition,
  doors: readonly Door[]
): { door: Door } | { outcome: RunOutcome<unknown> } {
  if (doors.includes("local")) return { door: "local" };
  return {
    outcome: endedEarly(
      "local",
      RUN_EXIT_CODES.refused,
      operationDoorRefused(operation.command, "local", doors)
    ),
  };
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

/** A background run as the JSON document carries it: its ID, its state and how far along it is. */
function documentJobOf(
  job: Pick<OperationJob, "id" | "state" | "progress">
): DocumentJob {
  return { id: job.id, state: job.state, progress: progressFraction(job) };
}

/** What a run of a built command answered: the run path's outcome, and how following its run ended. */
interface Asked {
  readonly outcome: OperationRunOutcome;
  readonly followed?: FollowEnd;
}

/**
 * How a command that waited for a background run ends, from how following it ended: as the run
 * did (done 0; failed or cancelled 1; paused 1; waiting for approval 5), or with 130 where the
 * person stopped waiting. `resumed` says the command was `jobs resume`, whose result is the run
 * itself; a long operation's is its own output, once its run is done.
 */
function followedEnding(
  followed: FollowEnd,
  resumed: boolean
): Pick<RunOutcome<unknown>, "exitCode" | "result" | "errors"> {
  const { job } = followed;
  const result = resumed ? job : job.state === "done" ? job.result : null;
  if (followed.kind === "detached") {
    return { exitCode: DETACHED_EXIT_CODE, result: null, errors: [] };
  }
  switch (job.state) {
    case "done":
      return { exitCode: RUN_EXIT_CODES.done, result, errors: [] };
    case "failed":
      return {
        exitCode: RUN_EXIT_CODES.failed,
        result,
        errors: [
          backgroundRunFailed(
            job.id,
            job.failure?.message ?? "the run failed at a step"
          ),
        ],
      };
    case "cancelled":
      return {
        exitCode: RUN_EXIT_CODES.failed,
        result,
        errors: [backgroundRunCancelled(job.id)],
      };
    case "waiting_for_approval":
      return {
        exitCode: RUN_EXIT_CODES.held,
        result,
        errors: [backgroundRunStopped(job.id, "waiting_for_approval")],
      };
    default:
      return {
        exitCode: RUN_EXIT_CODES.failed,
        result,
        errors: [backgroundRunStopped(job.id, "paused")],
      };
  }
}

/**
 * The run path's outcome as the command line writes it, ended as its followed run did where it
 * waited, with what the run knows of the site's environment.
 */
function renderedOutcome(
  asked: Asked,
  target: DocumentTarget,
  actor: DocumentActor,
  operation: Pick<OperationDefinition, "id">,
  site?: ThisDatabaseEnvironment
): RunOutcome<unknown> {
  const { outcome, followed } = asked;
  const job = followed?.job ?? outcome.job;
  const ending =
    followed === undefined
      ? {
          exitCode: outcome.exitCode,
          result: outcome.status === "done" ? outcome.result : null,
          errors: outcome.error === undefined ? [] : [outcome.error],
        }
      : followedEnding(followed, operation.id === JOBS_OPERATION_IDS.resume);
  return {
    ...ending,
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
    ...(job === undefined ? {} : { job: documentJobOf(job) }),
    ...(outcome.page === undefined ? {} : { page: { ...outcome.page } }),
  };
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
    return projectOutcome(list, operation, command, keepPlan, globals);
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
  // A clean-up takes its own short path: its database opened and handed over, nothing booted.
  if (operation.permission.kind === "cleanup") {
    return cleanupOutcome(list, operation, command, keepPlan, globals);
  }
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
    const request = {
      operation: operation.id,
      input,
      door,
      caller,
      dryRun,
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
    return renderedOutcome(asked, runTarget(door), actor, operation, here);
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
 * Runs the clean-up `operation` for the parsed `command`: a retention pass, which runs wherever
 * its database settings reach (`doorOf`). Its input, then the project's configuration, loaded as
 * every command loads it (a project with none runs on the defaults); a clean-up the configuration
 * switches off answers from it there, naming and opening no database. Otherwise the database is
 * opened as a run of its kind opens it, where the command line's gate settles the person on a
 * database on this machine (held to the permission the clean-up names) and holds no one to one
 * elsewhere, where the clean-up runs as no one. The run path then runs it with that database and
 * configuration handed over: the site is never started, so nothing syncs a schema or runs a
 * plugin's start on a live database. A consent the gate refused this person ends the run as the
 * gate's refusals do, with 2. Never throws: anything thrown is a run that could not run (exit 1).
 */
async function cleanupOutcome(
  list: () => Promise<OperationList>,
  operation: OperationDefinition,
  command: Command,
  keepPlan: (plan: ShownPlan) => void,
  globals: GlobalOptions
): Promise<RunOutcome<unknown>> {
  const outside = outsideProject(operation, globals.cwd);
  if (outside !== undefined) return outside;
  const found = doorOf(operation);
  if ("outcome" in found) return found.outcome;
  const { door } = found;
  try {
    // Read before anything else is: input that can't be taken ends the run here.
    const input = commandInput(command);
    const operations = await list();
    const loaded = await loadConfig({
      configPath: globals.config,
      cwd: globals.cwd,
    });
    const off = operation.switchedOff?.(loaded.config);
    if (off !== undefined) {
      return {
        exitCode: RUN_EXIT_CODES.done,
        result: off,
        errors: [],
        target: documentTargetOf(door, undefined),
      };
    }
    const database = databaseEnvOrThrow();
    // The gate's refusal comes back here, to be written in the run's own outcome.
    throwGateRefusals();
    const dryRun = command.opts<{ dryRun?: boolean }>().dryRun === true;
    // A dry run opens the database read-only; the gate settles who the run acts as here.
    const adapter = await openFor(database, dryRun);
    try {
      return await cleanupRun(
        { operations, operation, input, door, dryRun, globals, keepPlan },
        adapter,
        loaded.config
      );
    } finally {
      await adapter.disconnect().catch(() => {});
    }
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

/** What a clean-up's run is, once its database is open. */
interface CleanupRun {
  readonly operations: OperationList;
  readonly operation: OperationDefinition;
  readonly input: unknown;
  readonly door: Door;
  readonly dryRun: boolean;
  readonly globals: GlobalOptions;
  readonly keepPlan: (plan: ShownPlan) => void;
}

/**
 * The clean-up `run` on `adapter`, through the run path, as the person the gate settled, or as no
 * one where the gate holds no one to the database (one not on this machine).
 */
async function cleanupRun(
  run: CleanupRun,
  adapter: DrizzleAdapter,
  config: Awaited<ReturnType<typeof loadConfig>>["config"]
): Promise<RunOutcome<unknown>> {
  const { operations, operation, door } = run;
  // The system tables a clean-up works on are static: their registration alone names them.
  installRegistryResolver(adapter);
  const here = await readThisDatabaseEnvironment(
    adapter,
    createContext(run.globals).logger
  );
  const line = databaseEnvironmentLine(here, runLineInColor());
  if (line !== undefined) announceStart(line);
  const gate = runGateAnswer();
  const caller: RunCaller =
    gate.kind === "not-held"
      ? { kind: "none" }
      : localCaller(adapter, gate, config);
  const actor: DocumentActor = {
    person: gate.kind === "person" ? gate.person.name : null,
  };
  const outcome = await operations.run(
    {
      operation: operation.id,
      input: run.input,
      door,
      caller,
      dryRun: run.dryRun,
    },
    {
      // The stamp is read from the database itself; a clean-up asks it no leave.
      approval: localAndDeployApprovals({
        stamp: here.stampUnreadable ? "unreadable" : here.environment,
        productionDatabase: false,
      }),
      // A clean-up writes no run row here: it records its own system run.
      activity: SITE_ACTIVITY_LOG,
      cleanup: { database: adapter, config },
    }
  );
  // A consent the gate refused this person, wherever the clean-up met it: the gate's refusal, 2.
  const consentRefused = runConsentRefusal();
  if (consentRefused !== undefined) {
    return {
      exitCode: RUN_EXIT_CODES.refused,
      result: null,
      errors: [consentRefused],
      target: runTarget(door),
      actor,
    };
  }
  if (outcome.plan !== undefined) run.keepPlan(outcome.plan);
  return renderedOutcome({ outcome }, runTarget(door), actor, operation, here);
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
    const outcome = await inProject(globals.cwd, () =>
      operations.run(
        {
          operation: operation.id,
          input,
          door: "local",
          caller: { kind: "none" },
          dryRun: command.opts<{ dryRun?: boolean }>().dryRun === true,
          // `--config`, read against the folder `--cwd` names, as every command reads it.
          ...(globals.config === undefined
            ? {}
            : { configPath: globals.config }),
        },
        { approval: LOCAL_AND_DEPLOY_APPROVALS, activity: SITE_ACTIVITY_LOG }
      )
    );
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

/**
 * Whether a run held on `site` is followed here (`followsHeldRun`), from this process's terminal,
 * output mode, CI and agent, and the agent the site names the run's credential for.
 */
async function followsHere(
  command: Command,
  site: ReachedSite
): Promise<boolean> {
  const opts = command.opts<{ json?: boolean; wait?: boolean }>();
  return followsHeldRun({
    stdinIsTerminal: process.stdin.isTTY === true,
    stdoutIsTerminal: process.stdout.isTTY === true,
    outputMode: outputModeOf(opts, process.env),
    wait: opts.wait !== false,
    ci: detectIsCi(process.env),
    siteAgent: site.caller.agent,
    localAgent: await agentIn(process.env),
  });
}

/**
 * How a run on a saved site ends with its approval request: as the door answered, or, for a run
 * held for a person's approval in their own terminal (`followsHere`), as the request ended once it was
 * followed here (`cli/approval-wait`).
 */
async function heldEnding(
  command: Command,
  operation: Pick<OperationDefinition, "id" | "output" | "text">,
  site: ReachedSite,
  answer: SiteRunAnswer,
  deps: SiteDoorDeps
): Promise<{
  exitCode: number;
  errors: unknown[];
  approval?: DocumentApproval;
}> {
  if (answer.approval === undefined || !(await followsHere(command, site))) {
    return {
      exitCode: answer.exitCode,
      errors: [],
      ...(answer.approval === undefined
        ? {}
        : { approval: { ...answer.approval } }),
    };
  }
  const followed = await followHeldRun(
    site,
    answer.approval,
    answer.plan === undefined ? [] : planLines(answer.plan),
    {
      fetch: deps.fetch,
      // The person's own sign-in for each read, renewed when due, since a request can wait
      // longer than an access token lasts.
      token: () => personTokenFor(site.saved, deps),
      // On standard error, so `--json` stays one document, and whatever `--quiet` says: the
      // person waiting needs the page. In no color and with no control character, as everything
      // a site sends is written.
      write: line => {
        process.stderr.write(`${withoutControls(line)}\n`);
      },
      // The request holds the one run this command asked for, so its result reads in this
      // operation's own words, as a run that went ahead here does.
      itemText: operationItemText(operation),
    }
  );
  return {
    exitCode: followed.exitCode,
    errors: [...followed.errors],
    approval: { ...answer.approval, state: followed.state },
  };
}

/**
 * What asking about a run of `operation` with `input` on `site` needs (`cli/site-questions`):
 * whether this terminal can be asked and who runs the command, the site's plan from a dry run
 * through its door, and the person's terminal, every line written made safe to print.
 */
async function questionDeps(
  site: ReachedSite,
  operation: Pick<OperationDefinition, "id">,
  input: unknown,
  fetch: SiteFetch
): Promise<AskDeps> {
  return {
    facts: {
      canPrompt: canPrompt(),
      siteAgent: site.caller.agent,
      localAgent: await agentIn(process.env),
    },
    plan: async () =>
      (
        await runOnSite(
          site,
          { operation: operation.id, input, dryRun: true },
          fetch
        )
      ).plan,
    planLines,
    answer: answerAtTerminal,
    // On standard error, so `--json` stays one document; with no control character, since a
    // plan's lines are the site's text.
    write: line => {
      process.stderr.write(`${withoutControls(line)}\n`);
    },
  };
}

/**
 * The outcome of a run on a saved site that ended at its question (`cli/site-questions`), with
 * nothing sent to run: the document says whether the person declined it, and carries the plan
 * they were shown, beside what `reached` says of the site and who the run acted as.
 */
function notSentOutcome(
  asked: Extract<AskedBeforeRun, { go: false }>,
  reached: Pick<
    RunOutcome<unknown>,
    "target" | "actor" | "environment" | "held"
  >
): RunOutcome<unknown> {
  return {
    exitCode: asked.exitCode,
    result: null,
    // Ctrl-C at the question ends it with no error: an interrupt is no failure.
    errors: asked.error === undefined ? [] : [asked.error],
    ...reached,
    declined: asked.declined,
    ...(asked.plan === undefined ? {} : { plan: documentPlanOf(asked.plan) }),
  };
}

/**
 * Runs `operation` for the parsed `command` on the saved site `name`, through its command door
 * (`cli/door-client/site-run`), the project in `projectFolder` naming it. Nothing of this machine's
 * database is named, read or opened, whatever `DATABASE_URL` says. Before the operation is sent,
 * the run's target line names the site and who the run acts as there, and a person's own change is
 * asked about at their terminal (`cli/site-questions`): a no, or a `--yes` that can't answer, ends
 * the run with nothing sent to run. Never throws: a refusal ends the run with 2 where something
 * named must be fixed or allowed first, and anything else with 1.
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
  if (
    command.opts<{ productionDatabase?: boolean }>().productionDatabase === true
  ) {
    // Leave for a production-stamped database on this machine does nothing through a site's
    // door, so it is refused rather than silently ignored, before anything is sent.
    return endedEarly(
      "site",
      RUN_EXIT_CODES.refused,
      productionDatabaseOnSite(operation.command, name)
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
    const dryRun = command.opts<{ dryRun?: boolean }>().dryRun === true;
    const asked = await askBeforeRun(
      {
        operation,
        site: site.saved,
        input,
        yes: command.opts<{ yes?: boolean }>().yes === true,
        dryRun,
      },
      await questionDeps(site, operation, input, deps.fetch)
    );
    if (!asked.go) {
      return notSentOutcome(asked, {
        target,
        actor,
        environment: report.environment,
        held: report.held,
      });
    }
    const answer = await runOnSite(
      site,
      { operation: operation.id, input, dryRun },
      deps.fetch
    );
    if (answer.plan !== undefined) keepPlan(answer.plan);
    const ending = await heldEnding(command, operation, site, answer, deps);
    return {
      exitCode: ending.exitCode,
      result: answer.status === "done" ? (answer.result ?? null) : null,
      errors: ending.errors,
      target,
      actor,
      environment: report.environment,
      held: report.held,
      ...(answer.plan === undefined
        ? {}
        : { plan: documentPlanOf(answer.plan) }),
      ...(ending.approval === undefined ? {} : { approval: ending.approval }),
      // A long operation's run started on the site: its ID, to follow it there.
      ...(answer.job === undefined ? {} : { job: documentJobOf(answer.job) }),
      // A list's page, as the same command on this machine hands it on.
      ...(answer.page === undefined ? {} : { page: { ...answer.page } }),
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
 * What a person reads of a background run started and not waited for: its ID, and how to follow
 * it, on the saved site `site` where it was started there.
 */
function startedLines(id: string, site: string | undefined): string[] {
  const where = site === undefined ? "" : ` --site ${site}`;
  return [
    `Runs in the background as ${id}.`,
    `  Check it:  nextly jobs get ${id}${where}`,
    `  Cancel it: nextly jobs cancel ${id}${where}`,
  ];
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
