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
 *   ends or its reader has gone, or at once where the whole request was refused.
 *
 * The last two are told by tool: one row for each tool the request called, with
 * how many of its calls it stands for.
 *
 * ## How many there can be
 *
 * A call that was let in is always recorded, and what may be let in is limited.
 * A refused one needs no permission, so those are bounded for each credential:
 * 30 a minute are recorded one by one, and of requests refused whole the first a
 * minute for each tool. Any more are counted, and one record a minute says how
 * many (`./further-refusals`).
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

import {
  firstRefusedOf,
  refusalsFit,
  type SentCall,
} from "../limits/call-limits";
import { CHANGING_TOOLS } from "../tools/changing";
import { declaredInputs } from "../tools/served";

import type { CallHandler, CallRecord } from "./call-record-types";
import { countFurther } from "./further-refusals";
import { traced } from "./trace";

/** A row, as core takes it. */
type Row = Parameters<NonNullable<PluginRouteContext["recordToolCall"]>>[0];

/** How a call ended. */
type End = Pick<Row, "outcome" | "reason"> & { readonly requestId?: string };

/** What a request's calls are recorded with. */
interface RecordedRequest {
  readonly ctx: PluginRouteContext;
  readonly requestId: string;
  readonly calls: readonly SentCall[];
  /** The checked host name of the app that called. */
  readonly address?: () => Promise<string | null>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The codes that say a read went wrong while it worked; any other refused it. */
const WENT_WRONG: ReadonlySet<string> = new Set([
  "DATABASE_BUSY",
  "DATABASE_ERROR",
  "EXTERNAL_SERVICE_ERROR",
  "INTERNAL_ERROR",
  "RULE_COULD_NOT_RUN",
  "TOOL_TIMED_OUT",
]);

/**
 * The codes a change is refused with before anything of it is made. Any other
 * says that it went wrong: that a change was refused tells its reader nothing
 * was changed, so it is said only where it is known.
 */
const REFUSES_A_CHANGE: ReadonlySet<string> = new Set([
  "AI_ACCESS_LEVEL_EXCEEDED",
  "AUTH_REQUIRED",
  "COLLECTION_BEING_CHANGED",
  "CONFLICT",
  "FORBIDDEN",
  "NOT_FOUND",
  "RATE_LIMITED",
  "SERVICE_UNAVAILABLE",
  "STALE_VERSION",
  "VALIDATION_ERROR",
  "WORKFLOW_NO_SUBMIT_STEP",
  "WORKFLOW_STEP_NOT_SUBMIT",
]);

/** The code of a call that was ended without waiting for its answer. */
const TIMED_OUT = "TOOL_TIMED_OUT";

/** A refusal as every tool answers one. */
const Refusal = z.object({
  error: z.object({ code: z.string(), requestId: z.string().optional() }),
});

const INVALID: End = { outcome: "refused", reason: "VALIDATION_ERROR" };
const FAILED: End = { outcome: "failed", reason: "INTERNAL_ERROR" };

/** How the library words an input a tool doesn't take, which it refuses itself. */
const INPUT_REFUSED =
  /^(?:Input validation error|Invalid arguments for tool)\b/;

/** What `code` says of a call that `changes` something, or only reads. */
function outcomeOf(code: string, changes: boolean): End["outcome"] {
  if (!changes) return WENT_WRONG.has(code) ? "failed" : "refused";
  if (code === TIMED_OUT) return "unknown";
  return REFUSES_A_CHANGE.has(code) ? "refused" : "failed";
}

/** How a call ended, by its answer. */
function endOf(answer: CallToolResult, changes: boolean): End {
  if (answer.isError !== true) return { outcome: "done" };
  const said = Refusal.safeParse(answer.structuredContent);
  if (said.success) {
    const { code, requestId } = said.data.error;
    return {
      outcome: outcomeOf(code, changes),
      reason: code,
      ...(requestId === undefined ? {} : { requestId }),
    };
  }
  const [first] = answer.content;
  if (first?.type === "text" && INPUT_REFUSED.test(first.text)) return INVALID;
  // The library found fault with what the tool answered, once it had worked.
  return changes ? { ...FAILED, outcome: "unknown" } : FAILED;
}

/**
 * The document `input` names, whichever way the tool takes one. Only the inputs
 * the tool declares are handed here: any other is the caller's own text.
 */
function documentIn(input: Record<string, unknown>): Row["document"] {
  const { single, collection, id } = isRecord(input.document)
    ? input.document
    : input;
  if (typeof single === "string") return { single };
  if (typeof collection !== "string") return undefined;
  return { collection, ...(typeof id === "string" ? { id } : {}) };
}

/** The longest an answer waits for what is told of its calls. */
const LONGEST_WAIT_MS = 2_000;

/** Waits for `telling` for as long as an answer may; it goes on behind the answer after that. */
async function waitedFor(telling: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const longest = new Promise<void>(resolve => {
    timer = setTimeout(resolve, LONGEST_WAIT_MS);
  });
  // Heard by nobody once the answer has gone.
  telling.catch(() => undefined);
  try {
    await Promise.race([telling, longest]);
  } finally {
    clearTimeout(timer);
  }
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
    const { input } = call;
    const document =
      same.length === 1 && isRecord(input)
        ? documentIn(
            Object.fromEntries(inputs.map(name => [name, input[name]]))
          )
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

  /** `calls` more were refused, which are counted and not recorded one by one. */
  function count(calls: number): void {
    countFurther(ctx, calls, async furtherRefused => {
      await ctx.recordToolCall?.({
        tool: null,
        changes: false,
        inputs: [],
        outcome: "refused",
        requestId,
        furtherRefused,
        ...(address === undefined ? {} : { address }),
      });
    });
  }

  /** Refused calls, one row for each of `groups`, or counted where there is no room. */
  async function tellRefused(
    groups: readonly (readonly SentCall[])[],
    end: End,
    durationMs?: number
  ): Promise<void> {
    if (groups.length === 0) return;
    if (await refusalsFit(groups.length, ctx)) {
      await Promise.all(groups.map(same => tell(same, end, durationMs)));
      return;
    }
    count(groups.flat().length);
  }

  /** Every call nothing is known of yet, by its tool. */
  function theRest(): Map<string | null, SentCall[]> {
    const byTool = new Map<string | null, SentCall[]>();
    for (const call of waiting.splice(0)) {
      const { name } = call;
      const tool = name !== null && declaredInputs(ctx).has(name) ? name : null;
      const same = byTool.get(tool);
      if (same === undefined) byTool.set(tool, [call]);
      else same.push(call);
    }
    return byTool;
  }

  /** The call the library hands on, out of those that wait. */
  function taken(id: unknown, name: string, input: unknown): SentCall {
    const at = waiting.findIndex(call => call.id === id && call.name === name);
    const [call] = at === -1 ? [] : waiting.splice(at, 1);
    return call ?? { id, name, input, meta: undefined };
  }

  /** What `answered` answers, told once it is known. */
  async function told(
    call: SentCall,
    answered: () => Promise<CallToolResult> | CallToolResult
  ): Promise<CallToolResult> {
    const name = call.name ?? "";
    const known = declaredInputs(ctx).has(name);
    return traced(
      { tool: known ? name : null, meta: call.meta },
      async traceEnd => {
        const began = performance.now();
        const ended = (end: End) => {
          traceEnd(end);
          const durationMs = performance.now() - began;
          return end.outcome === "refused"
            ? waitedFor(tellRefused([[call]], end, durationMs))
            : tell([call], end, durationMs);
        };
        let answer: CallToolResult;
        try {
          answer = await answered();
        } catch (error) {
          // Thrown by the library alone, for a name that is no tool.
          await ended(
            !(error instanceof ProtocolError)
              ? FAILED
              : known
                ? INVALID
                : { outcome: "refused", reason: "NOT_FOUND" }
          );
          throw error;
        }
        await ended(endOf(answer, CHANGING_TOOLS.has(name)));
        return answer;
      }
    );
  }

  /** Every call of a request refused whole, the first of each tool in a minute by itself. */
  async function tellWhole(answer: CallToolResult): Promise<void> {
    const byTool = [...theRest()];
    const first = await firstRefusedOf(
      byTool.map(([tool]) => tool),
      ctx
    );
    if (first === undefined) return;
    const groups = (told: boolean) =>
      byTool
        .filter(([tool]) => first.has(tool) === told)
        .map(([, same]) => same);
    count(groups(false).flat().length);
    await tellRefused(groups(true), {
      ...endOf(answer, false),
      outcome: "refused",
    });
  }

  return {
    requestId,
    around: handler => async (request, context) => {
      // Told already, before anything was answered.
      if (whole) return handler(request, context);
      const { name, arguments: input } = request.params;
      return told(taken(context.mcpReq.id, name, input), () =>
        handler(request, context)
      );
    },
    refusedWhole(answer) {
      whole = true;
      return waitedFor(tellWhole(answer));
    },
    finish: () => waitedFor(tellRefused([...theRest().values()], INVALID)),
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
 * it, whether it read to the end or went away: at once where nothing in it is
 * still to run.
 */
export async function recordedAnswer(
  response: Response,
  record: CallRecord
): Promise<Response> {
  if (response.body === null || response.status >= 400) {
    await record.finish();
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) {
          controller.enqueue(value);
          return;
        }
        await record.finish();
        controller.close();
      } catch (error) {
        await record.finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      // The answer's end first: what it stops is known then.
      await reader.cancel(reason).catch(() => undefined);
      await record.finish();
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
