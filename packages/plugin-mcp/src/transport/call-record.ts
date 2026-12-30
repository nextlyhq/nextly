/**
 * A record of every tool call the endpoint is sent, in the site's activity log:
 * one row for each, reads and refusals included.
 *
 * A row says who called, through which app or key, which tool, the names of the
 * inputs it was sent, the document it was about, how it ended and the request ID
 * the caller was given. It never holds what an input held. A name the tool
 * doesn't declare is the caller's own text, so such inputs are only counted, and
 * a name that is no tool isn't written at all. Who called is core's own
 * (`ctx.recordToolCall`), and so is the check that a document is there.
 *
 * ## Where a call is seen
 *
 * - A call the protocol library gives to a tool, or answers itself because there
 *   is no such tool or its input isn't the tool's, is recorded as it is
 *   answered: {@link recordingCalls} stands around the library's own handler.
 * - A call of a request the limits have no room for is recorded before the
 *   request is answered, and none of it runs.
 * - A call the library refuses before that handler is recorded once the answer
 *   ends, or at once where the whole request was refused.
 *
 * The last two are told by tool: one row for each tool the request called, with
 * how many calls it stands for, since one request can hold thousands of calls
 * that cost nothing to refuse.
 *
 * A request core refuses for its credential never gets here, so nobody without
 * one can fill the log. Nor is a request refused before its body is read (sent
 * to another address, or past the most a minute) known to hold a call.
 *
 * The answer waits for the row, for two seconds at most, because a server may
 * stop as soon as it has answered. A row that can't be written changes nothing
 * for the caller.
 *
 * @module transport/call-record
 */
import {
  ProtocolError,
  type CallToolResult,
  type McpServer,
} from "@modelcontextprotocol/server";
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import type { SentCall } from "../limits/call-limits";
import { CHANGING_TOOLS } from "../tools/changing";
import { declaredInputs } from "../tools/served";

import type { CallHandler, CallRecord } from "./call-record-types";

/** A row, as core takes it. */
type Row = Parameters<NonNullable<PluginRouteContext["recordToolCall"]>>[0];

/** How a call ended. */
type End = Pick<Row, "outcome" | "reason"> & { readonly requestId?: string };

