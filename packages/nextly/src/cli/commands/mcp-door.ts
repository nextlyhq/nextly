/**
 * What `nextly mcp` hands `@nextlyhq/plugin-mcp`'s `./stdio` export, and the parts both of its
 * doors share: the operation source the adapter reads, and the session an agent's runs are
 * recorded under.
 *
 * Declared here, by core, rather than imported: core installs no MCP package, so the shape it
 * hands over is its own. The package's entry takes the same shape (`StdioServerOptions`), and the
 * two version in lockstep: `nextly mcp` loads the package only at core's exact version.
 *
 * @module cli/commands/mcp-door
 * @experimental
 */
import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";

import { NEXTLY_ERROR_STATUS } from "../../errors/error-codes";
import { NextlyError } from "../../errors/nextly-error";
import type { ListedOperation } from "../../operations/list";
import type { OperationJob } from "../../operations/long/job";
import {
  siteActivityLogFor,
  type OperationRunActivity,
  type OperationRunRow,
} from "../../operations/run/activity";
import type { OperationRunPage } from "../../operations/run/request";
import { toolNameMap } from "../../operations/tool-names";
import { isContentCode } from "../errors/areas/content";
import { CliError } from "../errors/cli-error";

import { terminalText } from "./login-site";

/**
 * The one tool served before the site has an administrator: the one that says where things stand
 * and how to create the first administrator. Named here as the package names it, since core hands
 * over only that tool's operation then (`mcp-local`), and says so to the person.
 */
export const SETUP_TOOL_NAME = "get_initial_context";

/** Where a run's list stands after a page, as the adapter reads it. */
export interface McpPage {
  readonly next: string | null;
  readonly limit: number;
  readonly total?: number;
  readonly truncated?: boolean;
}

/** What one run gives the adapter: its result, a list's page, a long operation's run. */
export interface McpOutcome {
  readonly result: unknown;
  readonly page?: McpPage;
  readonly job?: OperationJob;
}

/** The operations a door serves, their tool names, and the one way to run one, as the adapter reads them. */
export interface McpOperationSource<Caller> {
  readonly operations: readonly ListedOperation[];
  toolNameOf(operation: ListedOperation): string;
  run(
    operation: ListedOperation,
    input: unknown,
    caller: Caller
  ): Promise<McpOutcome>;
}

/** What `nextly mcp` hands the stdio export's `startStdioServer`. */
export interface McpStartOptions<Caller> {
  readonly coreVersion: string;
  aiTurnedOff(): boolean;
  readonly door: "local" | "site";
  readonly source: McpOperationSource<Caller>;
  readonly caller: Caller;
  readonly setupOnly: boolean;
  readonly instructions?: string;
  readonly adminOrigin?: string;
  readonly logger: {
    error(message: string, context: Record<string, unknown>): void;
  };
  readonly input: Readable;
  readonly output: Writable;
  readonly onClient?: (client: {
    readonly name: string;
    readonly version: string;
  }) => void;
}

