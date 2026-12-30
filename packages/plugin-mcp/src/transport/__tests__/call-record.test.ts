/**
 * The record of a request's tool calls, through the endpoint as a client
 * reaches it: what it hands core for each call, including the ones no tool ever
 * sees, and that a call's trace goes on in the site's own.
 *
 * What a row then holds is core's, and is proved against the database in
 * `every-call-recorded.integration.test.ts`.
 */
import { createRequire } from "node:module";

import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mcpPlugin } from "../../plugin";
import { declaredInputs } from "../../tools/served";

type Call = Parameters<NonNullable<PluginRouteContext["recordToolCall"]>>[0];

const HOST = "cms.example.com";

/** A caller whose calls are counted as `admitted`, and what is recorded of them. */
function aCaller(admitted = true) {
  const recorded: Call[] = [];
  const definitionOf = vi.fn(async () => ({ workflow: null }));
  const ctx = {
    user: { id: "u-1", email: "", name: null },
    caller: { authMethod: "api-key", apiKeyId: "k-1" },
    logger: { error: vi.fn() },
    limits: {
      reserve: async () =>
        admitted
          ? { status: "admitted" }
          : {
              status: "refused",
              refusedBy: ["endpoint-reads"],
              retryAfterMs: 1_000,
            },
    },
    services: { workflows: { definitionOf } },
    recordToolCall: async (call: Call) => {
      recorded.push(call);
    },
  } as unknown as PluginRouteContext;
  return { ctx, recorded, definitionOf };
}

/** One request with `body`, answered and read to its end. */
async function send(
  ctx: PluginRouteContext,
  body: unknown
): Promise<{ response: Response; text: string }> {
  const route = mcpPlugin({
    enabled: true,
    allowedHosts: [HOST],
  }).contributes?.routes?.find(({ method }) => method === "POST");
  if (route === undefined) throw new Error("no endpoint");
  const response = await route.handler(
    new Request(`https://${HOST}/admin/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
        host: HOST,
      },
      body: JSON.stringify(body),
    }),
    ctx
  );
  return { response, text: await response.text() };
}

const callOf = (id: number, params: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params,
});
const posts = { name: "get_workflow", arguments: { collection: "posts" } };

describe("the record of a request's tool calls", () => {
  it("has one call for each, with the ID the answer carries, and none for what is no call", async () => {
    const { ctx, recorded } = aCaller();
    const { response } = await send(ctx, callOf(1, posts));
    expect(recorded).toEqual([
      {
        tool: "get_workflow",
        changes: false,
        inputs: ["collection"],
        otherInputs: 0,
        document: { collection: "posts" },
        outcome: "done",
        requestId: response.headers.get("x-request-id"),
        durationMs: expect.any(Number),
        calls: 1,
      },
    ]);
    await send(ctx, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(recorded).toHaveLength(1);
  });

  it("takes nobody else's word for the request's ID", async () => {
    const { ctx, recorded } = aCaller();
    const theirs = "mine-to-choose";
    const route = mcpPlugin({
      enabled: true,
      allowedHosts: [HOST],
    }).contributes?.routes?.find(({ method }) => method === "POST");
    const response = await route?.handler(
      new Request(`https://${HOST}/admin/api/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-11-25",
          "x-request-id": theirs,
          host: HOST,
        },
        body: JSON.stringify(callOf(1, posts)),
      }),
      ctx
    );
    await response?.text();
    expect(recorded[0]?.requestId).not.toBe(theirs);
    expect(response?.headers.get("x-request-id")).toBe(recorded[0]?.requestId);
  });

  it("tells a call that failed from one that was refused", async () => {
    const { ctx, recorded, definitionOf } = aCaller();
    definitionOf.mockRejectedValueOnce(new Error("the pool is gone"));
    await send(ctx, callOf(1, posts));
    await send(
      ctx,
      callOf(2, { name: "get_workflow", arguments: { made: 1, up: 2 } })
    );
    await send(ctx, callOf(3, { name: "no_such_tool", arguments: { a: 1 } }));
    expect(
      recorded.map(({ tool, outcome, reason, otherInputs }) => ({
        tool,
        outcome,
        reason,
        otherInputs,
      }))
    ).toEqual([
      {
        tool: "get_workflow",
        outcome: "failed",
        reason: "INTERNAL_ERROR",
        otherInputs: 0,
      },
      {
        tool: "get_workflow",
        outcome: "refused",
        reason: "VALIDATION_ERROR",
        otherInputs: 2,
      },
      { tool: null, outcome: "refused", reason: "NOT_FOUND", otherInputs: 1 },
    ]);
  });

  it("has a call the protocol library refuses before any tool", async () => {
    const { ctx, recorded, definitionOf } = aCaller();
    const { text } = await send(
      ctx,
      callOf(1, { name: "get_workflow", arguments: "not an object" })
    );
    expect(text).toContain('"error"');
    expect(definitionOf).not.toHaveBeenCalled();
    expect(recorded).toMatchObject([
      {
        tool: "get_workflow",
        outcome: "refused",
        reason: "VALIDATION_ERROR",
        inputs: [],
      },
    ]);
  });

  it("tells however many calls of a request refused whole by tool alone", async () => {
    const { ctx, recorded, definitionOf } = aCaller(false);
    await send(
      ctx,
      Array.from({ length: 2_000 }, (_, i) =>
        callOf(i + 1, i % 2 === 0 ? posts : { name: `made_up_${i}` })
      )
    );
    expect(definitionOf).not.toHaveBeenCalled();
    expect(
      recorded.map(({ tool, calls, document }) => ({ tool, calls, document }))
    ).toEqual([
      { tool: "get_workflow", calls: 1_000, document: undefined },
      { tool: null, calls: 1_000, document: undefined },
    ]);
  });

  it("knows the inputs of every tool, as the endpoint lists them", async () => {
    const { ctx } = aCaller();
    const { text } = await send(ctx, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const frame = text.split("\n").find(line => line.startsWith("data: "));
    const { result } = JSON.parse(frame?.slice(6) ?? text) as {
      result: {
        tools: { name: string; inputSchema: { properties?: object } }[];
      };
    };
    expect(
      [...declaredInputs(ctx)].map(([name, inputs]) => [name, [...inputs]])
    ).toEqual(
      result.tools.map(({ name, inputSchema }) => [
        name,
        Object.keys(inputSchema.properties ?? {}),
      ])
    );
  });
});

