/**
 * The command line's runner for the commands built from the operation list: each run of a built
 * command goes through the one run path, as the person the command line's gate settled.
 *
 * A run, in order:
 * 1. the door, from where the run would reach: `--site` asks for a saved site's command door,
 *    which this version can't reach yet (exit 1); a database not on this machine is a live site,
 *    reached only through its command door or from its deploy pipeline, so outside one it is
 *    refused naming `--site` (exit 2), and inside one the deployment's door is not reachable yet
 *    (exit 1); otherwise the person's own machine. A door the operation does not run on is
 *    refused (exit 2). All of this before anything is read;
 * 2. the input, from the command's input flags (`cli/render/input-flags.ts`);
 * 3. the project's configuration, then the database: the command line's gate settles who the
 *    run acts as at that first connection, or ends the run with its refusal;
 * 4. the run path (`runOperation`, through the list's `run`) as that person, with the site's data
 *    reached through the Direct API booted on the same connection, checked as the person;
 * 5. the outcome written as the JSON document or as text, and the run ends with its exit code
 *    from the one table (`RUN_EXIT_CODES`).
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

import { withBootedPlugins } from "../../cli/commands/plugin-hook-boot";
import { createContext, type GlobalOptions } from "../../cli/context";
import { databaseText } from "../../cli/database-target";
import { runDatabaseTarget } from "../../cli/environment";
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
  type TextStyle,
} from "../../cli/render/run-operation";
import { exitRun } from "../../cli/usage-data/exit";
import { createCliAdapter, openDryRunAdapter } from "../../cli/utils/adapter";
import { databaseEnvOrThrow } from "../../cli/utils/command-prerequisites";
import { loadConfig } from "../../cli/utils/config-loader";
import { getEventBus } from "../../events/event-bus";
import type { Door, OperationDefinition, OperationPlan } from "../definition";
import { assembleOperationList, type OperationList } from "../list";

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
  operation: OperationDefinition,
  site: string | undefined
): { door: Door } | { outcome: RunOutcome<unknown> } {
  const doors = cliDoorsOf(operation);
  if (site !== undefined) {
    // `--site` reaches only a command on the site door: the program refused any other before
    // its action ran.
    return {
      outcome: endedEarly(
        "site",
        RUN_EXIT_CODES.invalid,
        operationDoorNotAvailable(operation.command, "site")
      ),
    };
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
          ? operationDoorNotAvailable(operation.command, "deploy")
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
 * The run's database, opened as a run of its kind opens it: a dry run's read-only, creating
 * nothing (no SQLite file or folder, no PostgreSQL schema), and refused as not there where it is
 * not; any other run's as every command opens it.
 */
async function openFor(
  database: ReturnType<typeof databaseEnvOrThrow>,
  dryRun: boolean
): Promise<DrizzleAdapter> {
  const connection = {
    dialect: database.dialect,
    databaseUrl: database.databaseUrl,
  };
  if (!dryRun) {
    return (await createCliAdapter(connection)) as unknown as DrizzleAdapter;
  }
  const opened = await openDryRunAdapter(connection);
  if ("missing" in opened) {
    throw connectionFailure(database.dialect, opened.missing);
  }
  return opened as unknown as DrizzleAdapter;
}

/** A plan as the JSON document carries it. */
function documentPlanOf(plan: OperationPlan): DocumentPlan {
  return {
    id: plan.id,
    fingerprint: plan.fingerprint,
    level: plan.level,
    steps: plan.steps,
  };
}

/** The run path's outcome as the command line writes it. */
function renderedOutcome(
  outcome: OperationRunOutcome,
  target: DocumentTarget,
  actor: DocumentActor
): RunOutcome<unknown> {
  return {
    exitCode: outcome.exitCode,
    result: outcome.status === "done" ? outcome.result : null,
    errors: outcome.error === undefined ? [] : [outcome.error],
    target,
    actor,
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
  keepPlan: (plan: OperationPlan) => void
): Promise<RunOutcome<unknown>> {
  const globals = command.optsWithGlobals<GlobalOptions & { site?: string }>();
  const outside = outsideProject(operation, globals.cwd);
  if (outside !== undefined) return outside;
  const found = doorOf(operation, globals.site);
  if ("outcome" in found) return found.outcome;
  const { door } = found;
  const target = (): DocumentTarget =>
    documentTargetOf(door, runDatabaseTarget());
  try {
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
    // The gate settles who the run acts as at this first connection, or ends the run.
    const adapter = await openFor(database, dryRun);
    try {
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
      // A dry run, and a run those checks refuse, start plan-only: they change nothing, and the
      // refused run still reaches the run path, which refuses it the same way and records it in
      // the Activity log.
      const planOnly = dryRun || refused !== undefined;
      const outcome =
        operation.permission.kind === "project"
          ? // Project work reaches no site data, so nothing is booted for it.
            await ask()
          : await bootedFor(operation, loaded, adapter, globals, planOnly, ask);
      if (outcome.plan !== undefined) keepPlan(outcome.plan);
      return renderedOutcome(outcome, target(), actor);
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
      target: target(),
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
      // A dry run changes nothing, the start included: it serves the schema as stored.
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
function planLines(plan: OperationPlan): string[] {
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

/** The result as text: as indented JSON, one line each. */
function resultLines(result: unknown): string[] {
  if (result === null || result === undefined) return [];
  return JSON.stringify(result, null, 2).split("\n");
}

/**
 * The text of a run's outcome: its errors on standard error in the CLI's error shape, each
 * naming what to fix; then a dry run's plan, a held run's approval request, or a done run's
 * result.
 */
function outcomeText(
  globals: GlobalOptions,
  dryRun: boolean,
  planOf: () => OperationPlan | undefined
): (outcome: RunOutcome<unknown>, style: TextStyle) => string[] {
  return (outcome, style) => {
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
      return [
        "Dry run: nothing was changed.",
        ...(plan === undefined ? [] : planLines(plan)),
      ];
    }
    return resultLines(outcome.result);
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
    let plan: OperationPlan | undefined;
    const exitCode = await runOperationCommand({
      operation,
      command,
      run: () =>
        commandOutcome(list, operation, command, made => {
          plan = made;
        }),
      text: outcomeText(
        globals,
        command.opts<{ dryRun?: boolean }>().dryRun === true,
        () => plan
      ),
    });
    // Every line written, a piped one included, before the process ends.
    await standardOutputWritten();
    // Ended here, through the run's one way out, which sends its usage data first: a booted site
    // or an open pool can hold the process.
    await exitRun(exitCode);
  };
}
