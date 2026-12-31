/**
 * The record of a request's tool calls, through the endpoint as a client
 * reaches it: what it hands core for each call, including the ones no tool ever
 * sees, and that a call's trace goes on in the site's own.
 *
 * What a row then holds is core's, and is proved against the database in
 * `every-call-recorded.integration.test.ts`.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import {
  NextlyError,
  type LimitEntry,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import {
  context,
  ROOT_CONTEXT,
  trace,
  type Context,
  type ContextManager,
  type SpanContext,
  type SpanOptions,
} from "@opentelemetry/api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mcpPlugin } from "../../plugin";
import { declaredInputs } from "../../tools/served";

type Call = Parameters<NonNullable<PluginRouteContext["recordToolCall"]>>[0];

const HOST = "cms.example.com";

/** How many keys there have been: each caller is counted as one of its own. */
let keys = 0;

/**
 * A caller whose calls there is room for, or none, or whose limiter can't be
 * reached, and what is recorded of them. Refusals are counted as the site's own
 * limiter counts them, until `nextMinute`.
 */
function aCaller(room: "room" | "none" | "away" = "room") {
  const recorded: Call[] = [];
  const definitionOf = vi.fn(async () => ({ workflow: null }));
  const submit = vi.fn(async () => ({ step: "send", moved: [], left: [] }));
  const used = new Map<string, number>();
  keys += 1;
  const ctx = {
    user: { id: "u-1", email: "", name: null },
    caller: { authMethod: "api-key", apiKeyId: `k-${keys}` },
    logger: { error: vi.fn() },
    limits: {
      reserve: async (entries: readonly LimitEntry[]) => {
        if (room === "away") return { status: "unavailable" };
        if (entries.every(({ rule }) => rule.startsWith("endpoint-refus"))) {
          const fits = entries.map(entry => {
            const most = entry.rule === "endpoint-refused-calls" ? 30 : 1;
            const id = `${entry.rule} ${entry.key}`;
            const next = (used.get(id) ?? 0) + (entry.amount ?? 1);
            return { id, next, counted: next <= most, entry };
          });
          if (
            fits.some(
              ({ counted, entry }) => !counted && entry.enforce !== false
            )
          ) {
            return { status: "refused", refusedBy: [], retryAfterMs: 1_000 };
          }
          for (const { id, next, counted } of fits) {
            if (counted) used.set(id, next);
          }
          return { status: "admitted", reservation: { entries: fits } };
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
  const nextMinute = () => used.clear();
  return { ctx, recorded, definitionOf, submit, nextMinute };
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
  it.each(["room", "none"] as const)(
    "holds a refused answer two seconds at most while its refusals can't be counted yet, and is told once they are (%s)",
    async room => {
      const { ctx, recorded } = aCaller(room);
      const { limits } = ctx;
      let counted: () => void = () => undefined;
      const mayCount = new Promise<void>(resolve => (counted = resolve));
      const reserve = limits.reserve.bind(limits);
      limits.reserve = async entries => {
        if (entries.some(({ rule }) => rule.startsWith("endpoint-refus"))) {
          await mayCount;
        }
        return reserve(entries);
      };
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let answered = false;
        const sent = send(ctx, callOf(1, { name: "no_such_tool" })).then(
          () => (answered = true)
        );
        await vi.advanceTimersByTimeAsync(1_900);
        expect(answered).toBe(false);
        await vi.advanceTimersByTimeAsync(200);
        await sent;
        expect(recorded).toEqual([]);
        counted();
        await vi.waitFor(() => expect(recorded).toHaveLength(1));
      } finally {
        vi.useRealTimers();
      }
    }
  );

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

  it.each([
    "DATABASE_BUSY",
    "DATABASE_ERROR",
    "EXTERNAL_SERVICE_ERROR",
    "INTERNAL_ERROR",
    "RULE_COULD_NOT_RUN",
    "TOOL_TIMED_OUT",
  ])(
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

    it.each([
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
    ])("is refused by %s", async code => {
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

    it("is recorded as done though its caller left while it was running", async () => {
      const { ctx, recorded, submit } = aCaller();
      let finish: () => void = () => undefined;
      const done = new Promise<void>(resolve => (finish = resolve));
      submit.mockImplementationOnce(async () => {
        await done;
        return { step: "send", moved: [], left: [] };
      });
      const response = await ask(ctx, callOf(1, submitting));
      await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      await response.body?.cancel();
      expect(recorded).toEqual([]);
      finish();
      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded).toMatchObject([
        { tool: "submit_for_review", changes: true, outcome: "done" },
      ]);
    });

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

  describe("of refused calls", () => {
    const MINUTE = 60_000;
    /** The library keeps its own timers; only the count's minute is moved. */
    const stopTheClock = () =>
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    afterEach(() => {
      vi.useRealTimers();
    });
    const told = (recorded: readonly Call[]) =>
      recorded.map(({ tool, calls, furtherRefused }) =>
        furtherRefused === undefined
          ? `${tool} ${calls}`
          : `${furtherRefused} more`
      );

    it("tells a request refused whole by tool, once a minute for each, and then how many more", async () => {
      stopTheClock();
      const { ctx, recorded, definitionOf } = aCaller("none");
      const many = Array.from({ length: 2_000 }, (_, i) =>
        callOf(i + 1, i % 2 === 0 ? posts : { name: `made_up_${i}` })
      );
      for (let i = 0; i < 5; i += 1) await send(ctx, many);
      const whole = ["get_workflow 1000", "null 1000"];
      expect(told(recorded)).toEqual(whole);
      expect(recorded.map(({ document }) => document)).toEqual([
        undefined,
        undefined,
      ]);

      // Another tool is still told, though the first of these no longer is.
      const { response } = await send(ctx, [
        callOf(1, posts),
        callOf(2, { name: "list_waiting_for_review" }),
      ]);
      expect(definitionOf).not.toHaveBeenCalled();
      const first = [...whole, "list_waiting_for_review 1"];
      expect(told(recorded)).toEqual(first);

      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(told(recorded)).toEqual([...first, "8001 more"]);
      expect(recorded.at(-1)).toMatchObject({
        tool: null,
        inputs: [],
        requestId: response.headers.get("x-request-id"),
      });
      expect(recorded.every(({ outcome }) => outcome === "refused")).toBe(true);
      // Told once, and nothing where nothing more was refused.
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(recorded).toHaveLength(4);
    });

    it("tells 30 a minute one by one, then how many more, and every call that was let in", async () => {
      stopTheClock();
      const { ctx, recorded, nextMinute } = aCaller();
      const bad = { name: "get_workflow", arguments: { made: "up" } };
      const batch = (calls: number) =>
        Array.from({ length: calls }, (_, i) => callOf(i + 1, bad));
      await send(ctx, batch(40));
      await send(ctx, callOf(1, posts));
      const outcomes = () =>
        ["refused", "done"].map(
          outcome => recorded.filter(call => call.outcome === outcome).length
        );
      expect(outcomes()).toEqual([30, 1]);

      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(told(recorded).at(-1)).toBe("10 more");

      // Another server of the site told of this minute's, so this one waits and
      // keeps its count.
      await send(ctx, batch(3));
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(outcomes()).toEqual([31, 1]);
      await send(ctx, batch(4));
      nextMinute();
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(told(recorded).at(-1)).toBe("7 more");
      expect(outcomes()).toEqual([32, 1]);
    });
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

/** The context a site's tracer keeps, as its OpenTelemetry SDK keeps one. */
class Contexts implements ContextManager {
  private readonly kept = new AsyncLocalStorage<Context>();
  active(): Context {
    return this.kept.getStore() ?? ROOT_CONTEXT;
  }
  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    inside: Context,
    work: F,
    self?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this.kept.run(inside, () =>
      work.call(self as ThisParameterType<F>, ...args)
    );
  }
  bind<T>(_context: Context, target: T): T {
    return target;
  }
  enable(): this {
    return this;
  }
  disable(): this {
    return this;
  }
}

describe("a call in the site's own traces", () => {
  const CALLER = {
    trace: "4bf92f3577b34da6a3ce929d0e0e4736",
    span: "00f067aa0ba902b7",
  };
  const REQUEST = { trace: "a".repeat(32), span: "b".repeat(16) };
  /** Every span of the site's own tracer has this ID here. */
  const OWN = "1".repeat(16);

  afterEach(() => {
    trace.disable();
    context.disable();
  });

  interface Told {
    readonly name: string;
    /** The span it is under, with the flags that decide whether it is kept. */
    readonly parent: SpanContext | undefined;
    readonly options: SpanOptions | undefined;
    readonly said: unknown[];
  }

  /** A site's tracer, and all that it is told, by span. */
  function aTracer(): Told[] {
    const spans: Told[] = [];
    context.setGlobalContextManager(new Contexts());
    trace.setGlobalTracerProvider({
      getTracer: () => ({
        startSpan: (name, options, under = context.active()) => {
          const parent = trace.getSpanContext(under);
          const said: unknown[] = [];
          spans.push({ name, parent, options, said });
          const span = trace.wrapSpanContext({
            traceId: parent?.traceId ?? "1".repeat(32),
            spanId: OWN,
            traceFlags: parent?.traceFlags ?? 1,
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

  /** `work` in a request the site keeps in its traces, or doesn't. */
  const inRequest = <T>(kept: boolean, work: () => Promise<T>): Promise<T> =>
    context.with(
      trace.setSpanContext(ROOT_CONTEXT, {
        traceId: REQUEST.trace,
        spanId: REQUEST.span,
        traceFlags: kept ? 1 : 0,
      }),
      work
    );
  const naming = (traceparent: unknown) =>
    callOf(1, { ...posts, _meta: { traceparent } });

  it.each([
    [true, "00"],
    [true, "01"],
    [false, "00"],
    [false, "01"],
  ])(
    "is in its request's trace, kept (%s) as the site says whatever the caller's flags (%s) say, and linked to the caller's",
    async (kept, flags) => {
      const spans = aTracer();
      const { ctx } = aCaller();
      await inRequest(kept, () =>
        send(ctx, naming(`00-${CALLER.trace}-${CALLER.span}-${flags}`))
      );
      expect(spans).toHaveLength(1);
      expect(spans[0]?.parent).toMatchObject({
        traceId: REQUEST.trace,
        spanId: REQUEST.span,
        traceFlags: kept ? 1 : 0,
      });
      expect(spans[0]?.options?.links).toEqual([
        {
          context: {
            traceId: CALLER.trace,
            spanId: CALLER.span,
            traceFlags: 0,
            isRemote: true,
          },
        },
      ]);
    }
  );

  it("is what the tool's own work is under", async () => {
    aTracer();
    const { ctx, definitionOf } = aCaller();
    let under: SpanContext | undefined;
    definitionOf.mockImplementationOnce(async () => {
      under = trace.getSpanContext(context.active());
      return { workflow: null };
    });
    await inRequest(true, () => send(ctx, callOf(1, posts)));
    expect(under).toMatchObject({ traceId: REQUEST.trace, spanId: OWN });
  });

  it("is linked to nothing where the caller names no trace that is one", async () => {
    const spans = aTracer();
    const { ctx } = aCaller();
    const odd = [
      `00-${"0".repeat(32)}-${CALLER.span}-01`,
      `00-${CALLER.trace}-${CALLER.span}-01-more`,
      `01-${CALLER.trace}-${CALLER.span}-01`,
      "planted",
      7,
    ];
    for (const each of odd) await send(ctx, naming(each));
    expect(spans.map(({ options }) => options?.links)).toEqual(
      odd.map(() => [])
    );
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
        {
          traceparent: "planted",
          baggage: "planted=1",
          tracestate: "planted=1",
        }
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
