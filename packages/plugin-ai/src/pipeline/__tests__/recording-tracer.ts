/**
 * A tracer provider that keeps every span it is given, as a test exporter
 * does: what the site's own provider would receive where it turns tracing on.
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

/** One span as the exporter received it. */
export interface Recorded {
  name: string;
  parentSpanId: string | undefined;
  spanId: string;
  attributes: Attributes;
  status: SpanStatus | undefined;
  events: string[];
  ended: boolean;
}

/** A tracer provider that keeps every span it is given. */
export function recordingProvider(): TracerProvider & { spans: Recorded[] } {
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
