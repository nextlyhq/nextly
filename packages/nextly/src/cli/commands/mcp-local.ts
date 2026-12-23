/**
 * `nextly mcp`'s local door: the project's own database, on this machine, as its local owner.
 *
 * What it hands the stdio export is what every command built from the operation list already
 * uses on this machine (`operations/run/cli.ts`): the command line's gate settles who the server
 * acts as at its first connection, the run path checks that person's permission and plans each
 * call, the approval rules weigh the database's stamp, and the site's data is reached through the
 * Direct API booted on the same connection. Two things differ, both because an agent asks rather
 * than the person: each run that changes something is recorded with the agent and its session
 * beside the person (`sessionActivity`), and the site stays booted for the connection's life,
 * since a coding tool sends many calls on one connection.
 *
 * Before the site has an administrator the gate answers that there is no one to act as: the
 * server is then setup-only, serving the one tool that says where things stand, and the site
 * starts as stored, writing nothing of its own.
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
import { runGateAnswer, throwGateRefusals } from "../local-owner/setup-only";
import { createCliAdapter } from "../utils/adapter";
import { databaseEnvOrThrow } from "../utils/command-prerequisites";
import type { loadConfig } from "../utils/config-loader";

import {
  heldRefusal,
  mcpPageOf,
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

/** The answer a run gives the adapter, or the refusal that ends it, from the run path's outcome. */
function outcomeForAgent(outcome: OperationRunOutcome): McpOutcome {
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
  throw NextlyError.is(outcome.error)
    ? outcome.error
    : NextlyError.internal({
        logContext: {
          reason: "mcp-run-ended-without-error",
          status: outcome.status,
        },
      });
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
        // Before an administrator exists, the site starts as stored and writes nothing of its own.
        mode: setupOnly ? "plan-only" : "full",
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
          run: (operation, input, runAs) => {
            if (!handed.has(operation.id)) {
              // Only an operation handed over runs: the source is the door, whatever asks it. The
              // package asks only for what it was handed, so anything else is core's internal error.
              return Promise.reject(
                NextlyError.internal({
                  logContext: {
                    reason: "mcp-operation-not-handed",
                    operation: operation.id,
                  },
                })
              );
            }
            return getEventBus()
              .runCaused(cause, () =>
                list.run(
                  {
                    operation: operation.id,
                    input,
                    door: "local",
                    caller: runAs,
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
