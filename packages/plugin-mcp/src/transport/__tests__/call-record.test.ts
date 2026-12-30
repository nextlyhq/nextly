/**
 * The record of a request's tool calls, through the endpoint as a client
 * reaches it: what it hands core for each call, including the ones no tool ever
 * sees, and that a call's trace goes on in the site's own.
 *
 * What a row then holds is core's, and is proved against the database in
 * `every-call-recorded.integration.test.ts`.
 */
import {
  NextlyError,
  type LimitEntry,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { context, trace, type SpanOptions } from "@opentelemetry/api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mcpPlugin } from "../../plugin";
import { declaredInputs } from "../../tools/served";
import { REFUSES_A_CHANGE, WENT_WRONG } from "../call-record";

type Call = Parameters<NonNullable<PluginRouteContext["recordToolCall"]>>[0];

const HOST = "cms.example.com";

/**
 * A caller whose calls there is room for, or none, or whose limiter can't be
 * reached, and what is recorded of them. One refusal a minute is counted for
 * each key, as the site's own limiter counts them.
 */
function aCaller(room: "room" | "none" | "away" = "room") {
  const recorded: Call[] = [];
  const definitionOf = vi.fn(async () => ({ workflow: null }));
  const submit = vi.fn(async () => ({ step: "send", moved: [], left: [] }));
  const told = new Set<string>();
  const ctx = {
    user: { id: "u-1", email: "", name: null },
    caller: { authMethod: "api-key", apiKeyId: "k-1" },
    logger: { error: vi.fn() },
    limits: {
      reserve: async (entries: readonly LimitEntry[]) => {
        if (room === "away") return { status: "unavailable" };
        if (entries.some(({ enforce }) => enforce === false)) {
          const counted = entries.map(({ key }) => {
            const first = !told.has(key);
            told.add(key);
            return { counted: first };
          });
          return { status: "admitted", reservation: { entries: counted } };
        }
        return room === "room"
          ? { status: "admitted" }
          : {
              status: "refused",
              refusedBy: ["endpoint-reads"],
              retryAfterMs: 1_000,
            };
      },
    },
    services: { workflows: { definitionOf, submit } },
    recordToolCall: async (call: Call) => {
      recorded.push(call);
    },
  } as unknown as PluginRouteContext;
  return { ctx, recorded, definitionOf, submit };
}

/** One request with `body` and `headers`, answered and not read yet. */
async function ask(
  ctx: PluginRouteContext,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<Response> {
  const route = mcpPlugin({
    enabled: true,
    allowedHosts: [HOST],
  }).contributes?.routes?.find(({ method }) => method === "POST");
  if (route === undefined) throw new Error("no endpoint");
  return route.handler(
    new Request(`https://${HOST}/admin/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
        host: HOST,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    ctx
  );
}

/** The same, read to its end. */
async function send(
  ctx: PluginRouteContext,
  body: unknown,
  headers?: Record<string, string>
): Promise<{ response: Response; text: string }> {
  const response = await ask(ctx, body, headers);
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
    const { response } = await send(ctx, callOf(1, posts), {
      "x-request-id": theirs,
    });
    expect(recorded[0]?.requestId).not.toBe(theirs);
    expect(response.headers.get("x-request-id")).toBe(recorded[0]?.requestId);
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

  it.each([...WENT_WRONG])(
    "says a read that ends in %s went wrong, and wasn't refused",
    async code => {
      const { ctx, recorded, definitionOf } = aCaller();
      definitionOf.mockRejectedValueOnce(
        new NextlyError({ code, publicMessage: "It went wrong." })
      );
      await send(ctx, callOf(1, posts));
      expect(recorded).toMatchObject([{ outcome: "failed", reason: code }]);
    }
  );

  describe("of a tool that changes something", () => {
    const submitting = {
      name: "submit_for_review",
      arguments: {
        document: { collection: "posts", id: "p-1" },
        parts: ["en"],
        seen: [{ part: "en", revision: 0, version: "1" }],
        comment: "Ready",
      },
    };
    const endingIn = async (code: string) => {
      const { ctx, recorded, submit } = aCaller();
      submit.mockRejectedValueOnce(
        new NextlyError({ code, publicMessage: "No." })
      );
      await send(ctx, callOf(1, submitting));
      expect(submit).toHaveBeenCalledTimes(1);
      const [{ outcome, reason } = {} as Call] = recorded;
      return { outcome, reason };
    };

    it.each([...REFUSES_A_CHANGE])("is refused by %s", async code => {
      expect(await endingIn(code)).toEqual({
        outcome: "refused",
        reason: code,
      });
    });

    it.each(["DATABASE_ERROR", "INTERNAL_ERROR", "SOMETHING_NEW"])(
      "isn't said to be refused by %s, which doesn't say that nothing was made",
      async code => {
        expect(await endingIn(code)).toEqual({
          outcome: "failed",
          reason: code,
        });
      }
    );

    it("may have finished where it was ended without its answer", async () => {
      expect((await endingIn("TOOL_TIMED_OUT")).outcome).toBe("unknown");
      // Done, and answered with what the library finds fault with.
      const { ctx, recorded, submit } = aCaller();
      submit.mockResolvedValueOnce({} as Awaited<ReturnType<typeof submit>>);
      const { text } = await send(ctx, callOf(1, submitting));
      expect(text).toContain("Output validation error");
      expect(recorded).toMatchObject([{ outcome: "unknown" }]);
    });
  });

  it("takes a document from the inputs a tool has, and from no other", async () => {
    const { ctx, recorded } = aCaller();
    await send(
      ctx,
      callOf(1, {
        name: "get_initial_context",
        arguments: { collection: "posts", document: { single: "homepage" } },
      })
    );
    expect(recorded).toMatchObject([
      { tool: "get_initial_context", inputs: [], otherInputs: 2 },
    ]);
    expect(recorded[0]).not.toHaveProperty("document");
  });

  it("has what the library refused though its reader goes away", async () => {
    const { ctx, recorded } = aCaller();
    const response = await ask(
      ctx,
      callOf(1, { name: "get_workflow", arguments: "not an object" })
    );
    expect(response.status).toBe(200);
    await response.body?.cancel();
    expect(recorded).toMatchObject([
      { tool: "get_workflow", reason: "VALIDATION_ERROR" },
    ]);
  });

  it("tells the calls of a request refused whole by tool alone, once a minute for each", async () => {
    const { ctx, recorded, definitionOf } = aCaller("none");
    const many = Array.from({ length: 2_000 }, (_, i) =>
      callOf(i + 1, i % 2 === 0 ? posts : { name: `made_up_${i}` })
    );
    for (let i = 0; i < 5; i += 1) await send(ctx, many);
    const whole = [
      { tool: "get_workflow", calls: 1_000, document: undefined },
      { tool: null, calls: 1_000, document: undefined },
    ];
    const kept = () =>
      recorded.map(({ tool, calls, document }) => ({ tool, calls, document }));
    expect(kept()).toEqual(whole);

    // Another tool is still told, though the first of these no longer is.
    await send(ctx, [
      callOf(1, posts),
      callOf(2, { name: "list_waiting_for_review" }),
    ]);
    expect(definitionOf).not.toHaveBeenCalled();
    expect(kept()).toEqual([
      ...whole,
      { tool: "list_waiting_for_review", calls: 1, document: undefined },
    ]);
    expect(recorded.map(({ outcome }) => outcome)).toEqual(
      recorded.map(() => "refused")
    );
  });

  it("has nothing of a request nobody could count", async () => {
    const { ctx, recorded } = aCaller("away");
    const { text } = await send(ctx, callOf(1, posts));
    expect(text).toContain("SERVICE_UNAVAILABLE");
    expect(recorded).toEqual([]);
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

describe("a call in the site's own traces", () => {
  const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
  const SPAN = "00f067aa0ba902b7";

  afterEach(() => {
    trace.disable();
  });

  /** A site's tracer, and all that it is told, by span. */
  function aTracer() {
    const spans: { name: string; from?: string; said: unknown[] }[] = [];
    trace.setGlobalTracerProvider({
      getTracer: () => ({
        startSpan: (name: string, options?: SpanOptions, parent = context.active()) => {
          const from = trace.getSpanContext(parent)?.traceId;
          const said: unknown[] = [options];
          spans.push({ name, ...(from === undefined ? {} : { from }), said });
          const span = trace.wrapSpanContext({
            traceId: from ?? "1".repeat(32),
            spanId: "1".repeat(16),
            traceFlags: 1,
          });
          return Object.assign(span, {
            setAttribute: (...told: unknown[]) => {
              said.push(told);
              return span;
            },
            setStatus: (told: unknown) => {
              said.push(told);
              return span;
            },
          });
        },
        startActiveSpan: () => {
          throw new Error("not used here");
        },
      }),
    });
    return spans;
  }

  it("goes on in the caller's trace where it names one, and in no other", async () => {
    const spans = aTracer();
    const { ctx } = aCaller();
    const named = (traceparent: unknown) =>
      send(ctx, callOf(1, { ...posts, _meta: { traceparent } }));
    await named(`00-${TRACE}-${SPAN}-01`);
    for (const odd of [
      `00-${"0".repeat(32)}-${SPAN}-01`,
      `00-${TRACE}-${SPAN}-01-more`,
      `01-${TRACE}-${SPAN}-01`,
      "planted",
      7,
    ]) {
      await named(odd);
    }
    expect(spans.map(({ name, from }) => ({ name, from }))).toEqual([
      { name: "tools/call get_workflow", from: TRACE },
      ...Array.from({ length: 5 }, () => ({
        name: "tools/call get_workflow",
        from: undefined,
      })),
    ]);
  });

  it("is told by the site's own words, and by nothing the caller sent", async () => {
    const spans = aTracer();
    const { ctx, definitionOf } = aCaller();
    definitionOf.mockRejectedValueOnce(new Error("planted in an error"));
    const planted = {
      _meta: {
        traceparent: "planted",
        tracestate: "planted=1",
        baggage: "planted=1",
      },
    };
    for (const params of [
      { ...posts, ...planted },
      { name: "planted_tool", ...planted },
      { name: "get_workflow", arguments: { planted: "planted" }, ...planted },
    ]) {
      await send(
        ctx,
        { ...callOf(1, params), id: "planted-id" },
        { traceparent: "planted", baggage: "planted=1", tracestate: "planted=1" }
      );
    }
    expect(spans.map(({ name }) => name)).toEqual([
      "tools/call get_workflow",
      "tools/call",
      "tools/call get_workflow",
    ]);
    const said = JSON.stringify(spans);
    expect(said).not.toContain("planted");
    for (const code of ["INTERNAL_ERROR", "NOT_FOUND", "VALIDATION_ERROR"]) {
      expect(said).toContain(code);
    }
  });
});