/** What a request's calls are recorded with. */
export interface RecordedRequest {
  readonly ctx: PluginRouteContext;
  readonly requestId: string;
  readonly calls: readonly SentCall[];
  /** The checked host name of the app that called. */
  readonly address?: () => Promise<string | null>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The codes that say a call went wrong while it worked; any other refused it. */
const WENT_WRONG: ReadonlySet<string> = new Set([
  "DATABASE_BUSY",
  "DATABASE_ERROR",
  "EXTERNAL_SERVICE_ERROR",
  "INTERNAL_ERROR",
  "RULE_COULD_NOT_RUN",
  "TOOL_TIMED_OUT",
]);

/** A refusal as every tool answers one. */
const Refusal = z.object({
  error: z.object({ code: z.string(), requestId: z.string().optional() }),
});

const INVALID: End = { outcome: "refused", reason: "VALIDATION_ERROR" };
const FAILED: End = { outcome: "failed", reason: "INTERNAL_ERROR" };

/** How the library words an input a tool doesn't take, which it refuses itself. */
const INPUT_REFUSED = /^(?:Input validation error|Invalid arguments for tool)\b/;

/** How a call ended, by its answer. */
function endOf(answer: CallToolResult): End {
  if (answer.isError !== true) return { outcome: "done" };
  const said = Refusal.safeParse(answer.structuredContent);
  if (said.success) {
    const { code, requestId } = said.data.error;
    return {
      outcome: WENT_WRONG.has(code) ? "failed" : "refused",
      reason: code,
      ...(requestId === undefined ? {} : { requestId }),
    };
  }
  const [first] = answer.content;
  return first?.type === "text" && INPUT_REFUSED.test(first.text)
    ? INVALID
    : FAILED;
}

/** The document `input` names, whichever way the tool takes one. */
function documentIn(input: Record<string, unknown>): Row["document"] {
  const { single, collection, id } = isRecord(input.document)
    ? input.document
    : input;
  if (typeof single === "string") return { single };
  if (typeof collection !== "string") return undefined;
  return { collection, ...(typeof id === "string" ? { id } : {}) };
}

/** The record of one request's calls. */
export function callRecordOf({
  ctx,
  requestId,
  calls,
  address,
}: RecordedRequest): CallRecord {
  /** The calls nothing is known of yet. */
  const waiting = [...calls];
  let whole = false;

  /** One row for `same`, calls of one tool that ended alike. */
  async function tell(
    same: readonly SentCall[],
    end: End,
    durationMs?: number
  ): Promise<void> {
    const [call] = same;
    if (call === undefined) return;
    const declared = declaredInputs(ctx).get(call.name ?? "");
    const sent = [
      ...new Set(
        same.flatMap(({ input }) => (isRecord(input) ? Object.keys(input) : []))
      ),
    ];
    const inputs = sent.filter(name => declared?.has(name) === true);
    const document =
      same.length === 1 && isRecord(call.input)
        ? documentIn(call.input)
        : undefined;
    await ctx.recordToolCall?.({
      tool: declared === undefined ? null : call.name,
      changes: CHANGING_TOOLS.has(call.name ?? ""),
      inputs,
      otherInputs: sent.length - inputs.length,
      ...(document === undefined ? {} : { document }),
      outcome: end.outcome,
      ...(end.reason === undefined ? {} : { reason: end.reason }),
      requestId: end.requestId ?? requestId,
      ...(durationMs === undefined ? {} : { durationMs }),
      calls: same.length,
      ...(address === undefined ? {} : { address }),
    });
  }

  /** Every call nothing is known of yet, by its tool. */
  async function tellTheRest(end: End): Promise<void> {
    const byTool = new Map<string | null, SentCall[]>();
    for (const call of waiting.splice(0)) {
      const { name } = call;
      const tool = name !== null && declaredInputs(ctx).has(name) ? name : null;
      const same = byTool.get(tool);
      if (same === undefined) byTool.set(tool, [call]);
      else same.push(call);
    }
    await Promise.all([...byTool.values()].map(same => tell(same, end)));
  }

  /** The call the library hands on, out of those that wait. */
  function taken(id: unknown, name: string, input: unknown): SentCall {
    const at = waiting.findIndex(call => call.id === id && call.name === name);
    const [call] = at === -1 ? [] : waiting.splice(at, 1);
    return call ?? { id, name, input };
  }

  return {
    requestId,
    around: handler => async (request, context) => {
      // Told already, before anything was answered.
      if (whole) return handler(request, context);
      const { name, arguments: input } = request.params;
      const call = taken(context.mcpReq.id, name, input);
      const began = performance.now();
      const ended = (end: End) => tell([call], end, performance.now() - began);
      let answer: CallToolResult;
      try {
        answer = await handler(request, context);
      } catch (error) {
        // Thrown by the library alone, for a name that is no tool.
        await ended(
          !(error instanceof ProtocolError)
            ? FAILED
            : declaredInputs(ctx).has(name)
              ? INVALID
              : { outcome: "refused", reason: "NOT_FOUND" }
        );
        throw error;
      }
      await ended(endOf(answer));
      return answer;
    },
    async refusedWhole(answer) {
      whole = true;
      await tellTheRest(endOf(answer));
    },
    finish: () => tellTheRest(INVALID),
  };
}

/**
 * Have `server` record each call it answers. Asked before its first tool is
 * registered, which is when the library installs its handler: a server made with
 * the `tools` capability has it already, and would record nothing.
 */
export function recordingCalls(server: McpServer, record: CallRecord): void {
  const protocol = server.server;
  // Every overload takes a method and what answers it, which is all this reads.
  const install = protocol.setRequestHandler.bind(protocol) as (
    ...given: unknown[]
  ) => void;
  Object.assign(protocol, {
    setRequestHandler: (method: string, ...rest: unknown[]) => {
      const [handler] = rest;
      if (method === "tools/call" && typeof handler === "function") {
        install(method, record.around(handler as CallHandler));
      } else {
        install(method, ...rest);
      }
    },
  });
}

/**
 * `response`, with what is left of `record` told before its reader is done with
 * it: at once where nothing in it is still to run.
 */
export async function recordedAnswer(
  response: Response,
  record: CallRecord
): Promise<Response> {
  if (response.body === null || response.status >= 400) {
    await record.finish();
    return response;
  }
  return new Response(
    response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        flush: () => record.finish(),
      })
    ),
    {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    }
  );
}
