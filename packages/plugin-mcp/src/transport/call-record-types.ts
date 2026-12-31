/**
 * What the record of a request's tool calls is, apart from how it is kept, so
 * the request's own scope can carry one without reaching the tools.
 *
 * @module transport/call-record-types
 */
import type { CallToolResult } from "@modelcontextprotocol/server";

/** The library's handler of `tools/call`, by what is used of it here. */
export type CallHandler = (
  request: { params: { name: string; arguments?: unknown } },
  context: { mcpReq: { id: unknown } }
) => CallToolResult | Promise<CallToolResult>;

/** The calls of one request, and their record. */
export interface CallRecord {
  /** The ID this request goes by: in its answer, its refusals and its rows. */
  readonly requestId: string;
  /** `handler`, recording each call it answers. */
  around(handler: CallHandler): CallHandler;
  /** Record every call as refused with what `answer` says: none of them runs. */
  refusedWhole(answer: CallToolResult): Promise<void>;
  /** Record what never reached a handler, as refused. */
  finish(): Promise<void>;
}