/** A door the stdio export is serving. */
export interface McpServing {
  readonly tools: readonly string[];
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

/** The longest agent name a run's row keeps, as the agent's tool named itself. */
const MAX_AGENT_NAME = 100;

/**
 * The connection an agent's runs are recorded under: its own ID, and the agent's name, the name
 * a coding tool was detected by until it names itself when it connects.
 */
export interface McpSession {
  readonly id: string;
  agent: string;
}

/** A new session, for the agent detected running the command, or a coding tool not named yet. */
export function newMcpSession(detected: string | null): McpSession {
  return { id: randomUUID(), agent: detected ?? "Coding tool" };
}

/**
 * Takes the name the coding tool gave itself when it connected, as the session's agent: its own
 * text, made safe to print and bounded, and kept as detected where it gave none.
 */
export function nameSessionAgent(session: McpSession, name: string): void {
  const shown = terminalText(name).trim().slice(0, MAX_AGENT_NAME);
  if (shown !== "") session.agent = shown;
}

/**
 * The Activity log rows of a session's runs on this machine: each run that changed something,
 * as the local door records, naming the person it ran as, the agent that asked and the session.
 * Reads get no row, as on every run from this machine.
 */
export function sessionActivity(session: McpSession): OperationRunActivity {
  return Object.freeze({
    record: (row: OperationRunRow) =>
      siteActivityLogFor({
        // The local MCP server holds no credential; its session stands in, so the row says which
        // connection asked.
        kind: "mcp-session",
        id: session.id,
        agent: { name: session.agent, sessionId: session.id },
      }).record(row),
  });
}

/** Each operation's tool name, from the list's one name map, in the list's order. */
export function toolNamesOf(
  operations: readonly ListedOperation[]
): (operation: ListedOperation) => string {
  const { names } = toolNameMap(operations);
  const byId = new Map(operations.map((op, i) => [op.id, names[i] ?? op.id]));
  return operation => byId.get(operation.id) ?? operation.id;
}

/** A run's page, as the adapter reads it. */
export function mcpPageOf(page: OperationRunPage): McpPage {
  return {
    next: page.next,
    limit: page.limit,
    ...(page.total === null ? {} : { total: page.total }),
    truncated: page.truncated,
  };
}

/**
 * The status of the command line's refusals that say more exactly than "you may not" what is wrong:
 * that of the code a request is refused with for the same reason.
 */
const REFUSAL_STATUS: Readonly<Record<string, number>> = Object.freeze({
  INPUT_REFUSED: NEXTLY_ERROR_STATUS.VALIDATION_ERROR,
  SITE_NOT_SIGNED_IN: NEXTLY_ERROR_STATUS.AUTH_REQUIRED,
});

/**
 * A run's refusal as the adapter reads one, which advises the agent by its status: fix the input,
 * ask for the permission, check the name, or try again later. The command line's own errors carry
 * none, so without this each would read as a failure to try again. One a site answered keeps the
 * site's code and status; any other is a refusal of the person, as a site's door answers it
 * (`refusalOf`). An error that is no refusal, a site's failure among them, is kept as it is. The
 * error's `next` stays out: it is for the person at the terminal, and may name acting as another.
 * A refused save of content is answered as the operation refused it, by its own code, so an agent
 * reads the same whether the site is on this machine or not.
 */
export function refusalForAgent(error: unknown): unknown {
  if (!(error instanceof CliError)) return error;
  const answered = error.logContext?.status;
  if (
    answered === null ||
    (typeof answered === "number" && (answered < 400 || answered >= 500))
  ) {
    return error;
  }
  const siteCode = error.logContext?.code;
  const { cause } = error;
  const refusedSave = isContentCode(error.code) && NextlyError.is(cause);
  return new NextlyError({
    code: refusedSave
      ? cause.code
      : error.code === "SITE_CALL_FAILED" && typeof siteCode === "string"
        ? siteCode
        : error.code,
    publicMessage: refusedSave ? cause.publicMessage : error.publicMessage,
    publicData: error.publicData,
    statusCode:
      REFUSAL_STATUS[error.code] ??
      (typeof answered === "number" ? answered : NEXTLY_ERROR_STATUS.FORBIDDEN),
    logContext: error.logContext,
    cause: error,
  });
}

/**
 * The refusal of a run held for a person's approval: the adapter answers a tool only with a
 * result or a refusal, and an agent can't approve, so the run is answered as waiting, with the
 * page where the person decides.
 */
export function heldRefusal(approval: {
  readonly id: string;
  readonly link: string;
}): NextlyError {
  // The page's address is the site's own, made safe to print; the agent needs it to send the
  // person there, so it is in the message, the one place a refusal carries text to the agent.
  return new NextlyError({
    code: "FORBIDDEN",
    publicMessage: `This run waits for a person's approval at ${terminalText(approval.link)}. Ask the person to open that page; don't call it again until they have decided.`,
    logContext: { reason: "mcp-run-held", approval: approval.id },
  });
}
