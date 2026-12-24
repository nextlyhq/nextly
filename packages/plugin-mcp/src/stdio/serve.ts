/**
 * The local MCP door: a door's prebuilt tools served over standard input and
 * output, for a coding tool that starts `nextly mcp` on the person's machine.
 *
 * Kept apart from the entry (`./index.ts`), which builds the tools with the
 * adapter's own table, so the engine's tests can serve their fixture tools
 * through this same code. Nothing here imports `@nextlyhq/plugin-sdk`: a
 * project that installs this package only for its coding tools has no SDK,
 * and the stdio export must load without it.
 *
 * @module stdio/serve
 * @experimental
 */
import type { Readable, Writable } from "node:stream";

import { Server } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { NextlyError } from "nextly/errors";

import type { AgentOperation, ToolLogger, ToolSet } from "../engine";
import { PRIVATE_ANSWER, SERVED_REVISIONS } from "../transport/limits";

/** How this install names itself to a coding tool: the product, as the AI-app door does. */
const SERVER_NAME = "nextly";

/**
 * The one tool served before the site has an administrator. Until then the
 * command line acts as no one, so nothing that reads or changes the site's
 * content may run; the tool that says where things stand, and how to create
 * the first administrator, may.
 */
export const SETUP_TOOL_NAME = "get_initial_context";

/** The doors the stdio server can be: the person's own machine, or a saved site's command door. */
export type StdioDoorName = "local" | "site";

/** The coding tool that connected, as it named itself. */
export interface StdioClient {
  readonly name: string;
  readonly version: string;
}

/** What serving a door's tools over stdio needs, beside the tools themselves. */
export interface StdioServeOptions<Caller> {
  /** The version the server names itself with: the package's, which is core's. */
  readonly version: string;
  /** Who every call acts as: the door's caller, handed to each run unchanged. */
  readonly caller: Caller;
  /** The tool name of an operation, as the door's operation list names it. */
  toolNameOf(operation: AgentOperation): string;
  /**
   * The site has no administrator yet: only {@link SETUP_TOOL_NAME} is
   * listed and callable.
   */
  readonly setupOnly: boolean;
  /** What the coding tool is told when it connects, such as how to create the first administrator. */
  readonly instructions?: string;
  /** The site's address, for admin links in answers. */
  readonly adminOrigin?: string;
  /** Where a tool's unexpected failures are written: never standard output. */
  readonly logger: ToolLogger;
  /** The stream the protocol is read from; standard input unless given. */
  readonly input?: Readable;
  /** The stream only protocol messages are written to; standard output unless given. */
  readonly output?: Writable;
  /** Told once the coding tool has connected and named itself. */
  readonly onClient?: (client: StdioClient) => void;
}

/** A stdio door that is serving. */
export interface StdioDoor {
  /** The names of the tools the door lists, in the order it lists them. */
  readonly tools: readonly string[];
  /** Settles once the connection has ended: the coding tool closed its end, or `close` was called. */
  readonly closed: Promise<void>;
  /** Ends the connection. */
  close(): Promise<void>;
}

/**
 * Serves `tools` over stdio for one caller until the coding tool closes its
 * end. A connection is one caller, so the server and its binding are made
 * once, here, rather than per request as the AI-app door makes them.
 */
export async function serveToolSet<Caller>(
  tools: ToolSet<Caller>,
  options: StdioServeOptions<Caller>
): Promise<StdioDoor> {
  // Before an administrator exists, the setup tool alone: the same filter
  // the adapter applies to every caller, so a tool left out is refused
  // exactly as one that doesn't exist.
  const allows = (operation: AgentOperation): boolean =>
    !options.setupOnly || options.toolNameOf(operation) === SETUP_TOOL_NAME;
  const server = new Server(
    { name: SERVER_NAME, version: options.version },
    {
      // The AI-app door's revisions and cache hints, stated rather than left
      // to the library's defaults, so the two doors answer one client the
      // same way. The bound on a call's arguments is the adapter's own, the
      // same on every door.
      supportedProtocolVersions: [...SERVED_REVISIONS],
      cacheHints: {
        "server/discover": PRIVATE_ANSWER,
        "tools/list": PRIVATE_ANSWER,
      },
      ...(options.instructions === undefined
        ? {}
        : { instructions: options.instructions }),
    }
  );
  tools.serve(server, {
    caller: options.caller,
    allows,
    ...(options.adminOrigin === undefined
      ? {}
      : { adminOrigin: options.adminOrigin }),
    logger: options.logger,
  });
  if (options.onClient !== undefined) {
    const onClient = options.onClient;
    server.oninitialized = () => {
      const client = server.getClientVersion();
      if (client !== undefined) {
        onClient({ name: client.name, version: client.version });
      }
    };
  }
  let ended: () => void = () => {};
  const closed = new Promise<void>(resolve => {
    ended = resolve;
  });
  server.onclose = () => ended();
  await server.connect(
    new StdioServerTransport(
      options.input ?? process.stdin,
      options.output ?? process.stdout
    )
  );
  return Object.freeze({
    tools: Object.freeze(
      tools.tools.filter(tool => allows(tool.operation)).map(tool => tool.name)
    ),
    closed,
    close: () => server.close(),
  });
}

/** The server's refusal to start, for `reason`, with `message` as the person reads it. */
export function stdioRefusal(
  reason: "mcp-stdio-ai-off" | "mcp-stdio-version",
  message: string,
  logContext: Record<string, unknown> = {}
): NextlyError {
  // A plain `NextlyError` rather than a CLI code, which lives in core: core's
  // command refuses both before it loads this entry, so this is the second
  // line, met only by a caller that skipped those checks, and its message is
  // reported as it is.
  return new NextlyError({
    code: "FORBIDDEN",
    publicMessage: message,
    logContext: { reason, ...logContext },
  });
}