/** The parts of the OpenTelemetry API these cases register and read. */
interface Telemetry {
  context: {
    active(): unknown;
    setGlobalContextManager(manager: unknown): boolean;
    disable(): void;
  };
  propagation: {
    setGlobalPropagator(propagator: unknown): boolean;
    disable(): void;
  };
  trace: {
    getSpanContext(ctx: unknown): { traceId: string } | undefined;
    setSpanContext(ctx: unknown, span: unknown): unknown;
    setGlobalTracerProvider(provider: unknown): boolean;
    wrapSpanContext(span: unknown): object;
    disable(): void;
  };
}

describe("a call that names a trace", () => {
  // The protocol library's own copy: the plugin depends on no tracer.
  const require = createRequire(import.meta.url);
  const telemetry = createRequire(
    require.resolve("@modelcontextprotocol/server")
  )("@opentelemetry/api") as Telemetry;

  afterEach(() => {
    telemetry.trace.disable();
    telemetry.propagation.disable();
    telemetry.context.disable();
  });

  it("goes on in the site's own traces", async () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const started: { name: string; traceId: string | undefined }[] = [];
    // A site's tracer and its W3C propagator, as far as a span's parent needs.
    telemetry.propagation.setGlobalPropagator({
      inject: () => undefined,
      fields: () => ["traceparent"],
      extract: (
        ctx: unknown,
        carrier: unknown,
        getter: { get(carrier: unknown, key: string): string | undefined }
      ) => {
        const [, trace, span] =
          getter.get(carrier, "traceparent")?.split("-") ?? [];
        return trace === undefined
          ? ctx
          : telemetry.trace.setSpanContext(ctx, {
              traceId: trace,
              spanId: span,
              traceFlags: 1,
              isRemote: true,
            });
      },
    });
    telemetry.trace.setGlobalTracerProvider({
      getTracer: () => ({
        startSpan: (name: string, _options: unknown, parent: unknown) => {
          const from = telemetry.trace.getSpanContext(parent);
          started.push({ name, traceId: from?.traceId });
          return telemetry.trace.wrapSpanContext({
            traceId: from?.traceId ?? "0".repeat(32),
            spanId: "00f067aa0ba902b7",
            traceFlags: 1,
          });
        },
      }),
    });

    const { ctx } = aCaller();
    await send(
      ctx,
      callOf(1, {
        ...posts,
        _meta: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` },
      })
    );
    expect(started).toEqual([{ name: "tools/call get_workflow", traceId }]);
  });
});
