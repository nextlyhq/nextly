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
 * `_meta`, and the span is linked to that one. Linked, and not made a part of it:
 * the caller is nobody the site trusts, and the parent of a span decides whether
 * it is kept, so a caller could hide its calls from the site's traces or have
 * every one of them kept. The span stays in the request's own trace, by the
 * site's own sampling, and the link leads from it to the caller's. Two IDs of a
 * fixed length are all that is taken, and only where they are ones; the
 * caller's flags are not.
 *
 * @module transport/trace
 */
import {
  context,
  isSpanContextValid,
  SpanKind,
  SpanStatusCode,
  trace,
  TraceFlags,
  type Link,
  type Span,
} from "@opentelemetry/api";
import { z } from "zod";

/** How a traced call ended. */
interface TracedEnd {
  readonly outcome: string;
  readonly reason?: string;
}

/** A W3C trace parent: its version, trace, span, and flags, which aren't read. */
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

const Meta = z.object({ traceparent: z.string().regex(TRACEPARENT) });

/** A link to the span the caller names in `meta`; none where it names none that is one. */
function callersSpan(meta: unknown): Link[] {
  const read = Meta.safeParse(meta);
  const [, traceId = "", spanId = ""] = read.success
    ? (TRACEPARENT.exec(read.data.traceparent) ?? [])
    : [];
  const span = { traceId, spanId, traceFlags: TraceFlags.NONE, isRemote: true };
  return isSpanContextValid(span) ? [{ context: span }] : [];
}

/** A call's span, in whatever trace its request is in. */
function started(tool: string | null, meta: unknown): Span {
  return trace
    .getTracer("@nextlyhq/plugin-mcp")
    .startSpan(tool === null ? "tools/call" : `tools/call ${tool}`, {
      kind: SpanKind.SERVER,
      attributes: {
        "mcp.method.name": "tools/call",
        "gen_ai.operation.name": "execute_tool",
        ...(tool === null ? {} : { "gen_ai.tool.name": tool }),
      },
      links: callersSpan(meta),
    });
}

/**
 * `work`, a call of `tool` (null for a name that is no tool), as a span of the
 * site's. `ended` is told how the call ended before `work` is over.
 */
export async function traced<T>(
  { tool, meta }: { tool: string | null; meta: unknown },
  work: (ended: (end: TracedEnd) => void) => Promise<T>
): Promise<T> {
  const span = started(tool, meta);
  try {
    return await context.with(trace.setSpan(context.active(), span), () =>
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
