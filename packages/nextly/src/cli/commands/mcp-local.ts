/**
 * `nextly mcp`'s local door: the project's own database, on this machine, as its local owner.
 *
 * What it hands the stdio export is what every command built from the operation list already
 * uses on this machine (`operations/run/cli.ts`): the command line's gate settles who the server
 * acts as at its first connection, the run path checks that person's permission and plans each
 * call, the approval rules weigh the database's stamp, and the site's data is reached through the
 * Direct API booted on the same connection. Some things differ, because an agent asks rather
 * than the person, and keeps asking for as long as it stays connected:
 * - each run that changes something is recorded with the agent and its session beside the person
 *   (`sessionActivity`);
 * - the site stays booted for the connection's life, since a coding tool sends many calls on one
 *   connection, and it starts plan-only, as stored: a coding tool starts this command by itself,
 *   from any worktree of the project, often several against one database on this machine, so it
 *   never syncs the configuration it was started with into that database, nor migrates it;
 * - every call runs as the person the gate settled, whatever caller the package hands back, and
 *   only while that person can still act: one deactivated or deleted after the first connection
 *   is refused from the next call on, as the gate would refuse them.
 *
 * Before the site has an administrator the gate answers that there is no one to act as: the
 * server is then setup-only, serving the one tool that says where things stand.
 *
 * @module cli/commands/mcp-local
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { siteOperationList } from "../../api/command-door/site-actor";
import { getService } from "../../di/service-access";
import { readThisDatabaseEnvironment } from "../../domains/environments/this-database";
import { NextlyError } from "../../errors/nextly-error";
import { getEventBus } from "../../events/event-bus";
import type { ListedOperation, OperationList } from "../../operations/list";
import { localAndDeployApprovals } from "../../operations/run/approval";
import { localCaller } from "../../operations/run/local-door";
import { LOCAL_SITE } from "../../operations/run/local-site";
import type {
  OperationRunOutcome,
  RunCaller,
} from "../../operations/run/request";
import type { GlobalOptions } from "../context";
import { createContext } from "../context";
import { localOwnerGone } from "../errors/areas/local-owner";
import type { CliError } from "../errors/cli-error";
import type { ResolvedPerson } from "../local-owner/person";
import { localPeopleOn } from "../local-owner/read-users";
import { runGateAnswer, throwGateRefusals } from "../local-owner/setup-only";
import { createCliAdapter } from "../utils/adapter";
import { databaseEnvOrThrow } from "../utils/command-prerequisites";
import type { loadConfig } from "../utils/config-loader";

import {
  heldRefusal,
  mcpPageOf,
  refusalForAgent,
  sessionActivity,
  SETUP_TOOL_NAME,
  toolNamesOf,
  type McpOperationSource,
  type McpOutcome,
  type McpSession,
} from "./mcp-door";
import { withBootedPlugins } from "./plugin-hook-boot";

type LoadedConfig = Awaited<ReturnType<typeof loadConfig>>;

/** What the local door hands the stdio export, and how long it is open for. */
export interface LocalDoor {
  readonly source: McpOperationSource<RunCaller>;
  readonly caller: RunCaller;
  /** No administrator exists yet: only the setup tool is served. */
  readonly setupOnly: boolean;
}

/**
 * The answer a run gives the adapter, or the refusal that ends it, from the run path's outcome.
 *
 * @internal Exported for its test.
 */
export function outcomeForAgent(outcome: OperationRunOutcome): McpOutcome {
  if (outcome.status === "done" || outcome.status === "started") {
    return {
      result: outcome.result,
      ...(outcome.page === undefined ? {} : { page: mcpPageOf(outcome.page) }),
      ...(outcome.job === undefined ? {} : { job: outcome.job }),
    };
  }
  if (outcome.status === "held" && outcome.approval !== undefined) {
    throw heldRefusal(outcome.approval);
  }
  // Refused, invalid or failed: the run path's own error, which names what to fix and what was
  // left as it was. A run that ended without one is answered as core's internal error.
  if (!NextlyError.is(outcome.error)) {
    throw NextlyError.internal({
      logContext: {
        reason: "mcp-run-ended-without-error",
        status: outcome.status,
      },
    });
  }
  throw outcome.status === "refused" || outcome.status === "invalid"
    ? refusalForAgent(outcome.error)
    : outcome.error;
}

/**
 * The refusal of a call once `person`, settled by the gate at the first connection, can no longer
 * act, read again from the database: deleted, deactivated, or back to an invitation not accepted.
 * A coding tool can stay connected for days, so the gate's one answer at the start is not enough.
 */
