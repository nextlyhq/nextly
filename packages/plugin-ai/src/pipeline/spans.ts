import {
  context,
  SpanStatusCode,
  trace,
  type Span,
  type Tracer,
} from "@opentelemetry/api";

import { AI_PLUGIN_NAME } from "../name";

import type { PipelineRun, RunRecord } from "./types";

/**
 * The tracer runs report to: the one the site registered, read at each run.
 * Nextly turns no tracing on itself; a site that registers an OpenTelemetry
 * provider (in its `instrumentation.ts`) gets the spans, and without one
 * every span is a no-op that costs nothing.
 */
export function siteTracer(): Tracer {
  return trace.getTracer(AI_PLUGIN_NAME);
}

/**
 * Starts a run's span, named for what ran. Every attribute a span carries is
 * a name, a number or how the run ended: never the content, the prompt, the
 * instructions or the answer, which stay in the site.
 */
export function startRunSpan(tracer: Tracer, run: PipelineRun): Span {
  return tracer.startSpan("ai.run", {
    attributes: {
      "gen_ai.operation.name": "ai.run",
      "nextly.ai.task.owner": run.task.owner,
      "nextly.ai.task.name": run.task.name,
      "nextly.ai.task.version": run.task.version,
      "nextly.ai.role": run.role.role,
      "gen_ai.provider.name": run.role.provider,
      "gen_ai.request.model": run.role.model,
    },
  });
}

/** Ends a run's span with its record: what answered, what it used, how it ended. */
export function endRunSpan(span: Span, record: RunRecord): void {
  span.setAttributes({
    "gen_ai.provider.name": record.provider,
    "gen_ai.response.model": record.model,
    "gen_ai.usage.input_tokens": record.usage.tokensIn,
    "gen_ai.usage.output_tokens": record.usage.tokensOut,
    "nextly.ai.result": record.result,
    "nextly.ai.fields_left_out": record.leftOutFields,
  });
  if (record.code !== null) {
    // The code alone: an error's message names the provider and role,
    // which the attributes already hold, and nothing more belongs here.
    span.setAttribute("error.type", record.code);
    span.setStatus({ code: SpanStatusCode.ERROR, message: record.code });
  }
  span.end();
}

/** How one try at a model ended, as its span says. */
export type CallOutcome =
  | "answered"
  | "timed-out"
  | "unreachable"
  | "refused"
  | "failed";

/** Starts the span of one try at a model, inside the run's span. */
export function startCallSpan(
  tracer: Tracer,
  parent: Span,
  target: { readonly provider: string; readonly model: string },
  attempt: number
): Span {
  return tracer.startSpan(
    "ai.call",
    {
      attributes: {
        "gen_ai.provider.name": target.provider,
        "gen_ai.request.model": target.model,
        "nextly.ai.attempt": attempt,
      },
    },
    trace.setSpan(context.active(), parent)
  );
}

/** Ends one try's span with how it ended. */
export function endCallSpan(span: Span, outcome: CallOutcome): void {
  span.setAttribute("nextly.ai.outcome", outcome);
  if (outcome !== "answered") {
    span.setStatus({ code: SpanStatusCode.ERROR, message: outcome });
  }
  span.end();
}
