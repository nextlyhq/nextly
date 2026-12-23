/**
 * `@nextlyhq/plugin-mcp/stdio`: the local MCP server that `nextly mcp` starts
 * for a coding tool on the person's machine.
 *
 * Core's command is only the loader: it refuses while AI is turned off, finds
 * this package in the project at exactly core's version, and hands this entry
 * what it already holds: the operation list as the adapter reads it, the
 * caller every call acts as (the project's local owner, or the person an
 * agent pass acts for on a saved site), and whether the site has an
 * administrator yet. This entry refuses again under the same setting, builds
 * the door's tools once with the adapter the AI-app door uses, and serves
 * them over standard input and output.
 *
 * It needs no `@nextlyhq/plugin-sdk`: a project that installs this package
 * only for its coding tools does not add the plugin to its config, and has no
 * SDK to load.
 *
 * @module stdio
 * @experimental
 */
import { createRequire } from "node:module";
import type { Readable, Writable } from "node:stream";

import { buildToolSet, type OperationSource, type ToolLogger } from "../engine";

import {
  serveToolSet,
  SETUP_TOOL_NAME,
  stdioRefusal,
  type StdioClient,
  type StdioDoor,
  type StdioDoorName,
} from "./serve";

export {
  SETUP_TOOL_NAME,
  type StdioClient,
  type StdioDoor,
  type StdioDoorName,
};

// Read from the manifest, as the plugin's root entry reads it, so the version
// this server checks and names cannot drift from what ships.
const require = createRequire(import.meta.url);
const { version: PACKAGE_VERSION } = require("../../package.json") as {
  version: string;
};

/**
 * What core's `nextly mcp` hands the server.
 *
 * @experimental
 */
export interface StdioServerOptions<Caller> {
  /**
   * Core's own version. Every Nextly package versions in lockstep, and the
   * tools are built from core's operation list, so a server of another
   * version refuses to start rather than describe operations it was not
   * built against.
   */
  readonly coreVersion: string;
  /**
   * Core's one answer to whether AI is turned off for the site
   * (`NEXTLY_AI=off` where it runs, or `ai: "off"` in its config). Asked
   * before anything is built, and the server refuses to start while it says
   * so.
   */
  aiTurnedOff(): boolean;
  /** Which door the tools are served on: this machine's database, or a saved site's command door. */
  readonly door: StdioDoorName;
  /**
   * The operation list as the adapter reads it, and the one way to run an
   * operation: through core's run path, as `caller`, recorded as the agent's.
   */
  readonly source: OperationSource<Caller>;
  /** Who every call acts as, handed to each run unchanged. */
  readonly caller: Caller;
  /** The site has no administrator yet: only `get_initial_context` is served. */
  readonly setupOnly: boolean;
  /** What the coding tool is told when it connects. */
  readonly instructions?: string;
  /** The site's address, for admin links in answers. */
  readonly adminOrigin?: string;
  /** Where unexpected failures are written: never standard output. */
  readonly logger: ToolLogger;
  /** The streams the protocol is read from and written to; standard input and output unless given. */
  readonly input?: Readable;
  readonly output?: Writable;
  /** Told once the coding tool has connected and named itself. */
  readonly onClient?: (client: StdioClient) => void;
}

/**
 * Refuses to start under AI turned off, or with core at another version than
 * this package, before anything is built.
 */
function refuseToStart(options: {
  readonly coreVersion: string;
  aiTurnedOff(): boolean;
}): void {
  if (options.aiTurnedOff()) {
    throw stdioRefusal(
      "mcp-stdio-ai-off",
      'AI is turned off for this site (NEXTLY_AI=off where it runs, or ai: "off" in its Nextly config), so the MCP server did not start.'
    );
  }
  if (options.coreVersion !== PACKAGE_VERSION) {
    throw stdioRefusal(
      "mcp-stdio-version",
      `@nextlyhq/plugin-mcp ${PACKAGE_VERSION} serves only nextly ${PACKAGE_VERSION}, and this project runs nextly ${options.coreVersion}, so the MCP server did not start.`,
      { package: PACKAGE_VERSION, core: options.coreVersion }
    );
  }
}

/**
 * Starts the local MCP server: refuses while AI is turned off or with core at
 * another version, builds the door's tools once from `source` with the
 * adapter's own table (refusing to start, naming each tool, where any can't be
 * served), then serves them over stdio until the coding tool closes its end.
 *
 * @throws NextlyError (`FORBIDDEN`) when AI is turned off or the versions differ,
 *   and (`INVALID_INPUT`) when the tool list can't be built.
 * @experimental
 */
export async function startStdioServer<Caller>(
  options: StdioServerOptions<Caller>
): Promise<StdioDoor> {
  refuseToStart(options);
  const tools = buildToolSet(options.source, { door: options.door });
  return serveToolSet(tools, {
    version: PACKAGE_VERSION,
    caller: options.caller,
    toolNameOf: operation => options.source.toolNameOf(operation),
    setupOnly: options.setupOnly,
    logger: options.logger,
    ...(options.instructions === undefined
      ? {}
      : { instructions: options.instructions }),
    ...(options.adminOrigin === undefined
      ? {}
      : { adminOrigin: options.adminOrigin }),
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.output === undefined ? {} : { output: options.output }),
    ...(options.onClient === undefined ? {} : { onClient: options.onClient }),
  });
}
