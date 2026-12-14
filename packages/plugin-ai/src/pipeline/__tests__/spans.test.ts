/**
 * Where the site turns tracing on (registers an OpenTelemetry tracer
 * provider, as `@vercel/otel` or the Node SDK do), every run emits a span,
 * and each try at the model a span inside it. The spans say what ran, on
 * which model, what it used and how it ended; they hold no content, prompt or
 * output. A recording provider stands in for the site's exporter here.
 */
import {
  trace,
  type Attributes,
  type Context,
  type Span,
  type SpanContext,
  type SpanOptions,
  type SpanStatus,
  type Tracer,
  type TracerProvider,
} from "@opentelemetry/api";
import { afterEach, describe, expect, it } from "vitest";

import { pipelineRunner } from "../runner";

import {
  altTextTask,
  completion,
  CONTENT_PHRASE,
  failure,
  KEY,
  POST,
  rejection,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";

/** One span as the exporter received it. */
interface Recorded {
  name: string;
  parentSpanId: string | undefined;
  spanId: string;
  attributes: Attributes;
  status: SpanStatus | undefined;
  events: string[];
  ended: boolean;
}

/** A tracer provider that keeps every span it is given, as a test exporter does. */
function recordingProvider(): TracerProvider & { spans: Recorded[] } {
  const spans: Recorded[] = [];
  let next = 0;
  const tracer: Tracer = {
    startSpan(name: string, options?: SpanOptions, context?: Context): Span {
      next += 1;
      const parent =
        context === undefined ? undefined : trace.getSpanContext(context);
      const recorded: Recorded = {
        name,
        parentSpanId: parent?.spanId,
        spanId: String(next).padStart(16, "0"),
        attributes: { ...options?.attributes },
        status: undefined,
        events: [],
        ended: false,
      };
      spans.push(recorded);
      const spanContext: SpanContext = {
        traceId: "1".padStart(32, "0"),
        spanId: recorded.spanId,
        traceFlags: 1,
      };
      const span: Span = {
        spanContext: () => spanContext,
        setAttribute: (key, value) => {
          if (value !== undefined) recorded.attributes[key] = value;
          return span;
        },
        setAttributes: attributes => {
          Object.assign(recorded.attributes, attributes);
          return span;
        },
        addEvent: name => {
          recorded.events.push(name);
          return span;
        },
        addLink: () => span,
        addLinks: () => span,
        setStatus: status => {
          recorded.status = status;
          return span;
        },
        updateName: name => {
          recorded.name = name;
          return span;
        },
        end: () => {
          recorded.ended = true;
        },
        isRecording: () => !recorded.ended,
        recordException: exception => {
          recorded.events.push(`exception ${String(exception)}`);
        },
      };
      return span;
    },
    startActiveSpan(): never {
      throw new Error("the pipeline starts its spans explicitly");
    },
  };
  return { spans, getTracer: () => tracer };
}

const TASK = altTextTask();
const ANSWER = "A red bicycle against a white wall.";

/** A run with no tracer given, so it uses whatever provider the site registered. */
function runOver(fetch: ReturnType<typeof transport>) {
  return pipelineRunner(runtimeOver(fetch), {
    declaration: () => TASK,
    site: siteWith({ "posts/p1": POST }),
    limits: { retryWaitMs: 0 },
    steps: {
      instructions: () => Promise.resolve(["Never mention the moon."]),
    },
  }).run(requestFor(TASK, { image: `${CONTENT_PHRASE}.jpg` }));
}

afterEach(() => {
  trace.disable();
});

describe("a run's spans", () => {
  it("say what ran and how it ended, and hold no content, prompt or output", async () => {
    const provider = recordingProvider();
    trace.setGlobalTracerProvider(provider);
    const fetch = transport(attempt =>
      Promise.resolve(
        attempt === 1
          ? failure(503)
          : completion(JSON.stringify({ alt: ANSWER }))
      )
    );
    await runOver(fetch);

    const [run, ...calls] = provider.spans;
    expect(run).toMatchObject({
      name: "ai.run",
      ended: true,
      attributes: {
        "gen_ai.operation.name": "ai.run",
        "nextly.ai.task.owner": "@test/media",
        "nextly.ai.task.name": "alt-text",
        "nextly.ai.task.version": 2,
        "nextly.ai.role": "fast",
        "gen_ai.provider.name": "box",
        "gen_ai.request.model": "m1",
        "gen_ai.response.model": "m1",
        "gen_ai.usage.input_tokens": 11,
        "gen_ai.usage.output_tokens": 7,
        "nextly.ai.result": "succeeded",
        "nextly.ai.fields_left_out": 0,
      },
    });
    // One span per try, inside the run's span.
    expect(calls.map(span => span.name)).toEqual(["ai.call", "ai.call"]);
    expect(calls.map(span => span.attributes["nextly.ai.attempt"])).toEqual([
      1, 2,
    ]);
    expect(calls.map(span => span.attributes["nextly.ai.outcome"])).toEqual([
      "failed",
      "answered",
    ]);
    for (const call of calls) {
      expect(call.parentSpanId).toBe(run?.spanId);
      expect(call.ended).toBe(true);
    }

    const everything = JSON.stringify(provider.spans);
    for (const content of [
      CONTENT_PHRASE,
      POST.title,
      TASK.instructions,
      "Never mention the moon.",
      ANSWER,
      KEY,
    ]) {
      expect(everything).not.toContain(content);
    }
  });

  it("mark a failed run as an error with its code and nothing else", async () => {
    const provider = recordingProvider();
    trace.setGlobalTracerProvider(provider);
    const fetch = transport(() =>
      Promise.resolve(completion(`{"caption":"${ANSWER}"}`))
    );
    await rejection(runOver(fetch));

    const run = provider.spans.find(span => span.name === "ai.run");
    expect(run).toMatchObject({
      ended: true,
      status: { code: 2, message: "AI_ANSWER_UNUSABLE" },
      attributes: {
        "nextly.ai.result": "failed",
        "error.type": "AI_ANSWER_UNUSABLE",
      },
    });
    expect(JSON.stringify(provider.spans)).not.toContain(ANSWER);
    expect(JSON.stringify(provider.spans)).not.toContain(CONTENT_PHRASE);
  });

  it("are not made where the site hasn't turned tracing on", async () => {
    const provider = recordingProvider();
    const fetch = transport(() =>
      Promise.resolve(completion(JSON.stringify({ alt: ANSWER })))
    );
    await runOver(fetch);
    expect(provider.spans).toEqual([]);
  });
});
