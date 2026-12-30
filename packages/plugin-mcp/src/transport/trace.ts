/**
 * A tool call in the site's own traces: one span for each, where the site has
 * registered an OpenTelemetry tracer (in its `instrumentation.ts`), and nothing
 * at all where it hasn't.
 *
 * What a span says is the site's own words: the tool by the name the endpoint
 * serves it under, how the call ended and its code. The protocol library can
 * trace calls itself, but writes down what the caller sent (the name it asked
 * for, its message's ID, its error's text) and takes the caller's baggage and
 * trace state on into the site, so that is left off.
 *
 * A caller that is in a trace of its own names it as `traceparent` in the call's
 * `_meta`, and the span goes on in that one. Two numbers of a fixed length are
 * all that is taken, and only where they are ones.
 *
 * @module transport/trace
 */
import {
  context,
  isSpanContextValid,
  SpanKind,
  SpanStatusCode,
  trace,
  type Context,
  type Span,
} from "@opentelemetry/api";
import { z } from "zod";

/** How a traced call ended. */
interface TracedEnd {
  readonly outcome: string;
  readonly reason?: string;
}

/** A W3C trace parent: its version, trace, span and flags. */
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

const Meta = z.object({ traceparent: z.string().regex(TRACEPARENT) });

/** The span the caller names in `meta`, or undefined where it names none that is one. */
function callersSpan(meta: unknown) {
  const read = Meta.safeParse(meta);
  const [, traceId, spanId, flags] = read.success
    ? (TRACEPARENT.exec(read.data.traceparent) ?? [])
    : [];
  if (traceId === undefined || spanId === undefined || flags === undefined) {
    return undefined;
  }
  const span = {
    traceId,
    spanId,
    // The one flag there is: whether the caller keeps this trace.
    traceFlags: Number.parseInt(flags, 16) & 1,
    isRemote: true,
  };
  return isSpanContextValid(span) ? span : undefined;
}

/** A call's span, and the context its work runs in. */
function started(tool: string | null, meta: unknown): [Span, Context] {
  const here = context.active();
  const caller = callersSpan(meta);
  const request = trace.getSpanContext(here);
  const parent =
    caller === undefined ? here : trace.setSpanContext(here, caller);
  const span = trace.getTracer("@nextlyhq/plugin-mcp").startSpan(
    tool === null ? "tools/call" : `tools/call ${tool}`,
    {
      kind: SpanKind.SERVER,
      attributes: {
        "mcp.method.name": "tools/call",
        "gen_ai.operation.name": "execute_tool",
        ...(tool === null ? {} : { "gen_ai.tool.name": tool }),
      },
      // The request's own trace, where the call goes on in the caller's.
      links:
        caller !== undefined && request !== undefined
          ? [{ context: request }]
          : [],
    },
    parent
  );
  return [span, trace.setSpan(parent, span)];
}

/**
 * `work`, a call of `tool` (null for a name that is no tool), as a span of the
 * site's. `ended` is told how the call ended before `work` is over.
 */
export async function traced<T>(
  { tool, meta }: { tool: string | null; meta: unknown },
  work: (ended: (end: TracedEnd) => void) => Promise<T>
): Promise<T> {
  const [span, inside] = started(tool, meta);
  try {
    return await context.with(inside, () =>
      work(({ outcome, reason }) => {
        span.setAttribute("nextly.mcp.outcome", outcome);
        if (outcome === "done") return;
        // The code alone: an error's text may say anything.
        if (reason !== undefined) span.setAttribute("error.type", reason);
        if (outcome !== "refused") {
          span.setStatus({ code: SpanStatusCode.ERROR });
        }
      })
    );
  } finally {
    span.end();
  }
}