async function personGone(
  adapter: DrizzleAdapter,
  person: ResolvedPerson
): Promise<CliError | undefined> {
  const now = await localPeopleOn(adapter).personById(person.userId);
  if (now === undefined) return localOwnerGone(person.email, "deleted");
  if (now.isActive) return undefined;
  // Inactive because the account was deactivated, which stamps the time, or because its
  // invitation was never accepted, which leaves the stamp empty (`resolve.ts`).
  return localOwnerGone(
    person.email,
    now.deactivatedAt !== null ? "deactivated" : "not-finished-sign-up"
  );
}

/** What opening the local door needs beyond the configuration, replaceable in a test. */
export interface LocalDoorDeps {
  /** The site's operation list, once it has started: core's, then its plugins'. */
  operationList(): Promise<OperationList>;
}

export const REAL_LOCAL_DOOR_DEPS: LocalDoorDeps = {
  operationList: () => siteOperationList(),
};

/**
 * Opens the project's database as the command line opens it for a run that may change things
 * (the gate settling who the server acts as at this first connection, or refusing), starts the
 * site on it, and runs `serve` with the door, the site kept started until `serve` settles. The
 * connection is closed after.
 */
export async function withLocalDoor<T>(
  loaded: LoadedConfig,
  globals: GlobalOptions,
  session: McpSession,
  deps: LocalDoorDeps,
  serve: (door: LocalDoor) => Promise<T>
): Promise<T> {
  const database = databaseEnvOrThrow();
  // The gate's refusal comes back to the command as an error, to be written on its one line.
  throwGateRefusals();
  const adapter = (await createCliAdapter({
    dialect: database.dialect,
    databaseUrl: database.databaseUrl,
  })) as unknown as DrizzleAdapter;
  try {
    const logger = createContext(globals).logger;
    const here = await readThisDatabaseEnvironment(adapter, logger);
    const gate = runGateAnswer();
    if (gate.kind !== "person" && gate.kind !== "no-administrator") {
      // The gate settles who acts at the first connection, or refuses: an answer of neither is a
      // server that would refuse every call, so it does not start.
      throw NextlyError.internal({
        logContext: { reason: "mcp-gate-unsettled", gate: gate.kind },
      });
    }
    const setupOnly = gate.kind === "no-administrator";
    const caller = localCaller(adapter, gate, loaded.config);
    const approval = localAndDeployApprovals({
      stamp: here.stampUnreadable ? "unreadable" : here.environment,
      productionDatabase: false,
    });
    const cause = Symbol("nextly mcp");
    const { value } = await withBootedPlugins(
      {
        appConfig: loaded.appConfig,
        pluginConsent: loaded.pluginConsent,
        adapter,
        logger,
        projectRoot: loaded.projectRoot,
        // As stored, with or without a person: no schema lock, code-first sync, Builder
        // reconcile or migration at start (the module comment says why). A run still makes its
        // own writes on the schema as stored, as the command line's plan-only runs do.
        mode: "plan-only",
        running: { name: "`nextly mcp`", logContext: { command: "mcp" } },
      },
      cause,
      async () => {
        const list = await deps.operationList();
        // Names from the whole list, which settles them, so narrowing what is handed over below
        // never renames a tool.
        const toolNameOf = toolNamesOf(list.operations);
        // Before an administrator exists, only the setup tool is handed over: the package serves
        // only that tool too, so this is the second line, kept in core because the caller is no
        // one and the run path lets no one run setup work on this machine.
        const operations: readonly ListedOperation[] = setupOnly
          ? list.operations.filter(op => toolNameOf(op) === SETUP_TOOL_NAME)
          : list.operations;
        const handed = new Set(operations.map(op => op.id));
        const source: McpOperationSource<RunCaller> = {
          operations,
          toolNameOf,
          // The caller the package hands back is not read: every call acts as the person core
          // settled, as `mcp-site.ts` acts as the site's agent pass.
          run: async (operation, input) => {
            if (!handed.has(operation.id)) {
              // Only an operation handed over runs: the source is the door, whatever asks it. The
              // package asks only for what it was handed, so anything else is core's internal error.
              throw NextlyError.internal({
                logContext: {
                  reason: "mcp-operation-not-handed",
                  operation: operation.id,
                },
              });
            }
            if (gate.kind === "person") {
              const gone = await personGone(adapter, gate.person);
              if (gone !== undefined) throw refusalForAgent(gone);
            }
            return getEventBus()
              .runCaused(cause, () =>
                list.run(
                  {
                    operation: operation.id,
                    input,
                    door: "local",
                    caller,
                    byAgent: true,
                  },
                  {
                    approval,
                    site: LOCAL_SITE,
                    activity: sessionActivity(session),
                    runs: {
                      record: getService("dataRuns"),
                      operations: list.operations,
                    },
                  }
                )
              )
              .then(outcomeForAgent);
          },
        };
        return serve({ source, caller, setupOnly });
      }
    );
    return value;
  } finally {
    await adapter.disconnect().catch(() => {});
  }
}
