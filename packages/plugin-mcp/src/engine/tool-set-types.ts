/**
 * What the adapter's parts share about a set of tools: one served tool, what
 * a door builds its set from, and what binds the set to one request.
 *
 * @module tool-set-types
 * @experimental
 */
import type { Server, Tool } from "@modelcontextprotocol/server";

import type { ToolLogger } from "./errors";
import type { ToolHints } from "./hints";
import type { ToolTableRow } from "./names";
import type { AgentOperation, Door } from "./operation";

/** One tool as the door serves it, built once. */
export interface ServedTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly annotations: ToolHints;
  /**
   * Whether it carries Claude Code's "requires user interaction" flag: its
   * operation waits for the site's approval page, on a door that reaches a
   * live site.
   */
  readonly requiresUserInteraction: boolean;
  /** Whether it pages, taking `limit` and `after` and answering with `page`. */
  readonly paged: boolean;
  /** The old names it still answers to, unlisted. */
  readonly oldNames: readonly string[];
  readonly operation: AgentOperation;
  /** Its row in the adapter's table: the inputs it sets itself, and what its answer leaves out. */
  readonly row: ToolTableRow;
  /** The tool's entry in `tools/list`, the same object for every request. */
  readonly definition: Tool;
}

/** What a door decides when it builds its tools. */
export interface ToolSetOptions {
  /** The door these tools are for; only operations that run on it are served. */
  readonly door: Door;
  /** The most elements one call's arguments may hold. */
  readonly maxInputElements?: number;
  /** The longest one call may take, in milliseconds: 55 seconds unless given. */
  readonly timeLimitMs?: number;
}

/** What one request binds: who is calling, and what they may use. */
export interface ToolBinding<Caller> {
  readonly caller: Caller;
  /**
   * Whether this caller may use `operation`. Leaving it out allows every
   * served tool; the operation engine still checks permission on each run.
   */
  allows?(operation: AgentOperation): boolean;
  /** The site's address, such as `https://example.com`, for admin links. */
  readonly adminOrigin?: string;
  readonly logger: ToolLogger;
  /** This request's ID; a fresh one per call when left out. */
  requestId?(): string;
}

/** A door's tools, built once. */
export interface ToolSet<Caller> {
  readonly door: Door;
  /** Every tool the door serves, in the order the operations were given. */
  readonly tools: readonly ServedTool[];
  /**
   * The IDs of the operations marked for agents on this door that the
   * adapter's table does not curate, or keeps from this door, in the order
   * given: passed over, so they get no tool and no call reaches them.
   */
  readonly passedOver: readonly string[];
  /**
   * Answers `tools/list` and `tools/call` on `server` for one caller. Call it
   * before the server connects; it declares the tools capability.
   */
  serve(server: Server, binding: ToolBinding<Caller>): void;
}
